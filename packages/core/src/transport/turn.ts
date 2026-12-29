/**
 * Bounded assistant-turn accumulator (F2 Step 9).
 *
 * One accumulator owns exactly one assistant turn over an existing portable
 * session payload. It consumes the normalized `StreamEvent` vocabulary,
 * accumulates text and thinking deltas under explicit UTF-8 byte caps and
 * persists at most one assistant entry:
 *
 * - on a normal stop it appends the completed entry with the protocol stop
 *   reason (`stop`, `length`, `tool-use`, ...);
 * - on abort or error **after any delta** it appends the partial entry once
 *   with `stopReason: 'aborted' | 'error'`, never a fabricated complete reply;
 * - on abort or error **before any delta** it persists nothing.
 *
 * The user message is not this module's job: the shell appends it exactly once
 * before the request starts, so the document keeps `user` then a single
 * `assistant` entry even when the turn fails.
 *
 * Retry is eligible only when no assistant bytes were persisted. A retry is a
 * new accumulator (a new turn, a new ordinal when it appends), never a replay
 * of an already persisted id; `TurnResult.retryEligible`/`retryRefusal` and
 * `retry()` tell the UI when a retry is unavailable.
 *
 * The module is pure: it reads no clock, does no I/O and imports no host
 * module. `now` is caller-supplied and the Pi codec remains the only encoder.
 */

import { DEFAULT_PI_SESSION_BUDGET } from '../pi/budget.js';
import { utf8ByteLength } from '../pi/text.js';
import { citationDedupeKey } from '../skills/citations.js';
import {
  attachWebSearchSourceMetadata,
  validateWebSearchSourceAnnotation,
} from '../skills/web-search.js';
import type { WebSearchSourceAnnotation } from '../skills/types.js';
import { WEB_SEARCH_LIMITS } from '../skills/registry.js';
import {
  appendAssistantMessage,
  type AssistantMessageModel,
  type AssistantMessageUsage,
  type SessionPayload,
  type SessionTimestamp,
} from '../session/payload.js';
import { createTransportError, type TransportError } from './errors.js';
import type { StreamEvent, StreamStopReason, StreamUsage } from './events.js';

/** Explicit caps for the two accumulated buffers, in UTF-8 bytes. */
export interface TurnBudget {
  readonly maxTextBytes: number;
  readonly maxThinkingBytes: number;
}

/**
 * Default caps equal one Pi codec line each: a completed assistant message
 * must fit the default session line bound, and thinking is bounded the same
 * way so a reasoning stream cannot grow without limit either.
 */
export const DEFAULT_TURN_BUDGET: TurnBudget = Object.freeze({
  maxTextBytes: DEFAULT_PI_SESSION_BUDGET.maxLineBytes,
  maxThinkingBytes: DEFAULT_PI_SESSION_BUDGET.maxLineBytes,
});

export interface TurnAccumulatorInput {
  /** Session payload as the shell left it: the user message is already in. */
  readonly document: SessionPayload;
  /** Caller-supplied instant for the assistant entry; never read from a clock. */
  readonly now: SessionTimestamp;
  readonly model?: AssistantMessageModel;
  readonly responseModel?: string;
  readonly budget?: Partial<TurnBudget>;
  /**
   * Caller-supplied metadata attached to validated citations at settlement.
   * Core never reads a clock; if absent, fields stay absent rather than being
   * fabricated.
   */
  readonly citationMetadata?: {
    readonly attribution?: string;
    readonly retrievedAt?: string;
  };
}

export interface TurnRetryInput {
  /** Optional instant for the retry entry; defaults to the original turn's. */
  readonly now?: SessionTimestamp;
}

/** What the finished turn wrote: nothing, a complete reply or a partial one. */
export type TurnPersistence = 'none' | 'completed' | 'partial';

export type TurnRetryRefusal = 'turn-not-finished' | 'assistant-bytes-persisted';

