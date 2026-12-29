/**
 * Pure shared types for the reviewed search-skill policy (ADR 0010, plan step
 * 23).
 *
 * This module imports nothing: it is the leaf vocabulary used by the versioned
 * skill registry, the per-turn consent/disclosure resolver, the transport
 * stream events and the redacted audit event shape. No stored config, profile,
 * model output or page text can be represented as an executable permission by
 * these types.
 */

/** Registry schema/version for reviewed skill definitions. */
export const SKILL_REGISTRY_VERSION = 1 as const;

/** The one reviewed skill approved for the family-chat search path. */
export const WEB_SEARCH_SKILL_ID = 'provider-web-search' as const;
export const WEB_SEARCH_SKILL_VERSION = 1 as const;

/** Permission scopes understood by the registry (per turn only). */
export const SKILL_PERMISSION_SCOPES = ['per-turn-explicit-consent'] as const;
export type SkillPermissionScope = (typeof SKILL_PERMISSION_SCOPES)[number];

/** Only this protocol is approved for the provider-hosted search skill. */
export const WEB_SEARCH_SUPPORTED_PROTOCOLS = ['openai-responses'] as const;
export type WebSearchSupportedProtocol = (typeof WEB_SEARCH_SUPPORTED_PROTOCOLS)[number];

/** Schema identifiers pinned by the registry for the one web-search skill. */
export const WEB_SEARCH_INPUT_SCHEMA_ID = 'pi-mobile.skill.web-search.input.v1' as const;
export const WEB_SEARCH_OUTPUT_SCHEMA_ID = 'pi-mobile.skill.web-search.output.v1' as const;

/** Source-annotation version emitted by the normalized stream seam. */
export const WEB_SEARCH_SOURCE_ANNOTATION_VERSION = 1 as const;

/** Minimal append-only redacted audit event contract (no storage in this row). */
export const WEB_SEARCH_AUDIT_EVENT_VERSION = 1 as const;
export const WEB_SEARCH_AUDIT_EVENT_TYPE = 'pi-mobile.search.audit' as const;

export const WEB_SEARCH_AUDIT_OUTCOMES = [
  'completed',
  'no-sources',
  'stopped',
  'unavailable',
  'denied',
] as const;
export type WebSearchAuditOutcome = (typeof WEB_SEARCH_AUDIT_OUTCOMES)[number];

export const WEB_SEARCH_COST_BUCKETS = ['none', 'low', 'medium', 'high'] as const;
export type WebSearchCostBucket = (typeof WEB_SEARCH_COST_BUCKETS)[number];

/** Truthful search states exposed at the normalized stream seam. */
export const WEB_SEARCH_STREAM_STATUSES = [
  'searching',
  'stopped',
  'no-sources',
  'unavailable',
] as const;
export type WebSearchStreamStatus = (typeof WEB_SEARCH_STREAM_STATUSES)[number];

/**
 * A validated citation bound to returned assistant text. `attribution` and
 * `retrievedAt` are caller-supplied metadata; the core decoder never reads a
 * clock and never fabricates either value.
 */
export interface WebSearchSourceAnnotation {
  readonly version: typeof WEB_SEARCH_SOURCE_ANNOTATION_VERSION;
  readonly title: string;
  readonly url: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly attribution?: string;
  readonly retrievedAt?: string;
}

export const WEB_SEARCH_SOURCE_REJECTIONS = [
  'not-an-annotation',
  'unsupported-type',
  'malformed',
  'bad-title',
  'unsafe-url',
  'invalid-span',
  'span-out-of-bounds',
  'bad-attribution',
  'bad-retrieved-at',
  'too-many-sources',
] as const;
export type WebSearchSourceRejection = (typeof WEB_SEARCH_SOURCE_REJECTIONS)[number];
