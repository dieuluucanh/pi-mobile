import type { ZodError, ZodType } from 'zod';

import { resolveSecurityBudget, type SecurityBudget } from '../security/budget.js';
import { checkProviderCredentials } from '../security/credentials.js';
import { createDiagnostic, type SecurityDiagnostic } from '../security/diagnostics.js';
import {
  ARRAY_ELEMENT_SCHEMA_KEY,
  isNormalizedRecord,
  normalizeOwnData,
  type KnownPathTree,
  type NormalizedRecord,
  type NormalizedValue,
} from '../security/own-data.js';
import {
  appendSafePath,
  UNKNOWN_PATH_SEGMENT,
  type SafePath,
  type SafePathSegment,
} from '../security/paths.js';
import { isSecretRef } from '../security/secret-ref.js';
import { readProviderAuthority } from './authority.js';
import {
  contractError,
  prefixContractError,
  type ContractError,
  type ContractResult,
} from './errors.js';
import {
  PRODUCT_SCHEMA_VERSION,
  catalogKnownPaths,
  catalogSchema,
  configLayerKnownPaths,
  configLayerSchema,
  memoryKnownPaths,
  memorySchema,
  modelKnownPaths,
  modelSchema,
  profileKnownPaths,
  profileSchema,
  providerKnownPaths,
  providerSchema,
  PROVIDER_SECRET_REFERENCE_SLOTS,
  SESSION_METADATA_VERSION,
  sessionMetadataKnownPaths,
  sessionMetadataSchema,
  workspaceInputKnownPaths,
  workspaceSchema,
  type ConfigCatalog,
  type ConfigLayerDocument,
  type MemoryRecordDocument,
  type ModelDocument,
  type ProfileDocument,
  type ProviderDocument,
  type SchemaProvider,
  type SessionMetadata,
  type WorkspaceDocument,
} from './schema.js';
import { upgradeV0Workspace, upgradeV1Document, upgradeV1Workspace } from './workspace-upgrade.js';

/**
 * Typed public parse boundary for the F0 contracts.
 *
 * Every entry point normalizes the **full** incoming value with Step 2's
 * own-data boundary before version dispatch, upgrade, projection or schema
 * validation. The raw Zod schemas never leave this package, and every failure
 * is a `ContractError` with a masked path: raw Zod issues, input values, URLs,
 * parser messages and arbitrary keys are never returned.
 */
export interface ParseOptions {
  readonly budget?: Partial<SecurityBudget>;
  /**
   * Injected generator for the one default project created when upgrading a
   * legacy workspace. Storage adapters pass their platform id generator; the
   * pure contract fallback derives a deterministic UUID from workspace_id.
   */
  readonly generateProjectId?: () => string;
}

interface NormalizedDocument {
  readonly value: NormalizedRecord;
  readonly budget: SecurityBudget;
}

function at(base: SafePath, segment: SafePathSegment, budget: SecurityBudget): SafePath {
  return appendSafePath(base, segment, budget.maxPathSegments);
}

function hasOwn(record: NormalizedRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function normalizeDocument(
  input: unknown,
  knownPaths: KnownPathTree,
  options: ParseOptions,
): ContractResult<NormalizedDocument> {
  const budget = resolveSecurityBudget(options.budget);
  const normalized = normalizeOwnData(input, { budget, knownPaths });
  if (!normalized.ok) {
    return {
      ok: false,
      error: contractError(
        'InvalidDocument',
        normalized.error.path,
        'normalization',
        normalized.error,
      ),
    };
  }
  if (!isNormalizedRecord(normalized.value)) {
    return { ok: false, error: contractError('InvalidDocument', [], 'shape') };
  }
  return { ok: true, value: { value: normalized.value, budget } };
}

type VersionRead =
  | { readonly ok: true; readonly version: 0 | 1 | 2 }
  | { readonly ok: false; readonly error: ContractError };

function readVersion(document: NormalizedRecord): VersionRead {
  if (!hasOwn(document, 'schemaVersion')) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'missing-version'),
    };
  }
  const raw = document['schemaVersion'];
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'invalid-version'),
    };
  }
  if (raw > PRODUCT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'newer-version'),
    };
  }
  if (raw === 0) {
    return { ok: true, version: 0 };
  }
  if (raw === 1) {
    return { ok: true, version: 1 };
  }
  if (raw === 2) {
    return { ok: true, version: 2 };
  }
  return {
    ok: false,
    error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'invalid-version'),
  };
}

