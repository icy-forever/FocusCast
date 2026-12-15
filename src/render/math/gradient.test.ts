import { describe, expect, it } from 'vitest';
import { fc } from '../../shared/testing/pbt';
import { cssGradientLine, gradientParam } from './gradient';

const HD = { width: 1920, height: 1080 };
const PORTRAIT = { width: 1080, height: 1920 };
const SQUARE = { width: 1000, height: 1000 };

const corners = (s: { width: number; height: number }) => [
  { x: 0, y: 0 },
  { x: s.width, y: 0 },
  { x: 0, y: s.height },
  { x: s.width, y: s.height },
];

describe('cssGradientLine (CSS linear-gradient geometry)', () => {
  it('0deg runs bottom → top over the box height', () => {
    const line = cssGradientLine(0, HD);
    expect(line.length).toBeCloseTo(1080, 9);
    expect(line.start.x).toBeCloseTo(960, 9);
    expect(line.start.y).toBeCloseTo(1080, 9);
    expect(line.end.y).toBeCloseTo(0, 9);
  });

  it('90deg runs left → right over the box width', () => {
    const line = cssGradientLine(90, HD);
    expect(line.length).toBeCloseTo(1920, 9);
    expect(line.start.x).toBeCloseTo(0, 9);
    expect(line.start.y).toBeCloseTo(540, 9);
    expect(line.end.x).toBeCloseTo(1920, 9);
  });

  it('180deg runs top → bottom; 270deg right → left', () => {
    expect(gradientParam(cssGradientLine(180, HD), { x: 500, y: 0 })).toBeCloseTo(0, 9);
    expect(gradientParam(cssGradientLine(180, HD), { x: 500, y: 1080 })).toBeCloseTo(1, 9);
    expect(gradientParam(cssGradientLine(270, HD), { x: 1920, y: 7 })).toBeCloseTo(0, 9);
  });

  it('45deg in a square goes corner to corner (bottom-left → top-right)', () => {
    const line = cssGradientLine(45, SQUARE);
    expect(line.length).toBeCloseTo(1000 * Math.SQRT2, 9);
    expect(gradientParam(line, { x: 0, y: 1000 })).toBeCloseTo(0, 9);
    expect(gradientParam(line, { x: 1000, y: 0 })).toBeCloseTo(1, 9);
    expect(gradientParam(line, { x: 0, y: 0 })).toBeCloseTo(0.5, 9);
  });

  it.each([
    [140, HD],
    [140, PORTRAIT],
    [30, HD],
    [200, PORTRAIT],
    [315, SQUARE],
  ])('%sdeg on %o: length = |W sin θ| + |H cos θ|', (angle, size) => {
    const t = (angle * Math.PI) / 180;
    const expected = Math.abs(size.width * Math.sin(t)) + Math.abs(size.height * Math.cos(t));
    expect(cssGradientLine(angle, size).length).toBeCloseTo(expected, 9);
  });

  it('puts 0% and 100% exactly on the farthest corners for any angle and box', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 360, noNaN: true }),
        fc.integer({ min: 1, max: 4000 }),
        fc.integer({ min: 1, max: 4000 }),
        (angle, width, height) => {
          const size = { width, height };
          const line = cssGradientLine(angle, size);
          const ts = corners(size).map((c) => gradientParam(line, c));
          const eps = 1e-9;
          return Math.abs(Math.min(...ts)) < eps && Math.abs(Math.max(...ts) - 1) < eps;
        },
      ),
    );
  });

  it('places the box center at 50%', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 360, noNaN: true }), (angle) => {
        return Math.abs(gradientParam(cssGradientLine(angle, HD), { x: 960, y: 540 }) - 0.5) < 1e-9;
      }),
    );
  });
});
