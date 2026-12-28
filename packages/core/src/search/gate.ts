/**
 * Stale-result invalidation primitives for local search.
 *
 * These mirror the row-6 late-event discipline: every search run takes a
 * gate token, and NOTHING from a run may paint once the token is no longer
 * current. Scope switches, newer queries, a vault lock and unmount all call
 * `invalidate()`, so a late completion from an older run can never paint
 * over the newer state. Pure and clock-free — the ordering is a counter.
 */
import type { SearchCancelSignal } from './engine.js';

export class SearchGate {
  private current = 0;

  /** Start a run: returns its token and makes it the only current one. */
  begin(): number {
    this.current += 1;
    return this.current;
  }

  /** Whether a run's token is still the newest one. */
  isCurrent(token: number): boolean {
    return this.current > 0 && token === this.current;
  }

  /** Drop the current run: any later completion from it is stale. */
  invalidate(): void {
    this.current += 1;
  }
}

/** A settable cooperative cancellation signal for one search run. */
export class SearchRunToken implements SearchCancelSignal {
  private isCancelled = false;

  cancel(): void {
    this.isCancelled = true;
  }

  get cancelled(): boolean {
    return this.isCancelled;
  }
}
