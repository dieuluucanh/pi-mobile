/**
 * Bounded, byte-fed Server-Sent Events parsing.
 *
 * One parser serves every protocol adapter: it turns raw response bytes into
 * `{ event?, id?, data }` records and never interprets the payload. It is
 * deterministic and does no I/O; the caller owns reading, timeouts and abort.
 *
 * Framing follows the SSE event-stream format:
 * - lines end with CRLF, LF or a lone CR (a CRLF split across chunks is one
 *   terminator, not an empty line);
 * - `:` starts a comment, `data` appends a line, `event` names the event,
 *   `id` sets the last event id and `retry`/unknown fields are ignored;
 * - one leading space after the colon is removed from the value;
 * - a blank line dispatches the event, and an event with no `data` line is not
 *   dispatched at all;
 * - the end of the stream never dispatches a pending event or a partial line.
 *
 * Input is decoded by the repo-local incremental, fatal `Utf8Decoder`, so a
 * multi-byte code point may be split across chunks and invalid bytes are a
 * typed `MalformedStream` failure rather than a replacement character.
 *
 * Three budgets bound the work:
 * - `maxEventBytes`: UTF-8 bytes of one event's joined `data` payload;
 * - `maxBufferedBytes`: bytes fed since the last dispatched event, an upper
 *   bound on the text retained in the line and event buffers (the decoder may
 *   additionally hold at most three pending UTF-8 bytes);
 * - `maxEvents`: dispatched events per stream.
 *
 * Exceeding a budget is `ResponseTooLarge`; malformed framing is
 * `MalformedStream`. Both are returned as data, together with the events that
 * were already complete before the failure, so a caller can deliver them and
 * then terminate the stream.
 */

import { utf8ByteLength } from '../pi/text.js';
import { createTransportError, type TransportError } from './errors.js';
import { Utf8Decoder } from './utf8.js';

/** Explicit bounds for one SSE stream. */
export interface SseBudget {
  /** Maximum UTF-8 bytes of one event's joined `data` payload. */
  readonly maxEventBytes: number;
  /** Maximum bytes buffered between two dispatched events. */
  readonly maxBufferedBytes: number;
  /** Maximum number of dispatched events. */
  readonly maxEvents: number;
}

/** One dispatched SSE event. */
export interface SseEvent {
  /** The `event:` name, when the stream set one for this event. */
  readonly event?: string;
  /** The last `id:` value, when one has been seen. */
  readonly id?: string;
  /** The `data:` lines joined with LF (the trailing LF removed). */
  readonly data: string;
}

/** Result of feeding one chunk. Events parsed before a failure are kept. */
export interface SsePushResult {
  readonly events: readonly SseEvent[];
  readonly error: TransportError | null;
}

/** Result of ending the stream. */
export interface SseFinishResult {
  readonly error: TransportError | null;
}

