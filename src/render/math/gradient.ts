/**
 * CSS `linear-gradient(<angle>, …)` geometry (CSS Images Module Level 3, §3.1.1), so a gradient
 * background renders with exactly the stop placement a CSS swatch of the same box shows.
 *
 * Coordinates are px with the origin at the top-left and y pointing down. The angle follows CSS:
 * 0deg points up ("to top"), 90deg points right, angles grow clockwise. The gradient line passes
 * through the box center; its length is chosen so the 0% and 100% points lie on the perpendicular
 * lines through the two corners the line points away from and toward:
 *   length = |W · sin θ| + |H · cos θ|.
 */
import type { Point, Size } from '../../domain/layout';

export interface GradientLine {
  /** Where position 0% sits, px. */
  start: Point;
  /** Where position 100% sits, px. */
  end: Point;
  /** Unit vector from start to end. */
  dir: Point;
  /** Distance from start to end, px. Positive for any non-empty box. */
  length: number;
}

const DEG = Math.PI / 180;

export function cssGradientLine(angleDeg: number, size: Readonly<Size>): GradientLine {
  const theta = angleDeg * DEG;
  const dir = { x: Math.sin(theta), y: -Math.cos(theta) };
  const length = Math.abs(size.width * dir.x) + Math.abs(size.height * dir.y);
  const cx = size.width / 2;
  const cy = size.height / 2;
  const half = length / 2;
  return {
    start: { x: cx - dir.x * half, y: cy - dir.y * half },
    end: { x: cx + dir.x * half, y: cy + dir.y * half },
    dir,
    length,
  };
}

/** Gradient position (0 at start, 1 at end, unclamped) of point `p`; the shader does the same. */
export function gradientParam(line: Readonly<GradientLine>, p: Readonly<Point>): number {
  if (line.length === 0) return 0;
  return ((p.x - line.start.x) * line.dir.x + (p.y - line.start.y) * line.dir.y) / line.length;
}