function readSessionMetadataVersion(
  document: NormalizedRecord,
): ContractResult<typeof SESSION_METADATA_VERSION> {
  if (!hasOwn(document, 'schemaVersion')) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'missing-version'),
    };
  }
  const raw = document['schemaVersion'];
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'invalid-version'),
    };
  }
  if (raw > SESSION_METADATA_VERSION) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'newer-version'),
    };
  }
  if (raw !== SESSION_METADATA_VERSION) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'older-version'),
    };
  }
  return { ok: true, value: SESSION_METADATA_VERSION };
}

function isKnownTree(node: KnownPathTree | true | undefined): node is KnownPathTree {
  return typeof node === 'object' && node !== null;
}

/**
 * Mask one Zod issue path against the trusted schema-location tree. Known
 * segments survive; unknown object keys become `*`; array indices are
 * structural and survive. No arbitrary key can reach a diagnostic.
 */
function maskZodPath(
  tree: KnownPathTree,
  rawPath: readonly PropertyKey[],
  budget: SecurityBudget,
): SafePath {
  let node: KnownPathTree | true | undefined = tree;
  let path: SafePath = [];
  for (const segment of rawPath) {
    if (typeof segment === 'number' && Number.isSafeInteger(segment) && segment >= 0) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
      node = isKnownTree(node) ? node[ARRAY_ELEMENT_SCHEMA_KEY] : undefined;
      continue;
    }
    if (
      typeof segment === 'string' &&
      isKnownTree(node) &&
      Object.prototype.hasOwnProperty.call(node, segment)
    ) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
      node = node[segment];
      continue;
    }
    path = appendSafePath(path, UNKNOWN_PATH_SEGMENT, budget.maxPathSegments);
    node = undefined;
  }
  return path;
}

function zodFailure(
  error: ZodError,
  tree: KnownPathTree,
  base: SafePath,
  budget: SecurityBudget,
): ContractError {
  const issue = error.issues[0];
  let path = base;
  if (issue !== undefined) {
    for (const segment of maskZodPath(tree, issue.path, budget)) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
    }
  }
  return contractError('InvalidDocument', path, 'shape');
}

function parseWith<T>(
  schema: ZodType<T>,
  value: NormalizedValue,
  tree: KnownPathTree,
  base: SafePath,
  budget: SecurityBudget,
): ContractResult<T> {
  const result = schema.safeParse(value);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: zodFailure(result.error, tree, base, budget) };
}

function validateProviderRecord(
  provider: SchemaProvider,
  base: SafePath,
  budget: SecurityBudget,
): ContractResult<SchemaProvider> {
  // Step 4 owns the structural authority/userinfo check; Step 6 owns the
  // endpoint kind, LAN consent decision and peer verification.
  const authority = readProviderAuthority(provider.baseUrl, {
    path: at(base, 'baseUrl', budget),
    budget,
  });
  if (!authority.ok) {
    return authority;
  }

  // SAFETY: `provider` is the output of a Zod schema parsed from a value that
  // Step 2 own-data normalization already made inert, so it is a plain record
  // with own data descriptors only; TypeScript cannot see that provenance.
  const credentialInput = provider as unknown as NormalizedRecord;
  const credentials = checkProviderCredentials(
    credentialInput,
    { referenceSlots: PROVIDER_SECRET_REFERENCE_SLOTS },
    { path: base, budget },
  );
  if (!credentials.ok) {
    const issue = credentials.issues[0];
    return issue === undefined
      ? { ok: false, error: contractError('ProviderCredentialInvalid', base, 'credential') }
      : {
          ok: false,
          error: contractError('ProviderCredentialInvalid', issue.path, 'credential', issue),
        };
  }

  // A SecretRef-shaped value is legitimate only in a declared slot. Do not let
  // an ordinary header/option smuggle a reference past the credential policy.
  const smuggled = findUndeclaredReference(provider, base, budget);
  if (smuggled !== undefined) {
    return {
      ok: false,
      error: contractError('ProviderCredentialInvalid', smuggled.path, 'credential', smuggled),
    };
  }

  return { ok: true, value: provider };
}

