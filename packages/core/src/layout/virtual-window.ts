/**
 * Pure visible-window computation for a fixed-row-height virtual list.
 *
 * Given the total row count, the viewport height, one row height, the scroll
 * offset and an optional overscan, it returns the half-open render range as
 * inclusive first/last row indices. It reads no clock, DOM or platform API, so
 * both shells and the corpus measurement share exactly one implementation.
 */

export interface VisibleWindowInput {
  /** Total number of rows in the list. */
  readonly total: number;
  /** Height of the scroll viewport, in the same unit as `rowHeight`. */
  readonly viewportHeight: number;
  /** Height of one row; must be finite and greater than zero. */
  readonly rowHeight: number;
  /** Scroll offset from the top of the list; clamped to the scrollable range. */
  readonly scrollTop: number;
  /** Extra rows rendered above and below the viewport. Defaults to `0`. */
  readonly overscan?: number;
}

export interface VisibleWindow {
  /** First rendered row (inclusive), after overscan and clamping. */
  readonly first: number;
  /** Last rendered row (inclusive), after overscan and clamping; `-1` when empty. */
  readonly last: number;
  /** First row intersecting the viewport (inclusive). */
  readonly visibleFirst: number;
  /** Last row intersecting the viewport (inclusive); `-1` when empty. */
  readonly visibleLast: number;
  /** The normalized overscan that was applied. */
  readonly overscan: number;
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer.`);
  }
}

function assertNonNegativeFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number.`);
  }
}

/**
 * Compute the rows to render for one virtualized viewport.
 *
 * The scroll offset is clamped to `[0, total * rowHeight - viewportHeight]`, so
 * an over-scroll never produces out-of-range rows. The visible range is the
 * set of rows intersecting the viewport; overscan expands it on both sides and
 * is clamped to the list bounds.
 */
export function computeVisibleWindow(input: VisibleWindowInput): VisibleWindow {
  const { total, viewportHeight, rowHeight, scrollTop } = input;
  const overscan = input.overscan ?? 0;

  assertNonNegativeInteger('total', total);
  assertNonNegativeFinite('viewportHeight', viewportHeight);
  if (!Number.isFinite(rowHeight) || rowHeight <= 0) {
    throw new RangeError('rowHeight must be a positive finite number.');
  }
  assertNonNegativeFinite('scrollTop', scrollTop);
  assertNonNegativeInteger('overscan', overscan);

  if (total === 0) {
    return { first: 0, last: -1, visibleFirst: 0, visibleLast: -1, overscan };
  }

  const maxScrollTop = Math.max(0, total * rowHeight - viewportHeight);
  const clampedScrollTop = Math.min(scrollTop, maxScrollTop);

  const visibleStart = Math.min(total, Math.max(0, Math.floor(clampedScrollTop / rowHeight)));
  const visibleEnd = Math.min(
    total,
    Math.max(visibleStart, Math.ceil((clampedScrollTop + viewportHeight) / rowHeight)),
  );

  const first = Math.max(0, visibleStart - overscan);
  const end = Math.min(total, visibleEnd + overscan);

  return {
    first,
    last: end - 1,
    visibleFirst: visibleStart,
    visibleLast: visibleEnd - 1,
    overscan,
  };
}
