/**
 * Matrices and mip selection. Every pass works in "target px": pixels of the render target with
 * the origin at the top-left and y down, the same convention as Canvas px in `domain/layout.ts`.
 *
 * Render targets differ in how rows are stored: the default framebuffer shows row 0 at the bottom,
 * offscreen textures are kept with row 0 at the top (like uploaded images) so they can be sampled
 * with the same top-left UV convention. `flipY` records which one a target is.
 */
import type { SceneTransform } from '../../domain/layout';

export interface TargetInfo {
  width: number;
  height: number;
  /** True for the default framebuffer (bottom-up rows); false for offscreen textures. */
  flipY: boolean;
}

/** Column-major 3×3 matrix, as `uniformMatrix3fv` expects. */
export type Mat3 = Float32Array;

export function mat3(a: number, b: number, c: number, d: number, tx: number, ty: number): Mat3 {
  // Maps (x, y) → (a·x + c·y + tx, b·x + d·y + ty).
  return new Float32Array([a, b, 0, c, d, 0, tx, ty, 1]);
}

export function mat3Multiply(m: Mat3, n: Mat3): Mat3 {
  const out = new Float32Array(9);
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += (m[k * 3 + row] ?? 0) * (n[col * 3 + k] ?? 0);
      out[col * 3 + row] = sum;
    }
  }
  return out;
}

export function applyMat3(m: Mat3, x: number, y: number): [number, number] {
  const at = (i: number) => m[i] ?? 0;
  return [at(0) * x + at(3) * y + at(6), at(1) * x + at(4) * y + at(7)];
}

/** Target px → clip space ([-1, 1]², y up). */
export function pxToClipMatrix(target: Readonly<TargetInfo>): Mat3 {
  const sx = 2 / target.width;
  const sy = 2 / target.height;
  return target.flipY ? mat3(sx, 0, 0, -sy, -1, 1) : mat3(sx, 0, 0, sy, -1, -1);
}

/** Scene px (unzoomed Canvas) → clip space through a scene transform q' = q·s + t. */
export function sceneToClipMatrix(st: Readonly<SceneTransform>, target: Readonly<TargetInfo>): Mat3 {
  return mat3Multiply(pxToClipMatrix(target), mat3(st.scale, 0, 0, st.scale, st.tx, st.ty));
}

/**
 * Mipmap level to sample when one texel covers `outPxPerTexel` output px: level ⌊log₂(1/scale)⌋
 * while minifying (so the remaining minification is at most 2:1 and the bicubic filter keeps text
 * sharp without shimmer), 0 when magnifying. Clamped to the texture's last level.
 */
export function mipLevelForScale(outPxPerTexel: number, maxLevel: number): number {
  if (!(outPxPerTexel > 0) || outPxPerTexel >= 1) return 0;
  // The epsilon keeps exact powers of two (0.5, 0.25) on their own level despite float error.
  const level = Math.floor(Math.log2(1 / outPxPerTexel) + 1e-9);
  return Math.min(Math.max(level, 0), Math.max(0, maxLevel));
}

/** Number of levels in a full mip chain for a w × h texture. */
export function mipLevelCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(width, height, 1))) + 1;
}