export type TurnRetryResult =
  | { readonly ok: true; readonly turn: TurnAccumulator }
  | { readonly ok: false; readonly reason: TurnRetryRefusal };

/** Immutable outcome of a finished turn. */
export interface TurnResult {
  /** Document after persistence (unchanged when nothing was persisted). */
  readonly document: SessionPayload;
  readonly persistence: TurnPersistence;
  readonly stopReason: StreamStopReason;
  readonly error: TransportError | null;
  readonly textBytes: number;
  readonly thinkingBytes: number;
  /** True only when no assistant bytes were persisted. */
  readonly retryEligible: boolean;
  /** Why retry is unavailable, or `null` when it is eligible. */
  readonly retryRefusal: TurnRetryRefusal | null;
}

/** Result of feeding one normalized event. */
export interface TurnPushResult {
  /** False when the event was refused (after the terminal event or a cap). */
  readonly accepted: boolean;
  readonly error: TransportError | null;
  /** Set when this event finished the turn. */
  readonly result: TurnResult | null;
}

/** Mutable usage used while merging several `usage` events. */
interface MutableUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  cost?: Readonly<Record<string, number>>;
}

function resolveBudget(overrides?: Partial<TurnBudget>): TurnBudget {
  const merged: TurnBudget = { ...DEFAULT_TURN_BUDGET, ...overrides };
  for (const key of ['maxTextBytes', 'maxThinkingBytes'] as const) {
    const value = merged[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid turn budget value for ${key}`);
    }
  }
  return Object.freeze({
    maxTextBytes: merged.maxTextBytes,
    maxThinkingBytes: merged.maxThinkingBytes,
  });
}

/**
 * UTF-8 bytes added by appending `delta` to `previous`.
 *
 * A high surrogate at the end of `previous` and a low surrogate at the start
 * of `delta` were counted as two three-byte replacement forms but encode as
 * one four-byte code point, so the sum is corrected by two. This keeps the
 * running count exact without re-measuring the whole buffer per delta.
 */
function addedBytes(previous: string, delta: string): number {
  let bytes = utf8ByteLength(delta);
  if (previous.length === 0 || delta.length === 0) {
    return bytes;
  }
  const last = previous.charCodeAt(previous.length - 1);
  const first = delta.charCodeAt(0);
  if (last >= 0xd800 && last <= 0xdbff && first >= 0xdc00 && first <= 0xdfff) {
    bytes -= 2;
  }
  return bytes;
}

export class TurnAccumulator {
  private document: SessionPayload;
  private readonly now: SessionTimestamp;
  private readonly model: AssistantMessageModel | undefined;
  private readonly responseModel: string | undefined;
  private readonly budget: TurnBudget;
  private readonly citationMetadata:
    { readonly attribution?: string; readonly retrievedAt?: string } | undefined;

  private textBuffer = '';
  private thinkingBuffer = '';
  private textByteCount = 0;
  private thinkingByteCount = 0;
  private usageValue: AssistantMessageUsage | undefined;
  private errorValue: TransportError | null = null;
  private resultValue: TurnResult | null = null;
  private searchObserved = false;
  private citationKeys = new Set<string>();
  private citations: WebSearchSourceAnnotation[] = [];

  constructor(input: TurnAccumulatorInput) {
    this.document = input.document;
    this.now = input.now;
    this.model = input.model;
    this.responseModel = input.responseModel;
    this.budget = resolveBudget(input.budget);
    this.citationMetadata = input.citationMetadata;
  }

  /** Accumulated assistant text so far. */
  get text(): string {
    return this.textBuffer;
  }

  /** Accumulated assistant thinking so far. */
  get thinking(): string {
    return this.thinkingBuffer;
  }

  /** Merged usage so far, or `undefined` when no usage event arrived. */
  get usage(): AssistantMessageUsage | undefined {
    return this.usageValue;
  }

  /** The terminal result, or `null` while the turn is still open. */
  get result(): TurnResult | null {
    return this.resultValue;
  }

  get retryEligible(): boolean {
    return this.retryRefusalValue() === null;
  }

  get retryRefusal(): TurnRetryRefusal | null {
    return this.retryRefusalValue();
  }

  /**
   * Feed one normalized event.
   *
   * Text/thinking deltas are refused once their buffer would exceed its cap;
   * the refusal is a terminal `ResponseTooLarge` error that persists whatever
   * partial bytes were already accepted. Events after the terminal event are
   * refused without changing anything.
   */
  push(event: StreamEvent): TurnPushResult {
    if (this.resultValue !== null) {
      return { accepted: false, error: this.errorValue, result: this.resultValue };
    }

    switch (event.type) {
      case 'start':
        return this.accepted();
      case 'text-delta':
        return this.appendDelta('text', event.text);
      case 'thinking-delta':
        return this.appendDelta('thinking', event.thinking);
      case 'usage':
        this.mergeUsage(event.usage);
        return this.accepted();
      case 'search-call':
        this.searchObserved = true;
        return this.accepted();
      case 'search-status':
        return this.accepted();
      case 'source-annotation':
        this.acceptSourceAnnotation(event.annotation);
        return this.accepted();
      case 'stop':
        return this.finished(this.finalize(event.reason));
      case 'error':
        return this.finished(this.finalize('error', event.error));
      default: {
        const unreachable: never = event;
        throw new Error(`Unknown stream event: ${String(unreachable)}`);
      }
    }
  }

  /** Finish a turn that ended without a stop event, as a normal `stop`. */
  complete(): TurnResult {
    return this.resultValue ?? this.finalize('stop');
  }

  /** Persist a partial entry once when the caller aborted the turn. */
  abort(): TurnResult {
    return this.resultValue ?? this.finalize('aborted');
  }

  /** Persist a partial entry once when the turn failed. */
  fail(error?: TransportError): TurnResult {
    return this.resultValue ?? this.finalize('error', error ?? null);
  }

  /**
   * Start a new turn over the same document when no assistant bytes were
   * persisted. Nothing is copied from the finished turn except the document,
   * the caller instant and the model/budget configuration.
   */
  retry(input: TurnRetryInput = {}): TurnRetryResult {
    const reason = this.retryRefusalValue();
    if (reason !== null) {
      return { ok: false, reason };
    }
    const nextInput: TurnAccumulatorInput = {
      document: this.document,
      now: input.now ?? this.now,
      budget: this.budget,
      ...(this.model === undefined ? {} : { model: this.model }),
      ...(this.responseModel === undefined ? {} : { responseModel: this.responseModel }),
      ...(this.citationMetadata === undefined ? {} : { citationMetadata: this.citationMetadata }),
    };
    return { ok: true, turn: new TurnAccumulator(nextInput) };
  }

  private citationMetadataFor(annotation: WebSearchSourceAnnotation): {
    readonly attribution?: string;
    readonly retrievedAt?: string;
  } {
    const attribution = annotation.attribution ?? this.citationMetadata?.attribution;
    const retrievedAt = annotation.retrievedAt ?? this.citationMetadata?.retrievedAt;
    return {
      ...(attribution === undefined ? {} : { attribution }),
      ...(retrievedAt === undefined ? {} : { retrievedAt }),
    };
  }

  private acceptSourceAnnotation(annotation: WebSearchSourceAnnotation): void {
    // A citation bound to no actual provider search call is fabricated and
    // never persisted, even if a hostile event stream injects one.
    if (!this.searchObserved || this.citations.length >= WEB_SEARCH_LIMITS.maxSources) {
      return;
    }
    const parsed = validateWebSearchSourceAnnotation(annotation, this.textBuffer.length);
    if (!parsed.ok) {
      return;
    }
    const withMetadata = attachWebSearchSourceMetadata(
      parsed.value,
      this.citationMetadataFor(parsed.value),
    );
    if (withMetadata === null) {
      return;
    }
    const key = citationDedupeKey(withMetadata);
    if (this.citationKeys.has(key)) {
      return;
    }
    this.citationKeys.add(key);
    this.citations.push(withMetadata);
  }

  private retryRefusalValue(): TurnRetryRefusal | null {
    if (this.resultValue === null) {
      return 'turn-not-finished';
    }
    return this.resultValue.persistence === 'none' ? null : 'assistant-bytes-persisted';
  }

  private accepted(): TurnPushResult {
    return { accepted: true, error: null, result: null };
  }

  private finished(result: TurnResult): TurnPushResult {
    return { accepted: true, error: result.error, result };
  }

  private appendDelta(kind: 'text' | 'thinking', delta: string): TurnPushResult {
    if (delta.length === 0) {
      return this.accepted();
    }

    const previous = kind === 'text' ? this.textBuffer : this.thinkingBuffer;
    const used = kind === 'text' ? this.textByteCount : this.thinkingByteCount;
    const limit = kind === 'text' ? this.budget.maxTextBytes : this.budget.maxThinkingBytes;
    const added = addedBytes(previous, delta);

    if (used + added > limit) {
      const result = this.finalize('error', createTransportError('ResponseTooLarge'));
      return { accepted: false, error: result.error, result };
    }

    if (kind === 'text') {
      this.textBuffer = previous + delta;
      this.textByteCount = used + added;
    } else {
      this.thinkingBuffer = previous + delta;
      this.thinkingByteCount = used + added;
    }
    return this.accepted();
  }

  private mergeUsage(usage: StreamUsage): void {
    const merged: MutableUsage = { ...this.usageValue };
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const) {
      const value = usage[key];
      if (value !== undefined) {
        merged[key] = value;
      }
    }
    this.usageValue = merged;
  }

  /**
   * Persist at most once and remember the outcome. A partial entry is written
   * only when at least one assistant byte was accepted; a completed turn is
   * always written, including an empty reply.
   */
  private finalize(reason: StreamStopReason, error: TransportError | null = null): TurnResult {
    if (this.resultValue !== null) {
      return this.resultValue;
    }
    if (error !== null) {
      this.errorValue = error;
    }

    const hasAssistantBytes = this.textByteCount > 0 || this.thinkingByteCount > 0;
    const isFailure = reason === 'aborted' || reason === 'error';
    const persistence: TurnPersistence = isFailure
      ? hasAssistantBytes
        ? 'partial'
        : 'none'
      : 'completed';

    if (persistence !== 'none') {
      const persistedCitations: WebSearchSourceAnnotation[] = [];
      if (this.searchObserved && reason !== 'error') {
        for (const citation of this.citations) {
          const revalidated = validateWebSearchSourceAnnotation(citation, this.textBuffer.length);
          if (!revalidated.ok) {
            continue;
          }
          const withMetadata = attachWebSearchSourceMetadata(
            revalidated.value,
            this.citationMetadataFor(revalidated.value),
          );
          if (withMetadata !== null) {
            persistedCitations.push(withMetadata);
          }
        }
      }
      this.document = appendAssistantMessage(this.document, {
        text: this.textBuffer,
        thinking: this.thinkingBuffer,
        ...(this.usageValue === undefined ? {} : { usage: this.usageValue }),
        stopReason: reason,
        ...(this.model === undefined ? {} : { model: this.model }),
        ...(this.responseModel === undefined ? {} : { responseModel: this.responseModel }),
        ...(persistedCitations.length === 0 ? {} : { citations: persistedCitations }),
        now: this.now,
      });
    }

    const retryRefusal: TurnRetryRefusal | null =
      persistence === 'none' ? null : 'assistant-bytes-persisted';
    this.resultValue = Object.freeze({
      document: this.document,
      persistence,
      stopReason: reason,
      error: this.errorValue,
      textBytes: this.textByteCount,
      thinkingBytes: this.thinkingByteCount,
      retryEligible: retryRefusal === null,
      retryRefusal,
    });
    return this.resultValue;
  }
}
