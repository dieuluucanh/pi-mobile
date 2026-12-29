/**
 * Normalized streaming events shared by every protocol adapter.
 *
 * The vocabulary is deliberately small and closed: adapters map protocol
 * frames into these events, and nothing protocol-specific (raw frames,
 * provider error objects, headers or ids that could carry a secret) survives
 * into the normalized stream.
 */

import type { WebSearchSourceAnnotation, WebSearchStreamStatus } from '../skills/types.js';
import type { TransportError } from './errors.js';

export const STREAM_EVENT_TYPES = [
  'start',
  'text-delta',
  'thinking-delta',
  'usage',
  'search-call',
  'search-status',
  'source-annotation',
  'stop',
  'error',
] as const;

export type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

/** Normalized stop reasons. Protocol-specific reasons map into this set. */
export const STREAM_STOP_REASONS = [
  'stop',
  'length',
  'tool-use',
  'content-filter',
  'aborted',
  'error',
  'unknown',
] as const;

export type StreamStopReason = (typeof STREAM_STOP_REASONS)[number];

/** The stream opened successfully. */
export interface StreamStartEvent {
  readonly type: 'start';
}

/** Incremental assistant text. */
export interface StreamTextDeltaEvent {
  readonly type: 'text-delta';
  readonly text: string;
}

/** Incremental assistant reasoning. */
export interface StreamThinkingDeltaEvent {
  readonly type: 'thinking-delta';
  readonly thinking: string;
}

/** Token usage reported by the provider. Absent fields stay absent. */
export interface StreamUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly totalTokens?: number;
}

export interface StreamUsageEvent {
  readonly type: 'usage';
  readonly usage: StreamUsage;
}

/** One distinct provider search/tool call was observed (opaque; no query or args). */
export interface StreamSearchCallEvent {
  readonly type: 'search-call';
}

/** Truthful provider-hosted search status; emitted only when search ran/was requested. */
export interface StreamSearchStatusEvent {
  readonly type: 'search-status';
  readonly status: WebSearchStreamStatus;
}

/** One validated citation bound to returned assistant text. */
export interface StreamSourceAnnotationEvent {
  readonly type: 'source-annotation';
  readonly annotation: WebSearchSourceAnnotation;
}

/** The stream ended. Exactly one terminal event is emitted per stream. */
export interface StreamStopEvent {
  readonly type: 'stop';
  readonly reason: StreamStopReason;
}

/** The stream failed. The error is secret-free by construction. */
export interface StreamErrorEvent {
  readonly type: 'error';
  readonly error: TransportError;
}

export type StreamEvent =
  | StreamStartEvent
  | StreamTextDeltaEvent
  | StreamThinkingDeltaEvent
  | StreamUsageEvent
  | StreamSearchCallEvent
  | StreamSearchStatusEvent
  | StreamSourceAnnotationEvent
  | StreamStopEvent
  | StreamErrorEvent;

/** A stream is complete once a `stop` or `error` event has been emitted. */
export function isTerminalStreamEvent(
  event: StreamEvent,
): event is StreamStopEvent | StreamErrorEvent {
  return event.type === 'stop' || event.type === 'error';
}
