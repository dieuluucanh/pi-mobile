/**
 * One turn lifecycle contract shared by both shells (family-chat task 1.3).
 *
 * A `TurnRunner` owns exactly one active turn at a time and is the single
 * place the Send/Retry/Stop rules come from:
 *
 * - **Target capture at Send.** The resolved `ChatTarget` is frozen into the
 *   turn when it begins; a later picker, catalog or workspace change cannot
 *   redirect an in-flight turn (the ports only ever receive the frozen turn).
 * - **Synchronous double-submit guard.** `begin` sets the active turn before
 *   its first `await`, so a second tap settles with `already-active` without
 *   a second user append and without a second transport request.
 * - **Draft ownership.** The draft text is held by the runner and returned
 *   verbatim on `user-persist-failed`; the transport is never called when the
 *   user message could not be persisted (or accepted in memory).
 * - **Late-event isolation.** Every event is accepted only while its own
 *   turn is current; after `discard()` (session switch, navigation, discard)
 *   the handler answers `false` so the shell renders nothing into whatever
 *   chat is open now, and a settlement carries the identity it belongs to.
 * - **One awaited finalization.** Stream completion, function return, abort
 *   and transport failure all settle through the same code path, which
 *   `await`s `persistFinal` before the turn stops blocking the next write.
 *   The `TurnAccumulator` (transport/turn.ts) remains the only source of the
 *   assistant bytes and the only retry authority; this module never forks a
 *   second accumulator and never re-requests to save a reply — a failed
 *   final save is reported as `final-save-failed` with the finished result
 *   intact for a local recovery save.
 *
 * The module is pure: no clock (the caller's `now` is passed through), no
 * I/O, no globals. The host shell owns the `AbortController` and supplies
 * its signal; the runner only reads `aborted`.
 */

import type { TransportError } from '../transport/errors.js';
import type { StreamEvent } from '../transport/events.js';
import { TurnAccumulator, type TurnResult } from '../transport/turn.js';
import type { SessionPayload, SessionTimestamp } from '../session/payload.js';
import type { ChatTarget } from './readiness.js';

