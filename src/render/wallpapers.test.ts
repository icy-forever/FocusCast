import { describe, expect, it } from 'vitest';
import { parseHexColor } from './math/color';
import {
  BLOB_MIN_CENTER_DISTANCE,
  BLOB_RADIUS_RANGE,
  DEFAULT_WALLPAPER_ID,
  getWallpaper,
  WALLPAPER_DEFS,
  WALLPAPERS,
} from './wallpapers';

describe('built-in wallpapers', () => {
  it('offers at least 10 wallpapers with unique ids and names', () => {
    expect(WALLPAPER_DEFS.length).toBeGreaterThanOrEqual(10);
    expect(new Set(WALLPAPER_DEFS.map((w) => w.id)).size).toBe(WALLPAPER_DEFS.length);
    expect(new Set(WALLPAPER_DEFS.map((w) => w.name)).size).toBe(WALLPAPER_DEFS.length);
    expect(getWallpaper(DEFAULT_WALLPAPER_ID)).toBeDefined();
  });

  it('flags the light wallpapers', () => {
    const light = WALLPAPER_DEFS.filter((w) => w.light).map((w) => w.id);
    expect(light.sort()).toEqual(['lavender', 'peach', 'porcelain']);
  });

  it('has four valid blobs per wallpaper, large and away from the center', () => {
    for (const w of WALLPAPER_DEFS) {
      expect(w.blobs).toHaveLength(4);
      parseHexColor(w.base);
      for (const b of w.blobs) {
        parseHexColor(b.color);
        expect(b.radius).toBeGreaterThanOrEqual(BLOB_RADIUS_RANGE.min);
        expect(b.radius).toBeLessThanOrEqual(BLOB_RADIUS_RANGE.max);
        expect(Math.hypot(b.x - 0.5, b.y - 0.5)).toBeGreaterThanOrEqual(BLOB_MIN_CENTER_DISTANCE - 1e-3);
        expect(b.strength).toBeGreaterThan(0);
        expect(b.strength).toBeLessThanOrEqual(1);
      }
    }
  });

  it('uses the specified palettes', () => {
    const aurora = getWallpaper('aurora');
    expect(aurora?.base).toBe('#0B1026');
    expect(aurora?.blobs.map((b) => b.color)).toEqual(['#2B4CFF', '#7C5CFF', '#19E6C1', '#0B1026']);
    expect(getWallpaper('midnight')?.blobs.map((b) => b.color)).toEqual(['#0F172A', '#1E3A8A', '#38BDF8', '#0B1230']);
  });

  it('lays blobs out asymmetrically (no mirror-image placement around the center)', () => {
    for (const w of WALLPAPER_DEFS) {
      const cx = w.blobs.reduce((s, b) => s + b.x, 0) / w.blobs.length;
      const cy = w.blobs.reduce((s, b) => s + b.y, 0) / w.blobs.length;
      const radii = new Set(w.blobs.map((b) => b.radius));
      expect(radii.size).toBeGreaterThan(1);
      expect(Math.hypot(cx - 0.5, cy - 0.5) + Math.abs(Math.max(...radii) - Math.min(...radii))).toBeGreaterThan(0.01);
    }
  });

  it('exposes swatch metadata matching the definitions', () => {
    expect(WALLPAPERS.map((w) => w.id)).toEqual(WALLPAPER_DEFS.map((w) => w.id));
    for (const info of WALLPAPERS) {
      expect(info.swatchCss).toContain('radial-gradient(');
      expect(info.swatchCss.endsWith(getWallpaper(info.id)?.base ?? '?')).toBe(true);
    }
  });

  it('returns undefined for unknown ids', () => {
    expect(getWallpaper('nope')).toBeUndefined();
  });
});
