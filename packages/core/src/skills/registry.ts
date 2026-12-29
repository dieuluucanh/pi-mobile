/**
 * Versioned reviewed skill/permission registry (ADR 0010 Decision 5, plan
 * step 23).
 *
 * This is executable policy kept deliberately separate from stored requests,
 * config documents, imported profiles, model output, pages and files. There
 * is exactly one approved skill today: provider-hosted web search over the
 * `openai-responses` protocol with explicit per-turn user consent. Generic
 * tool/preprocessing execution in `resolveConfig` stays `false`; only the
 * dedicated per-turn resolver in `web-search.ts` can authorize this single
 * skill for one turn.
 *
 * The list is a reviewed code artifact. Adding a skill or expanding a bound
 * requires a reviewed code change; no runtime data can extend it.
 */

import {
  SKILL_PERMISSION_SCOPES,
  SKILL_REGISTRY_VERSION,
  WEB_SEARCH_AUDIT_EVENT_TYPE,
  WEB_SEARCH_AUDIT_EVENT_VERSION,
  WEB_SEARCH_INPUT_SCHEMA_ID,
  WEB_SEARCH_OUTPUT_SCHEMA_ID,
  WEB_SEARCH_SKILL_ID,
  WEB_SEARCH_SKILL_VERSION,
  WEB_SEARCH_SOURCE_ANNOTATION_VERSION,
  WEB_SEARCH_SUPPORTED_PROTOCOLS,
  type SkillPermissionScope,
  type WebSearchSupportedProtocol,
} from './types.js';

/** Approved limits for the one provider-hosted web-search skill. */
export interface WebSearchLimits {
  /** Maximum distinct search/tool calls per turn (client guard + provider cap). */
  readonly maxToolCallsPerTurn: 5;
  /** Wall-clock bound for one search-enabled turn, in milliseconds. */
  readonly maxWallClockMs: 60_000;
  /** Existing response byte limit; search traffic stays inside it. */
  readonly maxResponseBytes: 8_388_608;
  /** Maximum validated source annotations returned per turn. */
  readonly maxSources: 64;
  /** Maximum query/text input length accepted for a search-enabled turn. */
  readonly maxQueryChars: 4_000;
  readonly maxSourceTitleChars: 300;
  readonly maxSourceUrlChars: 2_048;
  readonly maxAttributionChars: 200;
  readonly maxRetrievedAtChars: 64;
}

export const WEB_SEARCH_LIMITS: WebSearchLimits = Object.freeze({
  maxToolCallsPerTurn: 5,
  maxWallClockMs: 60_000,
  maxResponseBytes: 8_388_608,
  maxSources: 64,
  maxQueryChars: 4_000,
  maxSourceTitleChars: 300,
  maxSourceUrlChars: 2_048,
  maxAttributionChars: 200,
  maxRetrievedAtChars: 64,
});

/** Provider request fields the approved path emits. */
export interface WebSearchProviderTool {
  readonly type: 'web_search';
  readonly maxToolCallsField: 'max_tool_calls';
  readonly maxToolCalls: 5;
}

export const WEB_SEARCH_PROVIDER_TOOL: WebSearchProviderTool = Object.freeze({
  type: 'web_search',
  maxToolCallsField: 'max_tool_calls',
  maxToolCalls: 5,
});

/** Cancellation policy exposed by the registry. */
export interface SkillCancellationPolicy {
  readonly userStop: true;
  readonly maxWallClockMs: 60_000;
  readonly abortStopsTurn: true;
  readonly silentRetry: false;
}

