/**
 * Standalone bounded Pi import formats: `session.jsonl`, `models.json`,
 * prompt/profile files and the portable `model-profile.json` projection.
 *
 * Every parser is pure and I/O-free. Unknown Pi lines stay opaque raw lines
 * through the single Pi codec; credential values in `models.json` are dropped
 * with a count-only warning; every imported record is validated by the single
 * contracts parser and sanitized before staging.
 */
import {
  parseConfigCatalogDocument,
  parseModelDocument,
  parseProfileDocument,
  parseProviderDocument,
} from '../contracts/parse.js';
import type {
  ConfigCatalog,
  ModelDocument,
  ProfileDocument,
  ProviderDocument,
} from '../contracts/schema.js';
import { INPUT_MODALITIES, PROVIDER_PROTOCOLS } from '../contracts/schema.js';
import { decodePiSession, encodePiSession } from '../pi/session.js';
import { sessionTitle } from '../session/payload.js';
import {
  isCleanScanResult,
  scanExportText,
  type ScanRefusalCode,
  type ScanRuleId,
} from '../security/export-scan.js';
import { parseArchiveConfigProjection } from './config-projection.js';
import { sanitizeImportedProfile } from './sanitize.js';
import { decodeUtf8Strict } from './utf8.js';
import {
  portabilityErrorFromContract,
  portabilityFailure,
  type PortabilityResult,
} from './types.js';