/**
 * Present one already-validated schema provider as its public document type.
 *
 * This is the single narrowing boundary in the parse route. `ProviderDocument`
 * brands the four canonical credential slots (`headers.authorization`,
 * `headers['x-api-key']`, `options.apikey`, `options.api_key`) as `SecretRef`,
 * while the Zod-inferred `SchemaProvider` types those maps plainly: the runtime
 * refusal is `validateProviderRecord` -> `checkProviderCredentials`, not the
 * schema shape, so the brand lives in the public type only and the Zod
 * constants stay byte-identical.
 */
function toProviderDocument(provider: SchemaProvider): ProviderDocument {
  // SAFETY: `validateProviderRecord` has already refused, with
  // `ProviderCredentialInvalid`/`LiteralCredential`, every non-`SecretRef` value
  // in a declared credential slot before any caller can reach this helper, and
  // it has also refused ref smuggling outside those slots. TypeScript cannot
  // carry that control-flow guarantee across the helper boundary, so this cast
  // records it. No other cast is needed: the record's non-slot fields and both
  // `Record` index signatures are unchanged, so the value flows into
  // `CatalogMaps.providerById` and `ResolvedConfig.provider` as-is.
  return provider as ProviderDocument;
}

/**
 * Refuse a `SecretRef`-shaped value in a header/option key that the schema has
 * not declared as a reference slot. Only fixed credential names ever appear in
 * a diagnostic; an arbitrary key is masked as `*`.
 */
function findUndeclaredReference(
  provider: SchemaProvider,
  base: SafePath,
  budget: SecurityBudget,
): SecurityDiagnostic | undefined {
  const declared = new Set(PROVIDER_SECRET_REFERENCE_SLOTS);
  for (const surface of ['headers', 'options'] as const) {
    const values = provider[surface];
    if (values === undefined) {
      continue;
    }
    for (const key of Object.getOwnPropertyNames(values)) {
      const value = values[key];
      if (!isSecretRef(value)) {
        continue;
      }
      if (declared.has(`${surface}.${key.toLowerCase()}`)) {
        continue;
      }
      return createDiagnostic(
        'UndeclaredReferenceSlot',
        appendSafePath(at(base, surface, budget), UNKNOWN_PATH_SEGMENT, budget.maxPathSegments),
        surface === 'headers' ? 'credential-header' : 'credential-option',
      );
    }
  }
  return undefined;
}

function validCapabilityEvidenceValue(entry: {
  readonly capability: string;
  readonly source: string;
  readonly value?: unknown;
}): boolean {
  if (entry.source === 'unknown') {
    return entry.value === undefined;
  }
  if (entry.value === undefined) {
    return false;
  }
  switch (entry.capability) {
    case 'contextWindow':
    case 'maxOutputTokens':
      return (
        typeof entry.value === 'number' && Number.isSafeInteger(entry.value) && entry.value > 0
      );
    case 'input': {
      if (!Array.isArray(entry.value) || entry.value.length === 0) {
        return false;
      }
      const seen = new Set<string>();
      for (const modality of entry.value) {
        if (typeof modality !== 'string' || seen.has(modality)) {
          return false;
        }
        seen.add(modality);
      }
      return true;
    }
    case 'thinking':
      return typeof entry.value === 'object' && entry.value !== null && !Array.isArray(entry.value);
    default:
      return false;
  }
}

