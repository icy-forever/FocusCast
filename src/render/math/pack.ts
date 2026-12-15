/**
 * Packing of style data into the fixed-size uniform arrays the shaders declare. Pure, so the
 * layout the shaders rely on (padding, premultiplication, linear light) is unit tested.
 */
import type { DeepReadonly, GradientStop } from '../../domain/model';
import type { WallpaperDef } from '../wallpapers';
import { hexToLinearPremultiplied, hexToLinearRgb } from './color';
import type { ShadowLayer } from './shadow';

/** `MAX_STOPS` in the background shader; the schema allows 2 to 5 stops. */
export const MAX_GRADIENT_STOPS = 5;
/** `WALLPAPER_BLOBS` in the background shader. */
export const WALLPAPER_BLOB_COUNT = 4;
/** `MAX_SHADOWS` in the background shader. */
export const MAX_SHADOW_LAYERS = 2;

export interface PackedGradient {
  /** MAX_GRADIENT_STOPS × vec4: linear-light RGB premultiplied by alpha, then alpha. */
  colors: Float32Array;
  /** MAX_GRADIENT_STOPS floats, non-decreasing. */
  positions: Float32Array;
}

/**
 * Stops become linear premultiplied colors. Missing slots repeat the last stop, so the shader can
 * always walk all MAX_GRADIENT_STOPS entries. Positions are forced non-decreasing the way CSS fixes
 * up out-of-order stops (a stop never sits before the previous one).
 */
export function packGradientStops(stops: DeepReadonly<GradientStop[]>): PackedGradient {
  if (stops.length === 0) throw new RangeError('A gradient needs at least one stop');
  const colors = new Float32Array(MAX_GRADIENT_STOPS * 4);
  const positions = new Float32Array(MAX_GRADIENT_STOPS);
  let previous = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < MAX_GRADIENT_STOPS; i++) {
    const stop = stops[Math.min(i, stops.length - 1)];
    if (stop === undefined) continue;
    colors.set(hexToLinearPremultiplied(stop.color), i * 4);
    previous = Math.max(previous, stop.pos);
    positions[i] = previous;
  }
  return { colors, positions };
}

export interface PackedWallpaper {
  /** vec3, linear light. */
  base: Float32Array;
  /** WALLPAPER_BLOB_COUNT × vec4 (x, y, radius, strength). */
  blobs: Float32Array;
  /** WALLPAPER_BLOB_COUNT × vec3, linear light. */
  blobColors: Float32Array;
  grain: number;
}

export function packWallpaper(def: Readonly<WallpaperDef>): PackedWallpaper {
  const blobs = new Float32Array(WALLPAPER_BLOB_COUNT * 4);
  const blobColors = new Float32Array(WALLPAPER_BLOB_COUNT * 3);
  def.blobs.slice(0, WALLPAPER_BLOB_COUNT).forEach((b, i) => {
    blobs.set([b.x, b.y, b.radius, b.strength], i * 4);
    blobColors.set(hexToLinearRgb(b.color), i * 3);
  });
  return { base: new Float32Array(hexToLinearRgb(def.base)), blobs, blobColors, grain: def.grain };
}

export interface PackedShadows {
  /** MAX_SHADOW_LAYERS × vec4 (offsetX, offsetY, sigma, opacity). */
  layers: Float32Array;
  count: number;
}

export function packShadowLayers(layers: readonly ShadowLayer[]): PackedShadows {
  const out = new Float32Array(MAX_SHADOW_LAYERS * 4);
  const used = layers.slice(0, MAX_SHADOW_LAYERS);
  used.forEach((l, i) => out.set([l.offsetX, l.offsetY, l.sigma, l.opacity], i * 4));
  return { layers: out, count: used.length };
}
