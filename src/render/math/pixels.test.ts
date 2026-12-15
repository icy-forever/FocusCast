import { describe, expect, it } from 'vitest';
import { flipRowsInPlace } from './pixels';

describe('flipRowsInPlace', () => {
  it('reverses row order and keeps pixels within a row', () => {
    // 2×3 image, each pixel's red channel = row * 10 + column.
    const data = new Uint8Array(2 * 3 * 4);
    for (let row = 0; row < 3; row++) for (let col = 0; col < 2; col++) data[(row * 2 + col) * 4] = row * 10 + col;
    flipRowsInPlace(data, 2, 3);
    const reds = Array.from({ length: 6 }, (_, i) => data[i * 4]);
    expect(reds).toEqual([20, 21, 10, 11, 0, 1]);
  });

  it('is an involution', () => {
    const data = Uint8Array.from({ length: 4 * 4 * 4 }, (_, i) => i);
    const copy = data.slice();
    flipRowsInPlace(flipRowsInPlace(data, 4, 4), 4, 4);
    expect(data).toEqual(copy);
  });

  it('rejects a buffer that is too small', () => {
    expect(() => flipRowsInPlace(new Uint8Array(10), 2, 2)).toThrow(RangeError);
  });
});