/** Audit event contract exposed by the registry (shape only; no storage). */
export interface SkillAuditPolicy {
  readonly eventType: typeof WEB_SEARCH_AUDIT_EVENT_TYPE;
  readonly version: typeof WEB_SEARCH_AUDIT_EVENT_VERSION;
  readonly appendOnly: true;
  readonly incognito: 'disabled';
  readonly allowedFields: readonly [
    'type',
    'version',
    'sessionRef',
    'turnRef',
    'providerId',
    'toolId',
    'toolVersion',
    'timestamp',
    'outcome',
    'counts',
    'costBucket',
  ];
  readonly forbiddenContent: readonly ['raw-query', 'secret', 'page-content', 'private-content'];
}

export interface ApprovedSkillEntry {
  readonly id: typeof WEB_SEARCH_SKILL_ID;
  readonly version: typeof WEB_SEARCH_SKILL_VERSION;
  readonly displayName: 'Provider-hosted web search';
  readonly permissionScope: SkillPermissionScope;
  readonly supportedProtocols: readonly WebSearchSupportedProtocol[];
  readonly inputSchema: typeof WEB_SEARCH_INPUT_SCHEMA_ID;
  readonly outputSchema: typeof WEB_SEARCH_OUTPUT_SCHEMA_ID;
  readonly annotationVersion: typeof WEB_SEARCH_SOURCE_ANNOTATION_VERSION;
  readonly providerTool: WebSearchProviderTool;
  readonly limits: WebSearchLimits;
  readonly cancellation: SkillCancellationPolicy;
  readonly audit: SkillAuditPolicy;
}

export interface ApprovedSkillRegistry {
  readonly version: typeof SKILL_REGISTRY_VERSION;
  readonly executionDefault: 'deny';
  readonly skills: readonly ApprovedSkillEntry[];
}

export const APPROVED_SKILL_REGISTRY: ApprovedSkillRegistry = Object.freeze({
  version: SKILL_REGISTRY_VERSION,
  executionDefault: 'deny',
  skills: Object.freeze([
    Object.freeze({
      id: WEB_SEARCH_SKILL_ID,
      version: WEB_SEARCH_SKILL_VERSION,
      displayName: 'Provider-hosted web search',
      permissionScope: SKILL_PERMISSION_SCOPES[0],
      supportedProtocols: Object.freeze([...WEB_SEARCH_SUPPORTED_PROTOCOLS]),
      inputSchema: WEB_SEARCH_INPUT_SCHEMA_ID,
      outputSchema: WEB_SEARCH_OUTPUT_SCHEMA_ID,
      annotationVersion: WEB_SEARCH_SOURCE_ANNOTATION_VERSION,
      providerTool: WEB_SEARCH_PROVIDER_TOOL,
      limits: WEB_SEARCH_LIMITS,
      cancellation: Object.freeze({
        userStop: true,
        maxWallClockMs: WEB_SEARCH_LIMITS.maxWallClockMs,
        abortStopsTurn: true,
        silentRetry: false,
      }),
      audit: Object.freeze({
        eventType: WEB_SEARCH_AUDIT_EVENT_TYPE,
        version: WEB_SEARCH_AUDIT_EVENT_VERSION,
        appendOnly: true,
        incognito: 'disabled',
        allowedFields: Object.freeze([
          'type',
          'version',
          'sessionRef',
          'turnRef',
          'providerId',
          'toolId',
          'toolVersion',
          'timestamp',
          'outcome',
          'counts',
          'costBucket',
        ] as const),
        forbiddenContent: Object.freeze([
          'raw-query',
          'secret',
          'page-content',
          'private-content',
        ] as const),
      }),
    }),
  ]),
});

/** List the reviewed skills; callers receive the frozen registry entries. */
export function listApprovedSkills(): readonly ApprovedSkillEntry[] {
  return APPROVED_SKILL_REGISTRY.skills;
}

/** Look up one reviewed skill by id and optional version (exact match only). */
export function getApprovedSkill(
  id: string,
  version: number = WEB_SEARCH_SKILL_VERSION,
): ApprovedSkillEntry | undefined {
  return APPROVED_SKILL_REGISTRY.skills.find(
    (skill) => skill.id === id && skill.version === version,
  );
}