const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const CREDENTIAL_KEYS: ReadonlySet<string> = new Set([
  'apikey',
  'api_key',
  'authorization',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'token',
  'secret',
  'password',
  'credentials',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeText(bytes: Uint8Array): PortabilityResult<string> {
  const decoded = decodeUtf8Strict(bytes);
  return decoded.ok ? { ok: true, value: decoded.value } : portabilityFailure('invalid-utf8');
}

function parseJsonBytes(bytes: Uint8Array): PortabilityResult<unknown> {
  const text = decodeText(bytes);
  if (!text.ok) {
    return text;
  }
  try {
    return { ok: true, value: JSON.parse(text.value) as unknown };
  } catch {
    return portabilityFailure('invalid-document');
  }
}

function scanImportedText(text: string): PortabilityResult<undefined> {
  const scan = scanExportText({ completeness: 'complete', text });
  if (!isCleanScanResult(scan)) {
    if (scan.ok) {
      const ruleId: ScanRuleId | undefined = scan.findings[0]?.ruleId;
      return portabilityFailure('scan-finding', {
        ...(ruleId === undefined ? {} : { ruleId }),
      });
    }
    const scanCode: ScanRefusalCode = scan.refusal.code;
    return portabilityFailure('scan-refused', { scanCode });
  }
  return { ok: true, value: undefined };
}

export interface ParsedSessionImport {
  readonly sessionId: string;
  readonly headerId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly payload: string;
  readonly opaqueLineCount: number;
  readonly byteLength: number;
}

/**
 * Validate a standalone Pi `session.jsonl`. Opaque unknown lines stay inert
 * and are re-emitted byte-identically by the codec.
 */
export function parsePiSessionImport(input: {
  readonly bytes?: Uint8Array;
  readonly text?: string;
  readonly fallbackId?: string;
}): PortabilityResult<ParsedSessionImport> {
  let text: string;
  if (input.text !== undefined) {
    text = input.text;
  } else if (input.bytes !== undefined) {
    const decoded = decodeText(input.bytes);
    if (!decoded.ok) {
      return decoded;
    }
    text = decoded.value;
  } else {
    return portabilityFailure('invalid-format', { detail: 'session-input' });
  }
  const decoded = decodePiSession(text);
  if (!decoded.ok) {
    return portabilityFailure(
      decoded.error.code === 'UnsupportedSessionVersion' && decoded.error.detail === 'newer-version'
        ? 'unsupported-version'
        : 'invalid-document',
      { piCode: decoded.error.code },
    );
  }
  const encoded = encodePiSession(decoded.value);
  if (!encoded.ok) {
    return portabilityFailure('invalid-document', { piCode: encoded.error.code });
  }
  if (encoded.value.includes('\0')) {
    return portabilityFailure('invalid-document', { detail: 'nul' });
  }
  const headerTimestamp = decoded.value.header.timestamp;
  const header = decoded.value.header as unknown as Record<string, unknown>;
  const rawId = header['id'];
  const headerId = typeof rawId === 'string' ? rawId : '';
  let sessionId = RECORD_ID_PATTERN.test(headerId) ? headerId : '';
  if (
    sessionId.length === 0 &&
    input.fallbackId !== undefined &&
    RECORD_ID_PATTERN.test(input.fallbackId)
  ) {
    sessionId = input.fallbackId;
  }
  if (sessionId.length === 0) {
    return portabilityFailure('invalid-format', { detail: 'session-id' });
  }
  const document = decoded.value;
  const title = sessionTitle({ entries: document.entries, header: document.header });
  const opaqueLineCount = document.entries.filter((entry) => entry.kind === 'opaque').length;
  const encodedText = encoded.value;
  return {
    ok: true,
    value: {
      sessionId,
      headerId,
      title,
      updatedAt: headerTimestamp,
      payload: encodedText,
      opaqueLineCount,
      byteLength: encodedText.length,
    },
  };
}

export interface ParsedModelsImport {
  readonly catalog: ConfigCatalog;
  readonly providers: readonly ProviderDocument[];
  readonly models: readonly ModelDocument[];
  readonly droppedCredentialCount: number;
  readonly providerSummaries: readonly {
    readonly id: string;
    readonly name: string;
    readonly api: string;
    readonly modelCount: number;
    readonly droppedCredentialCount: number;
  }[];
}

function countCredentialFields(value: unknown): number {
  if (!isRecord(value)) {
    return 0;
  }
  let count = 0;
  for (const key of Object.keys(value)) {
    const lower = key.toLowerCase();
    const child = value[key];
    if (CREDENTIAL_KEYS.has(lower)) {
      if (child !== undefined && child !== null && child !== '') {
        count += 1;
      }
      continue;
    }
    if (lower === 'headers' || lower === 'options') {
      count += countCredentialFields(child);
    }
  }
  return count;
}

function optionalPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function mapPiModel(
  providerId: string,
  raw: unknown,
  existingIds: string[],
): PortabilityResult<ModelDocument> {
  if (!isRecord(raw)) {
    return portabilityFailure('invalid-format', { detail: 'model-shape' });
  }
  const rawId = raw['id'];
  if (typeof rawId !== 'string' || rawId.length === 0 || rawId.length > 200) {
    return portabilityFailure('invalid-format', { detail: 'model-id' });
  }
  for (let index = 0; index < rawId.length; index += 1) {
    const code = rawId.charCodeAt(index);
    if (code <= 0x20 || code >= 0x7f) {
      return portabilityFailure('invalid-format', { detail: 'model-id' });
    }
  }
  const { mapWireIdToInternalId } = mapWireIdHelpers;
  const internalId = mapWireIdToInternalId(rawId, existingIds);
  if (internalId === null) {
    return portabilityFailure('invalid-format', { detail: 'model-id' });
  }
  existingIds.push(internalId);
  const contextWindow =
    optionalPositiveInt(raw['contextWindow']) ?? optionalPositiveInt(raw['contextLength']) ?? 8192;
  const rawMax =
    optionalPositiveInt(raw['maxOutputTokens']) ??
    optionalPositiveInt(raw['maxTokens']) ??
    optionalPositiveInt(raw['outputTokens']) ??
    1024;
  const maxOutputTokens = Math.min(rawMax, contextWindow);
  let input: readonly string[] = ['text'];
  if (Array.isArray(raw['input'])) {
    const modalities = raw['input'].filter(
      (item): item is string =>
        typeof item === 'string' && (INPUT_MODALITIES as readonly string[]).includes(item),
    );
    if (modalities.length !== raw['input'].length || modalities.length === 0) {
      return portabilityFailure('invalid-format', { detail: 'model-input' });
    }
    input = [...new Set(modalities)];
  }
  const name = typeof raw['name'] === 'string' && raw['name'].length > 0 ? raw['name'] : undefined;
  let thinking: Record<string, string> | undefined;
  if (isRecord(raw['thinking'])) {
    const entries: [string, string][] = [];
    for (const [key, value] of Object.entries(raw['thinking'])) {
      if (typeof value !== 'string' || value.length === 0) {
        return portabilityFailure('invalid-format', { detail: 'model-thinking' });
      }
      entries.push([key, value]);
    }
    thinking = Object.fromEntries(entries);
  }
  const model = parseModelDocument({
    id: internalId,
    provider: providerId,
    ...(name === undefined ? {} : { name }),
    input,
    contextWindow,
    maxOutputTokens,
    ...(thinking === undefined ? {} : { thinking }),
    source: 'user',
    ...(internalId === rawId ? {} : { wireId: rawId }),
  });
  if (!model.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', model.error),
    };
  }
  return { ok: true, value: model.value };
}

// Imported lazily through a stable binding to keep this module's pure import
// graph one-directional; the identity helper itself is pure core code.
import * as mapWireIdHelpers from '../providers/model-identity.js';

interface PiProviderRecord {
  readonly baseUrl: unknown;
  readonly api: unknown;
  readonly models: unknown;
}

/** Parse Pi `models.json` into a sanitized provider/model catalog. */
export function parsePiModelsJson(bytes: Uint8Array): PortabilityResult<ParsedModelsImport> {
  const json = parseJsonBytes(bytes);
  if (!json.ok) {
    return json;
  }
  if (!isRecord(json.value)) {
    return portabilityFailure('invalid-document', { detail: 'models-shape' });
  }
  const providersRaw = json.value['providers'];
  if (!isRecord(providersRaw)) {
    return portabilityFailure('invalid-document', { detail: 'models-providers' });
  }
  let droppedCredentialCount = 0;
  const providers: ProviderDocument[] = [];
  const models: ModelDocument[] = [];
  const providerSummaries: ParsedModelsImport['providerSummaries'][number][] = [];
  const providerIds = Object.keys(providersRaw).sort();

  for (const providerId of providerIds) {
    if (!ID_PATTERN.test(providerId)) {
      return portabilityFailure('invalid-format', { detail: 'provider-id' });
    }
    const recordRaw = providersRaw[providerId];
    if (!isRecord(recordRaw)) {
      return portabilityFailure('invalid-format', { detail: 'provider-shape' });
    }
    const record = recordRaw as unknown as PiProviderRecord;
    const baseUrl = record.baseUrl;
    const api = record.api;
    if (typeof baseUrl !== 'string' || baseUrl.length === 0) {
      return portabilityFailure('invalid-format', { detail: 'provider-endpoint' });
    }
    if (typeof api !== 'string' || !(PROVIDER_PROTOCOLS as readonly string[]).includes(api)) {
      return portabilityFailure('invalid-format', { detail: 'provider-api' });
    }
    const providerCredentialCount = countCredentialFields(recordRaw);
    droppedCredentialCount += providerCredentialCount;
    const providerParsed = parseProviderDocument({
      id: providerId,
      name: providerId,
      baseUrl,
      api,
      allowLanHttp: false,
    });
    if (!providerParsed.ok) {
      return {
        ok: false,
        error: portabilityErrorFromContract('invalid-document', providerParsed.error),
      };
    }
    const rawModels = recordRaw['models'];
    if (!Array.isArray(rawModels)) {
      return portabilityFailure('invalid-format', { detail: 'provider-models' });
    }
    const existingIds: string[] = [];
    const providerModels: ModelDocument[] = [];
    for (const rawModel of rawModels) {
      const mapped = mapPiModel(providerId, rawModel, existingIds);
      if (!mapped.ok) {
        return mapped;
      }
      providerModels.push(mapped.value);
      models.push(mapped.value);
    }
    providers.push(providerParsed.value);
    providerSummaries.push({
      id: providerId,
      name: providerId,
      api,
      modelCount: providerModels.length,
      droppedCredentialCount: providerCredentialCount,
    });
  }

  const parsedCatalog = parseConfigCatalogDocument({
    schemaVersion: 2,
    providers,
    models,
  });
  if (!parsedCatalog.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', parsedCatalog.error),
    };
  }
  return {
    ok: true,
    value: {
      catalog: parsedCatalog.value,
      providers: parsedCatalog.value.providers,
      models: parsedCatalog.value.models,
      droppedCredentialCount,
      providerSummaries,
    },
  };
}

