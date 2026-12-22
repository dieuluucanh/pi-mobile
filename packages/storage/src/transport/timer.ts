/**
 * Injected one-shot timers for the transport pipeline (F2 Step 20).
 *
 * Neutral modules never call the host `setTimeout`/`clearTimeout`: the app
 * passes a `TimerPort` and tests pass a fake one. `OneShotTimer` owns exactly
 * one pending handle, so arming again replaces it and cancelling always clears
 * the handle the port returned.
 */

import type { TimerPort } from './types.js';

/**
 * A single re-armable timeout.
 *
 * `arm` replaces any pending timer. The callback runs at most once per arm and
 * only while armed; `cancel` is idempotent. A `TimerPort` must not invoke the
 * callback synchronously from `setTimeout` (real timers never do).
 */
export class OneShotTimer<Handle = unknown> {
  private readonly port: TimerPort<Handle>;
  private readonly onExpire: () => void;
  private pending: { readonly handle: Handle } | null = null;

  constructor(port: TimerPort<Handle>, onExpire: () => void) {
    this.port = port;
    this.onExpire = onExpire;
  }

  get active(): boolean {
    return this.pending !== null;
  }

  /** Schedule `delayMs` from now, replacing any pending timer. */
  arm(delayMs: number): void {
    if (!Number.isSafeInteger(delayMs) || delayMs < 0) {
      throw new RangeError('A timer delay must be a non-negative safe integer.');
    }
    this.cancel();
    const pending = {
      handle: this.port.setTimeout(() => {
        // Ignore a callback from a timer that was already replaced/cancelled.
        if (this.pending !== pending) {
          return;
        }
        this.pending = null;
        this.onExpire();
      }, delayMs),
    };
    this.pending = pending;
  }

  /** Clear the pending timer, if any. */
  cancel(): void {
    const pending = this.pending;
    if (pending === null) {
      return;
    }
    this.pending = null;
    this.port.clearTimeout(pending.handle);
  }
}
