/**
 * Built-in wallpapers (Requirement 15.1). Procedural instead of image files: no licensing, no
 * download (offline app), identical at every resolution and aspect ratio.
 *
 * A wallpaper is a base color with four soft Gaussian color blobs mixed over it in linear light,
 * plus a faint luminance grain; the result is dithered like every background. Blob centers are in
 * normalized Canvas coordinates (so each aspect ratio looks composed) and their radii are
 * fractions of the Canvas long edge. The layout is seeded from the wallpaper id: deterministic,
 * asymmetric, and kept off the center where the screen picture sits.
 *
 * Pure data: the UI imports `WALLPAPERS` for swatches, the background pass `getWallpaper`.
 */
import { parseHexColor } from './math/color';

export interface WallpaperBlob {
  /** Center, normalized Canvas coordinates (may lie slightly outside [0, 1]). */
  x: number;
  y: number;
  /** Fraction of the Canvas long edge. The blob weight is exp(−2·(d / radius)²). */
  radius: number;
  /** `#RRGGBB`. */
  color: string;
  /** Peak mix weight in [0, 1]. */
  strength: number;
}

export interface WallpaperDef {
  id: string;
  /** Display name. */
  name: string;
  light: boolean;
  /** `#RRGGBB`. */
  base: string;
  blobs: readonly WallpaperBlob[];
  /** Peak-to-peak luminance grain, fraction of full scale. */
  grain: number;
}

/** What the UI needs to list wallpapers. */
export interface WallpaperInfo {
  id: string;
  name: string;
  light: boolean;
  /** CSS `background` value approximating the wallpaper, for swatches. */
  swatchCss: string;
}

/** Wallpaper grain, peak-to-peak (±0.75% of full scale). */
export const WALLPAPER_GRAIN = 0.015;

/** Blob radii, fraction of the Canvas long edge. */
export const BLOB_RADIUS_RANGE = Object.freeze({ min: 0.35, max: 0.7 });

/** Blob centers stay at least this far (normalized units) from the Canvas center. */
export const BLOB_MIN_CENTER_DISTANCE = 0.38;

interface WallpaperSpec {
  id: string;
  name: string;
  light: boolean;
  base: string;
  blobs: readonly [string, string, string, string];
}

const SPECS: readonly WallpaperSpec[] = [
  { id: 'aurora', name: '极光', light: false, base: '#0B1026', blobs: ['#2B4CFF', '#7C5CFF', '#19E6C1', '#0B1026'] },
  { id: 'dusk', name: '暮色', light: false, base: '#1B1340', blobs: ['#5B3FD6', '#E77FB8', '#FFB38A', '#2A1B5C'] },
  { id: 'ocean', name: '深海', light: false, base: '#031B34', blobs: ['#0E4C92', '#1FA2FF', '#A6FFCB', '#04233F'] },
  { id: 'ember', name: '余烬', light: false, base: '#1A0B0B', blobs: ['#7A1F1F', '#FF5E3A', '#FFC371', '#2B0F0F'] },
  { id: 'mint', name: '薄荷', light: false, base: '#0E2A25', blobs: ['#1F8A70', '#6EE7B7', '#E8FFF4', '#12352F'] },
  { id: 'graphite', name: '石墨', light: false, base: '#0D0D10', blobs: ['#1E1E24', '#34343D', '#5A5A66', '#141418'] },
  { id: 'peach', name: '蜜桃', light: true, base: '#FFE4EC', blobs: ['#FFB199', '#FF8C8C', '#B5FFFC', '#FFF1E6'] },
  { id: 'lavender', name: '薰衣草', light: true, base: '#F1EDFF', blobs: ['#C7B8FF', '#9F8CFF', '#FFFFFF', '#E4DCFF'] },
  { id: 'forest', name: '森林', light: false, base: '#07140E', blobs: ['#12372A', '#2D6A4F', '#95D5B2', '#0B1F16'] },
  { id: 'sunset', name: '日落', light: false, base: '#2A0845', blobs: ['#6441A5', '#FF6F61', '#FFD194', '#3B0D5C'] },
  { id: 'porcelain', name: '瓷白', light: true, base: '#F5F5F7', blobs: ['#E5E5EA', '#D1D1D6', '#FFFFFF', '#ECECF0'] },
  { id: 'midnight', name: '午夜', light: false, base: '#020617', blobs: ['#0F172A', '#1E3A8A', '#38BDF8', '#0B1230'] },
];