export interface ParsedPromptImport {
  readonly promptId: string;
  readonly filename: string;
  readonly text: string;
  readonly targetField: 'systemPrompt' | 'agentsMd' | 'notes';
  readonly byteLength: number;
}

/** Parse one standalone prompt/profile Markdown/text file. */
export function parsePromptFile(
  filename: string,
  bytes: Uint8Array,
): PortabilityResult<ParsedPromptImport> {
  if (typeof filename !== 'string' || !SAFE_FILENAME_PATTERN.test(filename)) {
    return portabilityFailure('invalid-format', { detail: 'prompt-filename' });
  }
  const dot = filename.lastIndexOf('.');
  const extension = dot > 0 ? filename.slice(dot).toLowerCase() : '';
  if (extension !== '.md' && extension !== '.txt') {
    return portabilityFailure('invalid-format', { detail: 'prompt-extension' });
  }
  const stem = filename.slice(0, dot);
  if (!RECORD_ID_PATTERN.test(stem)) {
    return portabilityFailure('invalid-format', { detail: 'prompt-id' });
  }
  const decoded = decodeText(bytes);
  if (!decoded.ok) {
    return decoded;
  }
  const scanned = scanImportedText(decoded.value);
  if (!scanned.ok) {
    return scanned;
  }
  const lower = stem.toLowerCase();
  const targetField =
    lower.includes('agent') || lower.includes('profile')
      ? 'agentsMd'
      : lower.includes('note')
        ? 'notes'
        : 'systemPrompt';
  return {
    ok: true,
    value: {
      promptId: stem,
      filename,
      text: decoded.value,
      targetField,
      byteLength: bytes.length,
    },
  };
}

