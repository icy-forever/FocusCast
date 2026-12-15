/**
 * Color parsing and sRGB ↔ linear-light conversion. Model colors are `#RRGGBB` or `#RRGGBBAA`
 * strings in sRGB with straight (non-premultiplied) alpha (see `ColorSchema` in the domain model).
 * Shaders blend and interpolate in linear light with premultiplied alpha, so colors are converted
 * here once per frame and uploaded as uniforms.
 */

/** sRGB color with straight alpha, every channel in [0, 1]. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

const HEX_RE = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/;

/**
 * Parses `#RRGGBB` or `#RRGGBBAA` (case-insensitive) into sRGB channels in [0, 1].
 * @throws RangeError for anything else.
 */
export function parseHexColor(hex: string): Rgba {
  const match = HEX_RE.exec(hex);
  const rgb = match?.[1];
  if (match === null || rgb === undefined) {
    throw new RangeError(`Expected a color in the form #RRGGBB or #RRGGBBAA, got "${hex}"`);
  }
  const n = Number.parseInt(rgb, 16);
  const alpha = match[2];
  return {
    r: ((n >> 16) & 0xff) / 255,
    g: ((n >> 8) & 0xff) / 255,
    b: (n & 0xff) / 255,
    a: alpha === undefined ? 1 : Number.parseInt(alpha, 16) / 255,
  };
}

/** sRGB transfer function, encoded → linear (IEC 61966-2-1). */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB transfer function, linear → encoded. Input is clamped to [0, 1]. */
export function linearToSrgb(c: number): number {
  const x = Math.min(Math.max(c, 0), 1);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
}

/** Linear-light RGB of a hex color; alpha is ignored. */
export function hexToLinearRgb(hex: string): Vec3 {
  const c = parseHexColor(hex);
  return [srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b)];
}

/** Linear-light RGB premultiplied by alpha, plus alpha: what the shaders interpolate. */
export function hexToLinearPremultiplied(hex: string): Vec4 {
  const c = parseHexColor(hex);
  return [srgbToLinear(c.r) * c.a, srgbToLinear(c.g) * c.a, srgbToLinear(c.b) * c.a, c.a];
}
