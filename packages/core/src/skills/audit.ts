/**
 * Minimal redacted append-only audit event shape for provider-hosted search
 * (ADR 0010 Decision 7, plan step 23).
 *
 * This row defines the pure event contract and validator only; durable storage
 * lands in a later row. Records carry at most opaque session/turn references,
 * provider id, tool id/version, caller-supplied timestamp, outcome, bounded
 * counts and a cost bucket. Raw queries, keys, page content and private
 * content have no field and are rejected by the strict validator.
 *
 * Incognito keeps the tool disabled, so the audit disposition there is
 * `none` (no durable or transient event is produced).
 */

import {
  WEB_SEARCH_AUDIT_EVENT_TYPE,
  WEB_SEARCH_AUDIT_EVENT_VERSION,
  WEB_SEARCH_AUDIT_OUTCOMES,
  WEB_SEARCH_COST_BUCKETS,
  WEB_SEARCH_SKILL_ID,
  WEB_SEARCH_SKILL_VERSION,
  type WebSearchAuditOutcome,
  type WebSearchCostBucket,
} from './types.js';
import { WEB_SEARCH_LIMITS } from './registry.js';

export interface WebSearchAuditCounts {
  /** Distinct search/tool calls made in the turn (0..5). */
  readonly toolCalls: number;
  /** Validated source annotations returned in the turn (0..maxSources). */
  readonly sources: number;
}

export interface WebSearchAuditEvent {
  readonly type: typeof WEB_SEARCH_AUDIT_EVENT_TYPE;
  readonly version: typeof WEB_SEARCH_AUDIT_EVENT_VERSION;
  /** Opaque session reference; never a title, query or content. */
  readonly sessionRef: string;
  /** Opaque turn reference; never a query string. */
  readonly turnRef: string;
  readonly providerId: string;
  readonly toolId: typeof WEB_SEARCH_SKILL_ID;
  readonly toolVersion: typeof WEB_SEARCH_SKILL_VERSION;
  /** Caller-supplied timestamp string; core never reads a clock. */
  readonly timestamp: string;
  readonly outcome: WebSearchAuditOutcome;
  readonly counts: WebSearchAuditCounts;
  readonly costBucket: WebSearchCostBucket;
}

export interface BuildWebSearchAuditEventInput {
  readonly sessionRef: string;
  readonly turnRef: string;
  readonly providerId: string;
  readonly timestamp: string;
  readonly outcome: WebSearchAuditOutcome;
  readonly counts: WebSearchAuditCounts;
  readonly costBucket: WebSearchCostBucket;
}

export type WebSearchAuditDisposition =
  | { readonly mode: 'append-only'; readonly eventType: typeof WEB_SEARCH_AUDIT_EVENT_TYPE }
  | { readonly mode: 'none'; readonly reason: 'incognito-tool-disabled' };

/** Incognito returns `none` because provider-hosted search is disabled there. */
export function resolveWebSearchAuditDisposition(input: {
  readonly incognito?: boolean;
}): WebSearchAuditDisposition {
  if (input.incognito === true) {
    return Object.freeze({ mode: 'none' as const, reason: 'incognito-tool-disabled' as const });
  }
  return Object.freeze({ mode: 'append-only' as const, eventType: WEB_SEARCH_AUDIT_EVENT_TYPE });
}

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SAFE_TIMESTAMP = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && expected.every((key, index) => actual[index] === key);
}

function validCounts(value: unknown): value is WebSearchAuditCounts {
  if (!isRecord(value) || !exactKeys(value, ['toolCalls', 'sources'])) {
    return false;
  }
  const toolCalls = value['toolCalls'];
  const sources = value['sources'];
  return (
    typeof toolCalls === 'number' &&
    Number.isSafeInteger(toolCalls) &&
    toolCalls >= 0 &&
    toolCalls <= WEB_SEARCH_LIMITS.maxToolCallsPerTurn &&
    typeof sources === 'number' &&
    Number.isSafeInteger(sources) &&
    sources >= 0 &&
    sources <= WEB_SEARCH_LIMITS.maxSources
  );
}

/**
 * Build one validated, frozen audit event. Invalid fields return `null`
 * rather than producing a record that could leak content or exceed bounds.
 */