function isoTimestamp(value: unknown): string | undefined {
  const date = value instanceof Date ? value : new Date(value as string);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Which chat and which turn inside it: late events are matched on both. */
export interface TurnIdentity {
  readonly sessionId: string;
  readonly turnId: string;
}

/** The decision inputs frozen when a turn begins. */
export interface FrozenTurn {
  readonly identity: TurnIdentity;
  /** The readiness target captured at Send; never re-resolved mid-turn. */
  readonly target: ChatTarget;
  /** The composer text held until the user message is durably accepted. */
  readonly draft: string;
  /** Caller-supplied instant for this turn's entries; never read here. */
  readonly now: SessionTimestamp;
}

/** How the shell exposes its abort control without the runner owning one. */
export interface TurnSignal {
  readonly aborted: boolean;
}

export interface TurnRunnerInput {
  readonly identity: TurnIdentity;
  readonly target: ChatTarget;
  readonly draft: string;
  readonly now: SessionTimestamp;
  readonly signal: TurnSignal;
  /**
   * A pre-built accumulator for a Retry of the previous turn. The shell may
   * only obtain one from `TurnAccumulator.retry()`, whose refusals
   * (`turn-not-finished`, `assistant-bytes-persisted`) stay authoritative.
   */
  readonly accumulator?: TurnAccumulator;
  /**
   * Accept the user message durably (or in memory for incognito) and return
   * the document to stream over. A rejection means the message was NOT
   * accepted: the runner then makes zero stream calls and reports
   * `user-persist-failed` with the held draft.
   */
  readonly appendUser: (turn: FrozenTurn) => Promise<SessionPayload>;
  /**
   * Stream the request through the platform transport. Every event goes
   * through `onEvent` first: the runner feeds the accumulator and answers
   * whether the event belongs to the still-current turn (`true`) or was
   * isolated (`false`). The port must resolve when the connection closes and
   * reject on a transport failure.
   */
  readonly stream: (
    turn: FrozenTurn,
    document: SessionPayload,
    onEvent: (event: StreamEvent) => boolean,
  ) => Promise<void>;
  /** Map a thrown stream failure to a typed, secret-free transport error. */
  readonly streamError?: (cause: unknown) => TransportError;
  /**
   * Durably persist the single assistant entry (the encoded `result.document`
   * append plus any dependent revision bump). A rejection is reported as
   * `final-save-failed`; the runner never re-requests the provider.
   */
  readonly persistFinal: (turn: FrozenTurn, result: TurnResult) => Promise<void>;
}

/** Deterministic outcome of one complete `begin` lifecycle. */
export type TurnSettlement =
  | {
      readonly kind: 'settled';
      readonly identity: TurnIdentity;
      readonly result: TurnResult;
      /** True when an assistant entry was persisted (or held in memory). */
      readonly persistedAssistant: boolean;
    }
  | {
      /** The user message was not accepted: zero stream calls, draft intact. */
      readonly kind: 'user-persist-failed';
      readonly identity: TurnIdentity;
      readonly draft: string;
      readonly error: unknown;
    }
  | {
      /** The reply is finished but unsaved: recover locally, never re-request. */
      readonly kind: 'final-save-failed';
      readonly identity: TurnIdentity;
      readonly result: TurnResult;
      readonly error: unknown;
    }
  | {
      /** Rejected synchronously: another turn (or its finalization) is active. */
      readonly kind: 'already-active';
      readonly identity: TurnIdentity;
    };

interface ActiveTurn {
  readonly frozen: FrozenTurn;
  accumulator: TurnAccumulator | null;
  result: TurnResult | null;
  discarded: boolean;
}

export class TurnRunner {
  private active: ActiveTurn | null = null;
  private last: ActiveTurn | null = null;

  /** The live turn identity (active through finalization), or `null`. */
  get identity(): TurnIdentity | null {
    return this.active === null ? null : this.active.frozen.identity;
  }

  /** True until the active turn's finalization has fully settled. */
  get busy(): boolean {
    return this.active !== null;
  }

  /** A new turn may begin only with no active (or finalizing) turn. */
  get canStart(): boolean {
    return this.active === null;
  }

  /** The finished turn's accumulator for `retry()`, or `null` when none. */
  get lastTurn(): TurnAccumulator | null {
    return this.last?.accumulator ?? null;
  }

  /**
   * Stop routing events to the active turn (the user switched chat, went
   * back or discarded it). The turn still finalizes exactly once and persists
   * to its OWN session through the captured ports; the shell must apply its
   * settlement only when the identity still matches what it shows.
   */
  discard(): void {
    if (this.active !== null) {
      this.active.discarded = true;
    }
  }

  /**
   * Begin one turn. The double-submit guard and the active-turn assignment
   * are synchronous — before the first `await` — so a second call in the
   * same tick cannot start a second user append or request.
   */
  begin(input: TurnRunnerInput): Promise<TurnSettlement> {
    const current = this.active;
    if (current !== null) {
      return Promise.resolve({ kind: 'already-active', identity: current.frozen.identity });
    }
    const turn: ActiveTurn = {
      frozen: Object.freeze({
        identity: Object.freeze({ ...input.identity }),
        target: input.target,
        draft: input.draft,
        now: input.now,
      }),
      accumulator: input.accumulator ?? null,
      result: null,
      discarded: false,
    };
    this.active = turn;
    return this.run(turn, input);
  }

  private async run(turn: ActiveTurn, input: TurnRunnerInput): Promise<TurnSettlement> {
    let document: SessionPayload;
    try {
      document = await input.appendUser(turn.frozen);
    } catch (error) {
      this.release(turn);
      return {
        kind: 'user-persist-failed',
        identity: turn.frozen.identity,
        draft: turn.frozen.draft,
        error,
      };
    }

    const retrievedAt = isoTimestamp(turn.frozen.now);
    const accumulator =
      turn.accumulator ??
      new TurnAccumulator({
        document,
        now: turn.frozen.now,
        model: { provider: turn.frozen.target.provider.id, model: turn.frozen.target.model.id },
        citationMetadata: {
          attribution: turn.frozen.target.provider.name,
          ...(retrievedAt === undefined ? {} : { retrievedAt }),
        },
      });
    turn.accumulator = accumulator;

    const onEvent = (event: StreamEvent): boolean => {
      if (this.active !== turn || turn.discarded) {
        return false;
      }
      const pushed = accumulator.push(event);
      if (pushed.result !== null && turn.result === null) {
        turn.result = pushed.result;
      }
      return true;
    };

    let streamFailed = false;
    let streamCause: unknown = null;
    try {
      await input.stream(turn.frozen, document, onEvent);
    } catch (cause: unknown) {
      streamFailed = true;
      streamCause = cause;
    }

    // ONE finalization path: stream completion, plain return, abort and
    // transport failure all arrive here and only here. The accumulator is
    // itself idempotent, so a terminal event already captured in `turn.result`
    // wins over the fallbacks below.
    const result =
      turn.result ??
      (input.signal.aborted
        ? accumulator.abort()
        : streamFailed
          ? accumulator.fail(
              input.streamError === undefined ? undefined : input.streamError(streamCause),
            )
          : accumulator.complete());
    turn.result = result;

    let persistedAssistant = false;
    if (result.persistence !== 'none') {
      try {
        await input.persistFinal(turn.frozen, result);
        persistedAssistant = true;
      } catch (error) {
        // The reply stays unsaved but finished; the shell keeps it visible
        // with a local recovery save. Never re-request to store a reply.
        this.release(turn);
        return { kind: 'final-save-failed', identity: turn.frozen.identity, result, error };
      }
    }
    this.release(turn);
    return { kind: 'settled', identity: turn.frozen.identity, result, persistedAssistant };
  }

  private release(turn: ActiveTurn): void {
    if (this.active === turn) {
      this.active = null;
    }
    this.last = turn;
  }
}
