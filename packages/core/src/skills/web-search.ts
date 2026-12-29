/**
 * Provider-hosted web-search policy, per-turn consent, disclosure and citation
 * validation (ADR 0010, plan step 23).
 *
 * Everything here is pure and clock-free:
 * - default execution is deny; only a validated per-turn permission bound to
 *   the exact provider/model/turn can authorize one web-search turn;
 * - the approved path is `openai-responses` only, with the provider-hosted
 *   `web_search` tool and `max_tool_calls: 5`;
 * - imported profiles, model output, pages, files and ordinary config/tool
 *   data have no input channel here and can never grant execution;
 * - incognito keeps the tool disabled;
 * - disclosures contain no secret material;
 * - source annotations require safe `http(s)` URLs, bounded titles and spans
 *   inside the returned assistant text.
 */

import { readProviderAuthority } from '../contracts/authority.js';
import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import {
  WEB_SEARCH_LIMITS,
  WEB_SEARCH_PROVIDER_TOOL,
  getApprovedSkill,
  type ApprovedSkillEntry,
  type WebSearchLimits,
} from './registry.js';
import {
  WEB_SEARCH_SKILL_ID,
  WEB_SEARCH_SKILL_VERSION,
  WEB_SEARCH_SOURCE_ANNOTATION_VERSION,
  type WebSearchSourceAnnotation,
  type WebSearchSourceRejection,
  type WebSearchSupportedProtocol,
} from './types.js';

// ---------------------------------------------------------------------------
// Per-turn permission and default-deny resolver
// ---------------------------------------------------------------------------

export const WEB_SEARCH_DENIAL_REASONS = [
  'consent-required',
  'permission-invalid',
  'consent-expired',
  'turn-mismatch',
  'permission-target-mismatch',
  'incognito-disabled',
  'unsupported-protocol',
  'unsupported-model',
  'query-too-long',
] as const;
export type WebSearchDenialReason = (typeof WEB_SEARCH_DENIAL_REASONS)[number];

/**
 * A single-turn consent token created by an explicit user choice for one
 * provider/model/protocol/turn. It is deliberately unguessable in shape from
 * config, model output or page text: all binding fields must match.
 */
export interface WebSearchTurnPermission {
  readonly granted: true;
  readonly skillId: typeof WEB_SEARCH_SKILL_ID;
  readonly skillVersion: typeof WEB_SEARCH_SKILL_VERSION;
  readonly scope: 'per-turn';
  readonly turnRef: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly protocol: WebSearchSupportedProtocol;
  readonly expiresAtMs?: number;
}

export interface GrantWebSearchTurnPermissionInput {
  readonly turnRef: string;
  readonly provider: ProviderDocument;
  readonly model: ModelDocument;
  /** Caller-supplied expiry instant; no clock is read here. */
  readonly expiresAtMs?: number;
}