export function buildWebSearchAuditEvent(
  input: BuildWebSearchAuditEventInput,
): WebSearchAuditEvent | null {
  if (
    !isRecord(input) ||
    typeof input.sessionRef !== 'string' ||
    !SAFE_REF.test(input.sessionRef) ||
    typeof input.turnRef !== 'string' ||
    !SAFE_REF.test(input.turnRef) ||
    typeof input.providerId !== 'string' ||
    !SAFE_ID.test(input.providerId) ||
    typeof input.timestamp !== 'string' ||
    !SAFE_TIMESTAMP.test(input.timestamp) ||
    !WEB_SEARCH_AUDIT_OUTCOMES.includes(input.outcome) ||
    !WEB_SEARCH_COST_BUCKETS.includes(input.costBucket) ||
    !validCounts(input.counts)
  ) {
    return null;
  }
  return Object.freeze({
    type: WEB_SEARCH_AUDIT_EVENT_TYPE,
    version: WEB_SEARCH_AUDIT_EVENT_VERSION,
    sessionRef: input.sessionRef,
    turnRef: input.turnRef,
    providerId: input.providerId,
    toolId: WEB_SEARCH_SKILL_ID,
    toolVersion: WEB_SEARCH_SKILL_VERSION,
    timestamp: input.timestamp,
    outcome: input.outcome,
    counts: Object.freeze({
      toolCalls: input.counts.toolCalls,
      sources: input.counts.sources,
    }),
    costBucket: input.costBucket,
  });
}

/** Bounded cost bucket derived only from the distinct tool-call count. */
export function webSearchCostBucketFor(toolCalls: number): WebSearchCostBucket | null {
  if (
    typeof toolCalls !== 'number' ||
    !Number.isSafeInteger(toolCalls) ||
    toolCalls < 0 ||
    toolCalls > WEB_SEARCH_LIMITS.maxToolCallsPerTurn
  ) {
    return null;
  }
  if (toolCalls === 0) return 'none';
  if (toolCalls === 1) return 'low';
  if (toolCalls <= 3) return 'medium';
  return 'high';
}

/**
 * Derive one truthful audit outcome from the normalized search observations
 * of a permitted search-enabled turn. No raw query/content participates.
 */
export function resolveWebSearchAuditOutcome(input: {
  readonly outcome: 'completed' | 'stopped' | 'error';
  readonly toolCalls: number;
  readonly sources: number;
  readonly unavailable?: boolean;
  readonly noSources?: boolean;
}): WebSearchAuditOutcome {
  if (input.unavailable === true) {
    return 'unavailable';
  }
  if (input.outcome === 'stopped') {
    return 'stopped';
  }
  if (input.outcome === 'error') {
    return 'unavailable';
  }
  if (input.sources > 0) {
    return 'completed';
  }
  return 'no-sources';
}

/** Strict shape guard: exact keys only, bounded counts, no extra content. */
export function isWebSearchAuditEvent(value: unknown): value is WebSearchAuditEvent {
  if (!isRecord(value)) {
    return false;
  }
  if (
    !exactKeys(value, [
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
    ])
  ) {
    return false;
  }
  if (
    value['type'] !== WEB_SEARCH_AUDIT_EVENT_TYPE ||
    value['version'] !== WEB_SEARCH_AUDIT_EVENT_VERSION ||
    typeof value['sessionRef'] !== 'string' ||
    !SAFE_REF.test(value['sessionRef']) ||
    typeof value['turnRef'] !== 'string' ||
    !SAFE_REF.test(value['turnRef']) ||
    typeof value['providerId'] !== 'string' ||
    !SAFE_ID.test(value['providerId']) ||
    value['toolId'] !== WEB_SEARCH_SKILL_ID ||
    value['toolVersion'] !== WEB_SEARCH_SKILL_VERSION ||
    typeof value['timestamp'] !== 'string' ||
    !SAFE_TIMESTAMP.test(value['timestamp']) ||
    typeof value['outcome'] !== 'string' ||
    !WEB_SEARCH_AUDIT_OUTCOMES.includes(value['outcome'] as WebSearchAuditOutcome) ||
    typeof value['costBucket'] !== 'string' ||
    !WEB_SEARCH_COST_BUCKETS.includes(value['costBucket'] as WebSearchCostBucket) ||
    !validCounts(value['counts'])
  ) {
    return false;
  }
  return true;
}