export interface ParsedProfileImport {
  readonly profiles: readonly ProfileDocument[];
  readonly catalog: ConfigCatalog | null;
  readonly isProjection: boolean;
  readonly droppedCredentialCount: number;
}

/**
 * Parse a standalone `profile` JSON or portable `config/model-profile.json`.
 * Profiles are sanitized (tools/preprocessing disabled); catalog credentials
 * are removed later by the import service before staging.
 */
export function parseProfileOrModelProfile(
  bytes: Uint8Array,
): PortabilityResult<ParsedProfileImport> {
  const json = parseJsonBytes(bytes);
  if (!json.ok) {
    return json;
  }
  if (!isRecord(json.value)) {
    return portabilityFailure('invalid-document', { detail: 'profile-shape' });
  }
  if ('profile_id' in json.value) {
    const parsed = parseProfileDocument(json.value);
    if (!parsed.ok) {
      return {
        ok: false,
        error: portabilityErrorFromContract('invalid-document', parsed.error),
      };
    }
    const sanitized = sanitizeImportedProfile(parsed.value);
    if (!sanitized.ok) {
      return sanitized;
    }
    return {
      ok: true,
      value: {
        profiles: [sanitized.value],
        catalog: null,
        isProjection: false,
        droppedCredentialCount: 0,
      },
    };
  }
  const projection = parseArchiveConfigProjection(json.value);
  if (!projection.ok) {
    return projection;
  }
  const profiles: ProfileDocument[] = [];
  for (const profile of projection.value.profiles) {
    const sanitized = sanitizeImportedProfile(profile);
    if (!sanitized.ok) {
      return sanitized;
    }
    profiles.push(sanitized.value);
  }
  let droppedCredentialCount = 0;
  for (const provider of projection.value.catalog.providers) {
    droppedCredentialCount += countCredentialFields(provider);
  }
  return {
    ok: true,
    value: {
      profiles,
      catalog: projection.value.catalog,
      isProjection: true,
      droppedCredentialCount,
    },
  };
}