/** FNV-1a, 32-bit. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, good enough for layout jitter. Returns values in [0, 1). */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

/**
 * Four blobs around the center at roughly quarter turns from a seeded start angle, each jittered
 * in angle, distance and size so no two wallpapers (and no two sides of one) mirror each other.
 * The first blob is the dominant one (largest); the last usually carries the shadow tone.
 */
function layoutBlobs(id: string, colors: readonly string[]): WallpaperBlob[] {
  const rand = seededRandom(hashString(id));
  const start = rand() * Math.PI * 2;
  return colors.map((color, i) => {
    const angle = start + (i * Math.PI) / 2 + (rand() - 0.5) * 0.9;
    const distance = BLOB_MIN_CENTER_DISTANCE + rand() * 0.27;
    const { min, max } = BLOB_RADIUS_RANGE;
    const radius = i === 0 ? min + (0.75 + rand() * 0.25) * (max - min) : min + rand() * 0.55 * (max - min);
    const strength = i === 3 ? 0.8 : 0.72 + rand() * 0.23;
    return {
      x: round4(0.5 + Math.cos(angle) * distance),
      y: round4(0.5 + Math.sin(angle) * distance),
      radius: round4(radius),
      color,
      strength: round4(strength),
    };
  });
}

function hexWithAlpha(hex: string, alpha: number): string {
  const a = Math.round(Math.min(Math.max(alpha, 0), 1) * 255);
  return `${hex}${a.toString(16).padStart(2, '0').toUpperCase()}`;
}

/** Layered radial gradients over the base, assuming a 16:9 swatch (radius → % of width/height). */
function swatchCss(def: WallpaperDef): string {
  const layers = [...def.blobs].reverse().map((b) => {
    const rx = b.radius * 120;
    const ry = rx * (16 / 9);
    const at = `${(b.x * 100).toFixed(1)}% ${(b.y * 100).toFixed(1)}%`;
    return `radial-gradient(ellipse ${rx.toFixed(1)}% ${ry.toFixed(1)}% at ${at}, ${hexWithAlpha(b.color, b.strength)} 0%, ${hexWithAlpha(b.color, b.strength * 0.45)} 40%, ${hexWithAlpha(b.color, 0)} 100%)`;
  });
  return [...layers, def.base].join(', ');
}

function build(spec: WallpaperSpec): WallpaperDef {
  for (const c of [spec.base, ...spec.blobs]) parseHexColor(c);
  return Object.freeze({
    id: spec.id,
    name: spec.name,
    light: spec.light,
    base: spec.base,
    blobs: Object.freeze(layoutBlobs(spec.id, spec.blobs).map((b) => Object.freeze(b))),
    grain: WALLPAPER_GRAIN,
  });
}

export const WALLPAPER_DEFS: readonly WallpaperDef[] = Object.freeze(SPECS.map(build));

export const WALLPAPERS: readonly WallpaperInfo[] = Object.freeze(
  WALLPAPER_DEFS.map((def) => Object.freeze({ id: def.id, name: def.name, light: def.light, swatchCss: swatchCss(def) })),
);

export const DEFAULT_WALLPAPER_ID = 'aurora';

const BY_ID: ReadonlyMap<string, WallpaperDef> = new Map(WALLPAPER_DEFS.map((def) => [def.id, def]));

export function getWallpaper(id: string): WallpaperDef | undefined {
  return BY_ID.get(id);
}