function validateModelRecord(
  model: ModelDocument,
  base: SafePath,
  budget: SecurityBudget,
): ContractResult<ModelDocument> {
  const seen = new Set<string>();
  for (const modality of model.input) {
    if (seen.has(modality)) {
      return {
        ok: false,
        error: contractError('InvalidDocument', at(base, 'input', budget), 'duplicate'),
      };
    }
    seen.add(modality);
  }
  if (model.maxOutputTokens > model.contextWindow) {
    return {
      ok: false,
      error: contractError('InvalidDocument', at(base, 'maxOutputTokens', budget), 'range'),
    };
  }

  if (model.capabilityEvidence !== undefined) {
    const evidenceBase = at(base, 'capabilityEvidence', budget);
    const wireId = model.wireId ?? model.id;
    const evidenceKeys = new Set<string>();
    for (let index = 0; index < model.capabilityEvidence.length; index += 1) {
      const entry = model.capabilityEvidence[index];
      if (entry === undefined) {
        continue;
      }
      const entryBase = at(evidenceBase, index, budget);
      if (entry.model !== wireId) {
        return {
          ok: false,
          error: contractError('InvalidDocument', at(entryBase, 'model', budget), 'shape'),
        };
      }
      if (entry.endpoint.includes('?') || entry.endpoint.includes('#')) {
        return {
          ok: false,
          error: contractError('InvalidDocument', at(entryBase, 'endpoint', budget), 'shape'),
        };
      }
      const authority = readProviderAuthority(entry.endpoint, {
        path: at(entryBase, 'endpoint', budget),
        budget,
      });
      if (!authority.ok) {
        return authority;
      }
      if (!validCapabilityEvidenceValue(entry)) {
        return {
          ok: false,
          error: contractError('InvalidDocument', entryBase, 'shape'),
        };
      }
      const key = [
        entry.capability,
        entry.protocol,
        entry.endpoint,
        entry.model,
        String(entry.version),
      ].join('\u0000');
      if (evidenceKeys.has(key)) {
        return {
          ok: false,
          error: contractError('InvalidDocument', entryBase, 'duplicate'),
        };
      }
      evidenceKeys.add(key);
    }
  }
  return { ok: true, value: model };
}