function resolveSseBudget(budget: SseBudget): SseBudget {
  for (const key of ['maxEventBytes', 'maxBufferedBytes', 'maxEvents'] as const) {
    const value = budget[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid SSE budget value for ${key}`);
    }
  }
  return Object.freeze({
    maxEventBytes: budget.maxEventBytes,
    maxBufferedBytes: budget.maxBufferedBytes,
    maxEvents: budget.maxEvents,
  });
}

/** Mutable event shape used while optional fields are added one at a time. */
interface SseEventDraft {
  event?: string;
  id?: string;
  data: string;
}

export class SseParser {
  private readonly budget: SseBudget;
  private readonly decoder = new Utf8Decoder();
  private lineParts: string[] = [];
  private dataLines: string[] = [];
  private dataBytes = 0;
  private eventName: string | undefined;
  private lastEventId: string | undefined;
  private bufferedBytes = 0;
  private eventCount = 0;
  private pendingCarriageReturn = false;
  private failure: TransportError | null = null;
  private finished = false;

  constructor(budget: SseBudget) {
    this.budget = resolveSseBudget(budget);
  }

  /**
   * Feed bytes. On failure the parser refuses further chunks and returns the
   * same error; events completed before the failure are returned with it.
   */
  push(chunk: Uint8Array): SsePushResult {
    if (this.failure !== null) {
      return { events: [], error: this.failure };
    }
    if (this.finished) {
      throw new Error('The SSE parser is already finished.');
    }

    const decoded = this.decoder.push(chunk);
    const events: SseEvent[] = [];
    const consumeError = this.consume(decoded.text, events);
    if (consumeError !== null) {
      return this.fail(consumeError, events);
    }
    if (!decoded.ok) {
      return this.fail(decoded.error, events);
    }
    return { events, error: null };
  }

  /**
   * End the stream. A truncated UTF-8 tail is `MalformedStream`; a complete
   * but undispatched event or line is silently dropped, never emitted.
   */
  finish(): SseFinishResult {
    if (this.failure !== null) {
      return { error: this.failure };
    }
    if (this.finished) {
      return { error: null };
    }
    this.finished = true;
    const decoded = this.decoder.finish();
    if (decoded.ok) {
      return { error: null };
    }
    this.failure = decoded.error;
    return { error: decoded.error };
  }

  /** Split decoded text into lines and feed the line/event state machine. */
  private consume(text: string, events: SseEvent[]): TransportError | null {
    for (const character of text) {
      this.bufferedBytes += utf8ByteLength(character);
      if (this.bufferedBytes > this.budget.maxBufferedBytes) {
        return createTransportError('ResponseTooLarge');
      }

      if (this.pendingCarriageReturn) {
        this.pendingCarriageReturn = false;
        if (character === '\n') {
          // The second half of a CRLF: the line already ended at the CR.
          continue;
        }
      }

      if (character === '\r') {
        const error = this.endLine(events);
        if (error !== null) {
          return error;
        }
        this.pendingCarriageReturn = true;
        continue;
      }
      if (character === '\n') {
        const error = this.endLine(events);
        if (error !== null) {
          return error;
        }
        continue;
      }
      this.lineParts.push(character);
    }
    return null;
  }

  private endLine(events: SseEvent[]): TransportError | null {
    const line = this.lineParts.join('');
    this.lineParts = [];
    return this.processLine(line, events);
  }

  private processLine(line: string, events: SseEvent[]): TransportError | null {
    if (line === '') {
      return this.dispatch(events);
    }
    if (line.startsWith(':')) {
      // Comment / keep-alive: carries no field.
      return null;
    }

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }

    switch (field) {
      case 'data': {
        const separator = this.dataLines.length === 0 ? 0 : 1;
        this.dataBytes += utf8ByteLength(value) + separator;
        this.dataLines.push(value);
        if (this.dataBytes > this.budget.maxEventBytes) {
          return createTransportError('ResponseTooLarge');
        }
        return null;
      }
      case 'event':
        this.eventName = value;
        return null;
      case 'id':
        // The format ignores an id containing NUL.
        if (!value.includes('\0')) {
          this.lastEventId = value;
        }
        return null;
      case 'retry':
      default:
        // `retry` is deliberately ignored; unknown fields are ignored too.
        return null;
    }
  }

  private dispatch(events: SseEvent[]): TransportError | null {
    const hasData = this.dataLines.length > 0;
    const data = this.dataLines.join('\n');
    const eventName = this.eventName;

    this.dataLines = [];
    this.dataBytes = 0;
    this.eventName = undefined;
    this.bufferedBytes = 0;

    if (!hasData) {
      // No data line: the event is not dispatched, but its fields are reset.
      return null;
    }
    if (this.eventCount >= this.budget.maxEvents) {
      return createTransportError('ResponseTooLarge');
    }
    this.eventCount += 1;

    const event: SseEventDraft = { data };
    if (eventName !== undefined) {
      event.event = eventName;
    }
    if (this.lastEventId !== undefined) {
      event.id = this.lastEventId;
    }
    events.push(event);
    return null;
  }

  private fail(error: TransportError, events: SseEvent[]): SsePushResult {
    this.failure = error;
    return { events, error };
  }
}
