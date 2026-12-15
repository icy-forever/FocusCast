import { describe, expect, it } from 'vitest';
import { fc } from '../../shared/testing/pbt';
import { hexToLinearPremultiplied, hexToLinearRgb, linearToSrgb, parseHexColor, srgbToLinear } from './color';

describe('parseHexColor', () => {
  it('parses #RRGGBB as opaque', () => {
    expect(parseHexColor('#FF8000')).toEqual({ r: 1, g: 128 / 255, b: 0, a: 1 });
  });

  it('parses #RRGGBBAA, case-insensitively', () => {
    expect(parseHexColor('#ffffff80')).toEqual({ r: 1, g: 1, b: 1, a: 128 / 255 });
    expect(parseHexColor('#7C5CFFE6')).toEqual(parseHexColor('#7c5cffe6'));
  });

  it.each(['', 'FFFFFF', '#FFF', '#FFFFF', '#FFFFFFF', '#GGGGGG', '#FFFFFF800'])('rejects %j', (hex) => {
    expect(() => parseHexColor(hex)).toThrow(RangeError);
  });
});

describe('sRGB transfer', () => {
  it('matches reference values', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 12);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214041, 6);
    expect(srgbToLinear(0.04045)).toBeCloseTo(0.04045 / 12.92, 12);
    expect(linearToSrgb(0.214041)).toBeCloseTo(0.5, 5);
  });

  it('round-trips every 8-bit level', () => {
    for (let i = 0; i < 256; i++) {
      expect(Math.round(linearToSrgb(srgbToLinear(i / 255)) * 255)).toBe(i);
    }
  });

  it('is monotonic and clamps out-of-range linear input', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        return srgbToLinear(lo) <= srgbToLinear(hi) && linearToSrgb(lo) <= linearToSrgb(hi);
      }),
    );
    expect(linearToSrgb(-1)).toBe(0);
    expect(linearToSrgb(2)).toBeCloseTo(1, 12);
  });
});

describe('hexToLinearPremultiplied', () => {
  it('converts to linear light and premultiplies by alpha', () => {
    const [r, g, b, a] = hexToLinearPremultiplied('#FF808040');
    const alpha = 0x40 / 255;
    expect(a).toBeCloseTo(alpha, 12);
    expect(r).toBeCloseTo(1 * alpha, 12);
    expect(g).toBeCloseTo(srgbToLinear(128 / 255) * alpha, 12);
    expect(b).toBeCloseTo(srgbToLinear(128 / 255) * alpha, 12);
  });

  it('equals the linear color for opaque input', () => {
    const lin = hexToLinearRgb('#1B1340');
    expect(hexToLinearPremultiplied('#1B1340')).toEqual([...lin, 1]);
    expect(hexToLinearPremultiplied('#1B1340FF')).toEqual([...lin, 1]);
  });

  it('is black for fully transparent colors', () => {
    expect(hexToLinearPremultiplied('#FFFFFF00')).toEqual([0, 0, 0, 0]);
  });
});
