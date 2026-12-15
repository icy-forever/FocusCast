/**
 * Background blur parameters (Requirement 15.2): strength → Gaussian σ, render-scale choice and a
 * separable kernel that uses bilinear filtering to read two taps per texture fetch.
 */
import type { Size } from '../../domain/layout';

/** At 100% strength σ is this fraction of the Canvas short edge. */
export const BACKGROUND_BLUR_MAX_SIGMA = 0.03;

/** Below this σ (in Canvas px) the blur is invisible and is skipped. */
export const MIN_BLUR_SIGMA_PX = 0.5;

/** Most bilinear tap pairs per side the blur shader loops over (`MAX_BLUR_PAIRS` in GLSL). */
export const MAX_BLUR_PAIRS = 32;

/** Gaussian σ in Canvas px for a blur strength in [0, 1]. */
export function backgroundBlurSigmaPx(strength: number, canvas: Readonly<Size>): number {
  const s = Math.min(Math.max(strength, 0), 1);
  return s * BACKGROUND_BLUR_MAX_SIGMA * Math.min(canvas.width, canvas.height);
}

/** Kernel radius in texels: ±3σ holds 99.7% of the weight. */
function kernelRadius(sigma: number): number {
  return Math.max(1, Math.ceil(3 * sigma));
}

/**
 * Power-of-two factor the blur render target is shrunk by. Large blurs are computed at half or
 * quarter resolution: σ stays at least 3 texels after shrinking, so the bilinear upsample of the
 * result is smooth. Only σ far beyond any export resolution (> ~85 px) needs more than 4 to keep
 * the tap count within MAX_BLUR_PAIRS.
 */
export function blurDownscale(sigmaPx: number): number {
  let d = 1;
  while (d < 4 && sigmaPx / (2 * d) >= 3) d *= 2;
  while (d < 1024 && Math.ceil(kernelRadius(sigmaPx / d) / 2) > MAX_BLUR_PAIRS) d *= 2;
  return d;
}

/**
 * Discrete Gaussian half-kernel w[0..R] (w[0] is the center), normalized so that the full kernel
 * w[0] + 2·Σ w[i] sums to 1.
 */
export function gaussianHalfKernel(sigma: number): number[] {
  const radius = kernelRadius(sigma);
  const weights: number[] = [];
  for (let i = 0; i <= radius; i++) weights.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, w, i) => sum + (i === 0 ? w : 2 * w), 0);
  return weights.map((w) => w / total);
}

/** Separable kernel for bilinear fetches: a center tap plus symmetric pairs. */
export interface LinearTaps {
  center: number;
  /** Texel offsets of the pairs, read at ±offset. */
  offsets: number[];
  /** Weight of each pair side; center + 2·Σ weights = 1. */
  weights: number[];
}

/**
 * Merges neighbouring discrete taps (i, i+1) into one bilinear fetch at the weighted position
 * between them, halving the fetches ("linear sampling" Gaussian).
 */
export function linearSampledTaps(sigma: number): LinearTaps {
  const w = gaussianHalfKernel(sigma);
  const offsets: number[] = [];
  const weights: number[] = [];
  for (let i = 1; i < w.length; i += 2) {
    const w1 = w[i] ?? 0;
    const w2 = w[i + 1] ?? 0;
    const sum = w1 + w2;
    if (sum <= 0) continue;
    offsets.push((i * w1 + (i + 1) * w2) / sum);
    weights.push(sum);
  }
  return { center: w[0] ?? 1, offsets, weights };
}