/** Parse one provider entity record (no independent version). */
export function parseProviderDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ProviderDocument> {
  const normalized = normalizeDocument(input, providerKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const parsed = parseWith(
    providerSchema,
    normalized.value.value,
    providerKnownPaths,
    [],
    normalized.value.budget,
  );
  if (!parsed.ok) {
    return parsed;
  }
  const checked = validateProviderRecord(parsed.value, [], normalized.value.budget);
  if (!checked.ok) {
    return checked;
  }
  return { ok: true, value: toProviderDocument(checked.value) };
}

/** Parse one model entity record (no independent version). */
export function parseModelDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ModelDocument> {
  const normalized = normalizeDocument(input, modelKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const parsed = parseWith(
    modelSchema,
    normalized.value.value,
    modelKnownPaths,
    [],
    normalized.value.budget,
  );
  if (!parsed.ok) {
    return parsed;
  }
  return validateModelRecord(parsed.value, [], normalized.value.budget);
}

/**
 * Parse the product-owned session metadata embedded in a Pi session header.
 * `schemaVersion` is dispatched before shape validation: a newer version is
 * refused closed (`UnsupportedSchemaVersion`), an unknown field is refused by
 * the strict schema, and duplicate context entry ids are refused.
 */
export function parseSessionMetadataDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<SessionMetadata> {
  const normalized = normalizeDocument(input, sessionMetadataKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const budget = normalized.value.budget;
  const version = readSessionMetadataVersion(normalized.value.value);
  if (!version.ok) {
    return version;
  }
  const parsed = parseWith(
    sessionMetadataSchema,
    normalized.value.value,
    sessionMetadataKnownPaths,
    [],
    budget,
  );
  if (!parsed.ok) {
    return parsed;
  }
  const seen = new Set<string>();
  for (let index = 0; index < parsed.value.contextEntryIds.length; index += 1) {
    const id = parsed.value.contextEntryIds[index];
    if (id === undefined) {
      continue;
    }
    if (seen.has(id)) {
      return {
        ok: false,
        error: contractError('InvalidDocument', ['contextEntryIds', index], 'duplicate'),
      };
    }
    seen.add(id);
  }
  return parsed;
}

/** Parse one profile/use-case entity record (no independent version). */
export function parseProfileDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ProfileDocument> {
  const normalized = normalizeDocument(input, profileKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  return parseWith(
    profileSchema,
    normalized.value.value,
    profileKnownPaths,
    [],
    normalized.value.budget,
  );
}

/** Parse one memory entity record (no independent version). */
export function parseMemoryDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<MemoryRecordDocument> {
  const normalized = normalizeDocument(input, memoryKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  return parseWith(
    memorySchema,
    normalized.value.value,
    memoryKnownPaths,
    [],
    normalized.value.budget,
  );
}

function validateWorkspaceProjects(document: WorkspaceDocument): ContractError | undefined {
  const projectIds = new Set<string>();
  for (let index = 0; index < document.projects.length; index += 1) {
    const project = document.projects[index];
    if (project === undefined) {
      continue;
    }
    if (projectIds.has(project.id)) {
      return contractError('DuplicateProjectId', ['projects', index, 'id'], 'duplicate');
    }
    projectIds.add(project.id);
  }
  if (!projectIds.has(document.defaultProjectId)) {
    return contractError('UnknownProjectId', ['defaultProjectId'], 'missing-reference');
  }
  if (!projectIds.has(document.lastActiveProjectId)) {
    return contractError('UnknownProjectId', ['lastActiveProjectId'], 'missing-reference');
  }
  for (let index = 0; index < document.sessionIndex.length; index += 1) {
    const entry = document.sessionIndex[index];
    if (entry === undefined) {
      continue;
    }
    if (!projectIds.has(entry.projectId)) {
      return contractError(
        'UnknownProjectId',
        ['sessionIndex', index, 'projectId'],
        'missing-reference',
      );
    }
  }
  return undefined;
}

/**
 * Parse the portable `workspace.json` contract.
 *
 * `schemaVersion: 2` is validated directly. Shipped v1 and F0 v0 documents
 * follow the pure, one-way upgrade chain to v2 (v0 drops v0-only authority
 * fields; v1 receives exactly one default `My chats` project and assigns every
 * original session entry to it once), then the result is fully revalidated.
 * Numeric versions newer than 2 fail `UnsupportedSchemaVersion`.
 */
export function parseWorkspaceDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<WorkspaceDocument> {
  const normalized = normalizeDocument(input, workspaceInputKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const budget = normalized.value.budget;
  const version = readVersion(normalized.value.value);
  if (!version.ok) {
    return version;
  }

  const generateProjectId = options.generateProjectId;
  let candidate: NormalizedRecord;
  if (version.version === 2) {
    candidate = normalized.value.value;
  } else if (version.version === 1) {
    candidate = upgradeV1Workspace(normalized.value.value, generateProjectId);
  } else {
    candidate = upgradeV1Workspace(upgradeV0Workspace(normalized.value.value), generateProjectId);
  }
  const parsed = parseWith(workspaceSchema, candidate, workspaceInputKnownPaths, [], budget);
  if (!parsed.ok) {
    return parsed;
  }
  const referenceError = validateWorkspaceProjects(parsed.value);
  if (referenceError !== undefined) {
    return { ok: false, error: referenceError };
  }
  return parsed;
}

/**
 * Parse one versioned config layer document over the closed v1 allowlist.
 * Unknown override groups (URL, consent, credentials, trust, scope grants,
 * provider records, execution permissions) are refused by the strict schema.
 */
export function parseConfigLayerDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ConfigLayerDocument> {
  return parseConfigLayerAt(input, [], options);
}

function parseConfigLayerAt(
  input: unknown,
  base: SafePath,
  options: ParseOptions,
): ContractResult<ConfigLayerDocument> {
  const budget = resolveSecurityBudget(options.budget);
  const normalized = normalizeDocument(input, configLayerKnownPaths, { budget });
  if (!normalized.ok) {
    return { ok: false, error: prefixContractError(normalized.error, base, budget) };
  }
  const document = normalized.value.value;
  const version = readVersion(document);
  if (!version.ok) {
    return { ok: false, error: prefixContractError(version.error, base, budget) };
  }
  if (version.version === 0) {
    return {
      ok: false,
      error: contractError(
        'UnsupportedSchemaVersion',
        at(base, 'schemaVersion', budget),
        'older-version',
      ),
    };
  }
  const candidate = version.version === 1 ? upgradeV1Document(document) : document;
  return parseWith(configLayerSchema, candidate, configLayerKnownPaths, base, budget);
}

/**
 * Parse the versioned config catalog and validate every provider before any
 * selection: structural authority/userinfo, declared credential slots and
 * duplicate provider IDs. Model records are then checked for duplicate
 * provider-qualified IDs and declared provider references.
 */
export function parseConfigCatalogDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ConfigCatalog> {
  const normalized = normalizeDocument(input, catalogKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const budget = normalized.value.budget;
  const version = readVersion(normalized.value.value);
  if (!version.ok) {
    return version;
  }
  if (version.version === 0) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'older-version'),
    };
  }

  const candidate =
    version.version === 1 ? upgradeV1Document(normalized.value.value) : normalized.value.value;
  const parsed = parseWith(catalogSchema, candidate, catalogKnownPaths, [], budget);
  if (!parsed.ok) {
    return parsed;
  }
  const catalog = parsed.value;

  for (let index = 0; index < catalog.providers.length; index += 1) {
    const provider = catalog.providers[index];
    if (provider === undefined) {
      continue;
    }
    const checked = validateProviderRecord(provider, ['providers', index], budget);
    if (!checked.ok) {
      return checked;
    }
  }

  const providerIds = new Set<string>();
  for (let index = 0; index < catalog.providers.length; index += 1) {
    const provider = catalog.providers[index];
    if (provider === undefined) {
      continue;
    }
    if (providerIds.has(provider.id)) {
      return {
        ok: false,
        error: contractError('DuplicateProviderId', ['providers', index, 'id'], 'duplicate'),
      };
    }
    providerIds.add(provider.id);
  }

  const modelKeys = new Set<string>();
  for (let index = 0; index < catalog.models.length; index += 1) {
    const model = catalog.models[index];
    if (model === undefined) {
      continue;
    }
    const checked = validateModelRecord(model, ['models', index], budget);
    if (!checked.ok) {
      return checked;
    }
    const key = `${model.provider}\u0000${model.id}`;
    if (modelKeys.has(key)) {
      return {
        ok: false,
        error: contractError('DuplicateModelId', ['models', index, 'id'], 'duplicate'),
      };
    }
    modelKeys.add(key);
    if (!providerIds.has(model.provider)) {
      return {
        ok: false,
        error: contractError(
          'UnknownProviderId',
          ['models', index, 'provider'],
          'missing-reference',
        ),
      };
    }
  }

  return { ok: true, value: { ...catalog, providers: catalog.providers.map(toProviderDocument) } };
}
