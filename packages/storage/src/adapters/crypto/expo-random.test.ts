import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getRandomBytes: vi.fn() }));

vi.mock('expo-crypto', () => ({ getRandomBytes: mocks.getRandomBytes }));

import { createExpoRandomSource, EXPO_RANDOM_MAX_BYTES } from './expo-random.js';

describe('expo-crypto random port', () => {
  beforeEach(() => {
    mocks.getRandomBytes.mockReset();
    mocks.getRandomBytes.mockImplementation((length: number) =>
      Uint8Array.from({ length }, (_, index) => index),
    );
  });

  it('delegates to expo-crypto and returns its bytes', () => {
    const source = createExpoRandomSource();
    expect(source.randomBytes(4)).toEqual(new Uint8Array([0, 1, 2, 3]));
    expect(mocks.getRandomBytes).toHaveBeenCalledWith(4);
  });

  it('accepts the boundary lengths', () => {
    const source = createExpoRandomSource();
    source.randomBytes(0);
    source.randomBytes(EXPO_RANDOM_MAX_BYTES);
    expect(mocks.getRandomBytes).toHaveBeenCalledTimes(2);
  });

  it('refuses an out-of-range or non-integer length before calling expo', () => {
    const source = createExpoRandomSource();
    expect(() => source.randomBytes(-1)).toThrow(RangeError);
    expect(() => source.randomBytes(EXPO_RANDOM_MAX_BYTES + 1)).toThrow(RangeError);
    expect(() => source.randomBytes(1.5)).toThrow(RangeError);
    expect(mocks.getRandomBytes).not.toHaveBeenCalled();
  });
});