function isSafeOpaqueRef(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

/** Build one frozen per-turn permission for an explicit user consent. */
export function grantWebSearchTurnPermission(
  input: GrantWebSearchTurnPermissionInput,
): WebSearchTurnPermission {
  if (!isSafeOpaqueRef(input.turnRef)) {
    throw new RangeError('turnRef must be a safe opaque reference.');
  }
  if (input.expiresAtMs !== undefined && !Number.isSafeInteger(input.expiresAtMs)) {
    throw new RangeError('expiresAtMs must be a safe integer when present.');
  }
  return Object.freeze({
    granted: true as const,
    skillId: WEB_SEARCH_SKILL_ID,
    skillVersion: WEB_SEARCH_SKILL_VERSION,
    scope: 'per-turn' as const,
    turnRef: input.turnRef,
    providerId: input.provider.id,
    modelId: input.model.id,
    protocol: 'openai-responses' as const,
    ...(input.expiresAtMs === undefined ? {} : { expiresAtMs: input.expiresAtMs }),
  });
}

export interface WebSearchTurnInput {
  /** Explicit per-turn permission; absence is a default deny. */
  readonly permission?: unknown;
  /** Incognito disables provider-hosted search entirely. */
  readonly incognito?: boolean;
  /** Caller-supplied instant checked against `permission.expiresAtMs`. */
  readonly nowMs?: number;
  /** Caller-supplied character length of the turn text, bounded by policy. */
  readonly queryChars?: number;
}

export interface ResolveWebSearchTurnInput extends WebSearchTurnInput {
  readonly provider: ProviderDocument;
  readonly model: ModelDocument;
  /** Opaque current turn reference matched against the permission. */
  readonly turnRef: string;
}

export interface WebSearchTransportConfig {
  readonly skillId: typeof WEB_SEARCH_SKILL_ID;
  readonly skillVersion: typeof WEB_SEARCH_SKILL_VERSION;
  readonly tool: 'web_search';
  readonly maxToolCalls: 5;
  readonly maxWallClockMs: 60_000;
  readonly maxResponseBytes: 8_388_608;
  readonly maxSources: 64;
  readonly maxQueryChars: 4_000;
}

export interface WebSearchProviderIdentity {
  readonly providerId: string;
  readonly displayName: string;
  readonly kind: 'openai' | 'configured-compatible';
  readonly destinationOrigin: string | null;
  readonly protocol: 'openai-responses';
}

export interface WebSearchDisclosure {
  readonly version: 1;
  readonly skillId: typeof WEB_SEARCH_SKILL_ID;
  readonly skillVersion: typeof WEB_SEARCH_SKILL_VERSION;
  readonly provider: WebSearchProviderIdentity;
  readonly downstreamSearchService: string;
  readonly dataSent: {
    readonly query: string;
    readonly conversationContext: string;
  };
  readonly costBasis: string;
  readonly retention: string;
  readonly scope: {
    readonly permission: 'per-turn-explicit-consent';
    readonly tool: 'provider-hosted web search';
    readonly providerToolType: 'web_search';
  };
  readonly bounds: {
    readonly maxToolCallsPerTurn: 5;
    readonly providerRequestCap: { readonly field: 'max_tool_calls'; readonly value: 5 };
    readonly maxWallClockMs: 60_000;
    readonly maxResponseBytes: 8_388_608;
    readonly maxQueryChars: 4_000;
    readonly maxSources: 64;
  };
  readonly disabledByDefault: true;
  readonly requiresExplicitConsent: true;
}

export type WebSearchTurnResolution =
  | {
      readonly allowed: true;
      readonly skill: ApprovedSkillEntry;
      readonly limits: WebSearchLimits;
      readonly transport: WebSearchTransportConfig;
      readonly disclosure: WebSearchDisclosure;
    }
  | {
      readonly allowed: false;
      readonly reason: WebSearchDenialReason;
      readonly disclosure: WebSearchDisclosure;
    };

function recordsOwnData(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PERMISSION_KEYS: ReadonlySet<string> = new Set([
  'granted',
  'skillId',
  'skillVersion',
  'scope',
  'turnRef',
  'providerId',
  'modelId',
  'protocol',
  'expiresAtMs',
]);

function validatePermission(
  permission: unknown,
): { readonly ok: true; readonly value: WebSearchTurnPermission } | { readonly ok: false } {
  if (!recordsOwnData(permission)) {
    return { ok: false };
  }
  if (Object.keys(permission).some((key) => !PERMISSION_KEYS.has(key))) {
    return { ok: false };
  }
  if (
    permission['granted'] !== true ||
    permission['skillId'] !== WEB_SEARCH_SKILL_ID ||
    permission['skillVersion'] !== WEB_SEARCH_SKILL_VERSION ||
    permission['scope'] !== 'per-turn' ||
    !isSafeOpaqueRef(permission['turnRef']) ||
    !isSafeId(permission['providerId']) ||
    !isSafeId(permission['modelId']) ||
    permission['protocol'] !== 'openai-responses'
  ) {
    return { ok: false };
  }
  const expiresAtMs = permission['expiresAtMs'];
  if (
    expiresAtMs !== undefined &&
    (typeof expiresAtMs !== 'number' || !Number.isSafeInteger(expiresAtMs))
  ) {
    return { ok: false };
  }
  const value: WebSearchTurnPermission = Object.freeze({
    granted: true,
    skillId: WEB_SEARCH_SKILL_ID,
    skillVersion: WEB_SEARCH_SKILL_VERSION,
    scope: 'per-turn',
    turnRef: permission['turnRef'],
    providerId: permission['providerId'],
    modelId: permission['modelId'],
    protocol: 'openai-responses',
    ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
  });
  return { ok: true, value };
}

function providerIdentity(provider: ProviderDocument): WebSearchProviderIdentity {
  const authority = readProviderAuthority(provider.baseUrl);
  const isOpenAi = authority.ok && authority.value.hostname === 'api.openai.com';
  return Object.freeze({
    providerId: provider.id,
    displayName: provider.name,
    kind: isOpenAi ? 'openai' : 'configured-compatible',
    destinationOrigin: authority.ok ? authority.value.origin : null,
    protocol: 'openai-responses' as const,
  });
}

/**
 * Pure consent/disclosure text for the approved provider-hosted web-search
 * path. It never reads credentials, headers or options and contains no secret
 * material.
 */
export function describeWebSearchDisclosure(
  provider: ProviderDocument,
  _model?: ModelDocument,
): WebSearchDisclosure {
  const identity = providerIdentity(provider);
  const downstream =
    identity.kind === 'openai'
      ? 'OpenAI web search (provider-hosted Responses web_search tool)'
      : 'Provider-hosted Responses web_search tool; the configured compatible provider determines its downstream search service';
  return Object.freeze({
    version: 1 as const,
    skillId: WEB_SEARCH_SKILL_ID,
    skillVersion: WEB_SEARCH_SKILL_VERSION,
    provider: identity,
    downstreamSearchService: downstream,
    dataSent: Object.freeze({
      query:
        'The text of this turn is sent to the configured provider to form and run the web search.',
      conversationContext:
        'Conversation context included in this turn request (messages and system instructions) may accompany the query per the provider protocol.',
    }),
    costBasis:
      'The provider may charge per web search/tool call in addition to normal token usage; check the configured provider pricing.',
    retention:
      "Provider-side search and retention follow the configured provider's published policy. Pi-Mobile keeps only minimal redacted audit aggregates, never raw queries or page content.",
    scope: Object.freeze({
      permission: 'per-turn-explicit-consent' as const,
      tool: 'provider-hosted web search' as const,
      providerToolType: 'web_search' as const,
    }),
    bounds: Object.freeze({
      maxToolCallsPerTurn: WEB_SEARCH_LIMITS.maxToolCallsPerTurn,
      providerRequestCap: Object.freeze({
        field: 'max_tool_calls' as const,
        value: WEB_SEARCH_PROVIDER_TOOL.maxToolCalls,
      }),
      maxWallClockMs: WEB_SEARCH_LIMITS.maxWallClockMs,
      maxResponseBytes: WEB_SEARCH_LIMITS.maxResponseBytes,
      maxQueryChars: WEB_SEARCH_LIMITS.maxQueryChars,
      maxSources: WEB_SEARCH_LIMITS.maxSources,
    }),
    disabledByDefault: true as const,
    requiresExplicitConsent: true as const,
  });
}

function denied(
  reason: WebSearchDenialReason,
  disclosure: WebSearchDisclosure,
): WebSearchTurnResolution {
  return Object.freeze({ allowed: false, reason, disclosure });
}

function transportConfig(): WebSearchTransportConfig {
  return Object.freeze({
    skillId: WEB_SEARCH_SKILL_ID,
    skillVersion: WEB_SEARCH_SKILL_VERSION,
    tool: 'web_search' as const,
    maxToolCalls: WEB_SEARCH_PROVIDER_TOOL.maxToolCalls,
    maxWallClockMs: WEB_SEARCH_LIMITS.maxWallClockMs,
    maxResponseBytes: WEB_SEARCH_LIMITS.maxResponseBytes,
    maxSources: WEB_SEARCH_LIMITS.maxSources,
    maxQueryChars: WEB_SEARCH_LIMITS.maxQueryChars,
  });
}

export type WebSearchAvailability =
  | {
      readonly available: true;
      readonly disclosure: WebSearchDisclosure;
    }
  | {
      readonly available: false;
      readonly reason: 'incognito-disabled' | 'unsupported-protocol' | 'unsupported-model';
      readonly disclosure: WebSearchDisclosure;
    };

/**
 * Shell-facing availability check before asking for consent. It uses the same
 * default-deny resolver with no permission: `consent-required` means the
 * skill is available and may be enabled for one turn; only incognito or an
 * unsupported protocol/model makes the control unavailable.
 */
export function resolveWebSearchAvailability(input: {
  readonly provider: ProviderDocument;
  readonly model: ModelDocument;
  readonly incognito?: boolean;
}): WebSearchAvailability {
  const resolution = resolveWebSearchTurn({
    provider: input.provider,
    model: input.model,
    turnRef: 'availability',
    ...(input.incognito === undefined ? {} : { incognito: input.incognito }),
  });
  if (
    !resolution.allowed &&
    (resolution.reason === 'incognito-disabled' ||
      resolution.reason === 'unsupported-protocol' ||
      resolution.reason === 'unsupported-model')
  ) {
    return Object.freeze({
      available: false as const,
      reason: resolution.reason,
      disclosure: resolution.disclosure,
    });
  }
  return Object.freeze({
    available: true as const,
    disclosure: resolution.disclosure,
  });
}

/**
 * Resolve whether exactly one web-search turn may execute.
 *
 * Failures are explicit denials with zero tool calls. The existing generic
 * config/tool/preprocessing deny is untouched; only this dedicated resolver
 * can allow the reviewed skill.
 */
export function resolveWebSearchTurn(input: ResolveWebSearchTurnInput): WebSearchTurnResolution {
  const disclosure = describeWebSearchDisclosure(input.provider, input.model);

  if (input.incognito === true) {
    return denied('incognito-disabled', disclosure);
  }
  if (input.provider.api !== 'openai-responses') {
    return denied('unsupported-protocol', disclosure);
  }
  const skill = getApprovedSkill(WEB_SEARCH_SKILL_ID, WEB_SEARCH_SKILL_VERSION);
  if (skill === undefined) {
    return denied('unsupported-protocol', disclosure);
  }
  if (
    input.model.provider !== input.provider.id ||
    !input.model.input.includes('text') ||
    !isSafeId(input.model.id)
  ) {
    return denied('unsupported-model', disclosure);
  }
  if (input.permission === undefined || input.permission === null) {
    return denied('consent-required', disclosure);
  }
  const permission = validatePermission(input.permission);
  if (!permission.ok) {
    return denied('permission-invalid', disclosure);
  }
  const value = permission.value;
  if (value.turnRef !== input.turnRef) {
    return denied('turn-mismatch', disclosure);
  }
  if (value.providerId !== input.provider.id || value.modelId !== input.model.id) {
    return denied('permission-target-mismatch', disclosure);
  }
  if (value.expiresAtMs !== undefined) {
    if (
      input.nowMs === undefined ||
      typeof input.nowMs !== 'number' ||
      !Number.isFinite(input.nowMs) ||
      input.nowMs >= value.expiresAtMs
    ) {
      return denied('consent-expired', disclosure);
    }
  }
  if (
    input.queryChars !== undefined &&
    (typeof input.queryChars !== 'number' ||
      !Number.isFinite(input.queryChars) ||
      input.queryChars > skill.limits.maxQueryChars)
  ) {
    return denied('query-too-long', disclosure);
  }

  return Object.freeze({
    allowed: true as const,
    skill,
    limits: skill.limits,
    transport: transportConfig(),
    disclosure,
  });
}

// ---------------------------------------------------------------------------
// Source annotation validation (safe URLs, bounded spans, caller metadata)
// ---------------------------------------------------------------------------

function hasControlOrLineBreak(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

/** Validate and normalize a safe http/https source URL; no userinfo/commands. */
export function sanitizeWebSearchSourceUrl(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false } {
  if (typeof raw !== 'string') {
    return { ok: false };
  }
  const value = raw.trim();
  if (
    value.length === 0 ||
    value.length > WEB_SEARCH_LIMITS.maxSourceUrlChars ||
    value !== raw ||
    hasControlOrLineBreak(value) ||
    value.includes('\\')
  ) {
    return { ok: false };
  }
  const authority = readProviderAuthority(value);
  if (!authority.ok) {
    return { ok: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false };
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hostname.length === 0
  ) {
    return { ok: false };
  }
  return { ok: true, value: parsed.href };
}

function sanitizeTitle(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false } {
  if (typeof raw !== 'string' || hasControlOrLineBreak(raw)) {
    return { ok: false };
  }
  const value = raw.trim();
  if (value.length === 0 || value.length > WEB_SEARCH_LIMITS.maxSourceTitleChars) {
    return { ok: false };
  }
  return { ok: true, value };
}

function validSpan(
  start: unknown,
  end: unknown,
  returnedTextLength: number,
): { readonly ok: true; readonly startIndex: number; readonly endIndex: number } | null {
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(returnedTextLength) ||
    returnedTextLength < 0 ||
    start < 0 ||
    end <= start ||
    end > returnedTextLength
  ) {
    return null;
  }
  return { ok: true, startIndex: start, endIndex: end };
}

/** Validate an already-normalized source annotation against returned text. */
export function validateWebSearchSourceAnnotation(
  value: unknown,
  returnedTextLength: number,
):
  | { readonly ok: true; readonly value: WebSearchSourceAnnotation }
  | { readonly ok: false; readonly reason: WebSearchSourceRejection } {
  if (!recordsOwnData(value)) {
    return { ok: false, reason: 'not-an-annotation' };
  }
  const allowedKeys = new Set([
    'version',
    'title',
    'url',
    'startIndex',
    'endIndex',
    'attribution',
    'retrievedAt',
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    return { ok: false, reason: 'malformed' };
  }
  if (value['version'] !== WEB_SEARCH_SOURCE_ANNOTATION_VERSION) {
    return { ok: false, reason: 'malformed' };
  }
  const title = sanitizeTitle(value['title']);
  if (!title.ok) {
    return { ok: false, reason: 'bad-title' };
  }
  const url = sanitizeWebSearchSourceUrl(value['url']);
  if (!url.ok) {
    return { ok: false, reason: 'unsafe-url' };
  }
  const span = validSpan(value['startIndex'], value['endIndex'], returnedTextLength);
  if (span === null) {
    return { ok: false, reason: 'invalid-span' };
  }
  const attribution = optionalBoundedText(
    value['attribution'],
    WEB_SEARCH_LIMITS.maxAttributionChars,
  );
  if (attribution === false) {
    return { ok: false, reason: 'bad-attribution' };
  }
  const retrievedAt = optionalBoundedText(
    value['retrievedAt'],
    WEB_SEARCH_LIMITS.maxRetrievedAtChars,
  );
  if (retrievedAt === false) {
    return { ok: false, reason: 'bad-retrieved-at' };
  }
  const annotation: WebSearchSourceAnnotation = {
    version: WEB_SEARCH_SOURCE_ANNOTATION_VERSION,
    title: title.value,
    url: url.value,
    startIndex: span.startIndex,
    endIndex: span.endIndex,
    ...(attribution === undefined ? {} : { attribution }),
    ...(retrievedAt === undefined ? {} : { retrievedAt }),
  };
  return { ok: true, value: Object.freeze(annotation) };
}

function optionalBoundedText(value: unknown, max: number): string | undefined | false {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || hasControlOrLineBreak(value)) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) {
    return false;
  }
  return trimmed;
}

/**
 * Parse a raw OpenAI Responses `url_citation` annotation and bind it to the
 * returned assistant text. Extra provider fields are ignored; unsupported
 * annotation types and malformed fields fail closed.
 */
export function parseOpenAiUrlCitation(
  value: unknown,
  returnedTextLength: number,
):
  | { readonly ok: true; readonly value: WebSearchSourceAnnotation }
  | { readonly ok: false; readonly reason: WebSearchSourceRejection } {
  if (!recordsOwnData(value)) {
    return { ok: false, reason: 'not-an-annotation' };
  }
  if (value['type'] !== 'url_citation') {
    return { ok: false, reason: 'unsupported-type' };
  }
  const candidate = {
    version: WEB_SEARCH_SOURCE_ANNOTATION_VERSION,
    title: value['title'],
    url: value['url'],
    startIndex: value['start_index'],
    endIndex: value['end_index'],
  };
  return validateWebSearchSourceAnnotation(candidate, returnedTextLength);
}

/**
 * Attach caller-supplied attribution and retrieval time to a validated
 * annotation. Core never reads a clock; callers pass the timestamp explicitly.
 */
export function attachWebSearchSourceMetadata(
  annotation: WebSearchSourceAnnotation,
  metadata: { readonly attribution?: string; readonly retrievedAt?: string },
): WebSearchSourceAnnotation | null {
  const attribution = optionalBoundedText(
    metadata.attribution,
    WEB_SEARCH_LIMITS.maxAttributionChars,
  );
  const retrievedAt = optionalBoundedText(
    metadata.retrievedAt,
    WEB_SEARCH_LIMITS.maxRetrievedAtChars,
  );
  if (attribution === false || retrievedAt === false) {
    return null;
  }
  return Object.freeze({
    ...annotation,
    ...(attribution === undefined ? {} : { attribution }),
    ...(retrievedAt === undefined ? {} : { retrievedAt }),
  });
}
