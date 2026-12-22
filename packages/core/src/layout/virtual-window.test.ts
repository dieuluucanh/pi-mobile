import { describe, expect, it } from 'vitest';

import { computeVisibleWindow } from './virtual-window.js';

function renderedRows(window: ReturnType<typeof computeVisibleWindow>): number {
  return window.last - window.first + 1;
}

describe('computeVisibleWindow', () => {
  it('returns an empty window for zero rows', () => {
    expect(
      computeVisibleWindow({ total: 0, viewportHeight: 100, rowHeight: 10, scrollTop: 0 }),
    ).toEqual({
      first: 0,
      last: -1,
      visibleFirst: 0,
      visibleLast: -1,
      overscan: 0,
    });
    expect(
      computeVisibleWindow({
        total: 0,
        viewportHeight: 100,
        rowHeight: 10,
        scrollTop: 500,
        overscan: 4,
      }),
    ).toEqual({
      first: 0,
      last: -1,
      visibleFirst: 0,
      visibleLast: -1,
      overscan: 4,
    });
  });

  it('returns the single row for one row', () => {
    const window = computeVisibleWindow({
      total: 1,
      viewportHeight: 20,
      rowHeight: 20,
      scrollTop: 0,
      overscan: 3,
    });
    expect(window).toEqual({
      first: 0,
      last: 0,
      visibleFirst: 0,
      visibleLast: 0,
      overscan: 3,
    });
    expect(renderedRows(window)).toBe(1);
  });

  it('returns exactly the viewport when it holds a whole number of rows', () => {
    const window = computeVisibleWindow({
      total: 10,
      viewportHeight: 100,
      rowHeight: 10,
      scrollTop: 0,
    });
    expect(window).toEqual({
      first: 0,
      last: 9,
      visibleFirst: 0,
      visibleLast: 9,
      overscan: 0,
    });
    expect(renderedRows(window)).toBe(10);
  });

  it('tracks a scrolled viewport and includes a partially visible last row', () => {
    const window = computeVisibleWindow({
      total: 100,
      viewportHeight: 25,
      rowHeight: 10,
      scrollTop: 5,
    });
    // Rows 0, 1 and the top half of row 2 intersect [5, 30).
    expect(window.visibleFirst).toBe(0);
    expect(window.visibleLast).toBe(2);
    expect(window.first).toBe(0);
    expect(window.last).toBe(2);
  });

  it('expands the render range by overscan on both sides', () => {
    const window = computeVisibleWindow({
      total: 100,
      viewportHeight: 100,
      rowHeight: 10,
      scrollTop: 500,
      overscan: 3,
    });
    expect(window.visibleFirst).toBe(50);
    expect(window.visibleLast).toBe(59);
    expect(window.first).toBe(47);
    expect(window.last).toBe(62);
    expect(renderedRows(window)).toBe(16);
  });

  it('clamps overscan at the start of the list', () => {
    const window = computeVisibleWindow({
      total: 100,
      viewportHeight: 100,
      rowHeight: 10,
      scrollTop: 0,
      overscan: 3,
    });
    expect(window.first).toBe(0);
    expect(window.last).toBe(12);
    expect(renderedRows(window)).toBe(13);
  });

  it('clamps overscan at the end of the list', () => {
    const window = computeVisibleWindow({
      total: 100,
      viewportHeight: 100,
      rowHeight: 10,
      scrollTop: 900,
      overscan: 5,
    });
    expect(window.visibleFirst).toBe(90);
    expect(window.visibleLast).toBe(99);
    expect(window.first).toBe(85);
    expect(window.last).toBe(99);
    expect(renderedRows(window)).toBe(15);
  });

  it('clamps an over-scroll to the last rows', () => {
    const window = computeVisibleWindow({
      total: 100,
      viewportHeight: 100,
      rowHeight: 10,
      scrollTop: 1_000_000,
      overscan: 2,
    });
    expect(window.visibleFirst).toBe(90);
    expect(window.visibleLast).toBe(99);
    expect(window.first).toBe(88);
    expect(window.last).toBe(99);
  });

  it('is empty when the viewport has no height on a row boundary', () => {
    const window = computeVisibleWindow({
      total: 10,
      viewportHeight: 0,
      rowHeight: 10,
      scrollTop: 30,
    });
    expect(window.visibleFirst).toBe(3);
    expect(window.visibleLast).toBe(2);
    expect(window.first).toBe(3);
    expect(window.last).toBe(2);
  });

  it('handles fractional row heights without leaving the list', () => {
    const window = computeVisibleWindow({
      total: 7,
      viewportHeight: 17.5,
      rowHeight: 7.5,
      scrollTop: 3,
      overscan: 1,
    });
    expect(window.first).toBe(0);
    expect(window.last).toBe(3);
    expect(window.visibleFirst).toBe(0);
    expect(window.visibleLast).toBe(2);
  });

  it('rejects invalid inputs', () => {
    const valid = { total: 10, viewportHeight: 100, rowHeight: 10, scrollTop: 0 };
    expect(() => computeVisibleWindow({ ...valid, total: -1 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, total: 1.5 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, viewportHeight: -1 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, viewportHeight: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => computeVisibleWindow({ ...valid, rowHeight: 0 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, rowHeight: -10 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, rowHeight: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
    expect(() => computeVisibleWindow({ ...valid, scrollTop: -1 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, scrollTop: Number.NaN })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, overscan: -1 })).toThrow(RangeError);
    expect(() => computeVisibleWindow({ ...valid, overscan: 1.5 })).toThrow(RangeError);
  });
});
