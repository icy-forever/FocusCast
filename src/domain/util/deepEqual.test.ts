import { describe, expect, it } from 'vitest';
import { deepClone } from './clone';
import { deepEqual } from './deepEqual';

describe('deepEqual', () => {
  it('compares primitives', () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual(Number.NaN, Number.NaN)).toBe(true);
    expect(deepEqual(1, '1')).toBe(false);
    expect(deepEqual(null, undefined)).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
  });

  it('ignores key order but not array order', () => {
    expect(deepEqual({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual({ a: [1] }, { a: [1, 2] })).toBe(false);
  });

  it('treats undefined-valued keys as absent', () => {
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1, c: 2 })).toBe(false);
  });

  it('distinguishes arrays from objects', () => {
    expect(deepEqual([], {})).toBe(false);
    expect(deepEqual({ 0: 'x', length: 1 }, ['x'])).toBe(false);
  });

  it('holds for deep clones', () => {
    const value = { a: [{ b: 1 }, null, 'x'], c: { d: true } };
    const copy = deepClone(value);
    expect(copy).not.toBe(value);
    expect(copy.a[0]).not.toBe(value.a[0]);
    expect(deepEqual(copy, value)).toBe(true);
  });
});
