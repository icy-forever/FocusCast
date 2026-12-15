import { describe, expect, it } from 'vitest';
import { DEFAULT_STYLE } from '../../domain/model';
import { getWallpaper } from '../wallpapers';
import { hexToLinearPremultiplied, hexToLinearRgb } from './color';
import { MAX_GRADIENT_STOPS, packGradientStops, packShadowLayers, packWallpaper, WALLPAPER_BLOB_COUNT } from './pack';
import { shadowLayers } from './shadow';

describe('packGradientStops', () => {
  it('packs linear premultiplied colors and pads with the last stop', () => {
    const stops = [
      { color: '#1B1340', pos: 0 },
      { color: '#E77FB880', pos: 0.7 },
    ];
    const packed = packGradientStops(stops);
    expect(packed.colors.length).toBe(MAX_GRADIENT_STOPS * 4);
    expect(Array.from(packed.positions)).toEqual([0, 0.7, 0.7, 0.7, 0.7].map(Math.fround));
    const last = hexToLinearPremultiplied('#E77FB880').map(Math.fround);
    for (let i = 1; i < MAX_GRADIENT_STOPS; i++) expect(Array.from(packed.colors.slice(i * 4, i * 4 + 4))).toEqual(last);
    expect(Array.from(packed.colors.slice(0, 4))).toEqual(hexToLinearPremultiplied('#1B1340').map(Math.fround));
  });

  it('packs the default 3-stop gradient', () => {
    if (DEFAULT_STYLE.background.type !== 'gradient') throw new Error('default background changed');
    const packed = packGradientStops(DEFAULT_STYLE.background.stops);
    expect(Array.from(packed.positions)).toEqual([0, 0.5, 1, 1, 1]);
  });

  it('forces positions to be non-decreasing like CSS', () => {
    const packed = packGradientStops([
      { color: '#000000', pos: 0.6 },
      { color: '#FFFFFF', pos: 0.4 },
      { color: '#FF0000', pos: 0.9 },
    ]);
    expect(Array.from(packed.positions)).toEqual([0.6, 0.6, 0.9, 0.9, 0.9].map(Math.fround));
  });

  it('rejects an empty stop list', () => {
    expect(() => packGradientStops([])).toThrow(RangeError);
  });
});

describe('packWallpaper', () => {
  it('packs base, blob geometry and blob colors in linear light', () => {
    const def = getWallpaper('aurora');
    if (def === undefined) throw new Error('missing aurora');
    const packed = packWallpaper(def);
    expect(Array.from(packed.base)).toEqual(hexToLinearRgb('#0B1026').map(Math.fround));
    expect(packed.blobs.length).toBe(WALLPAPER_BLOB_COUNT * 4);
    expect(packed.blobColors.length).toBe(WALLPAPER_BLOB_COUNT * 3);
    def.blobs.forEach((b, i) => {
      expect(Array.from(packed.blobs.slice(i * 4, i * 4 + 4))).toEqual([b.x, b.y, b.radius, b.strength].map(Math.fround));
      expect(Array.from(packed.blobColors.slice(i * 3, i * 3 + 3))).toEqual(hexToLinearRgb(b.color).map(Math.fround));
    });
    expect(packed.grain).toBe(def.grain);
  });
});

describe('packShadowLayers', () => {
  it('packs (offsetX, offsetY, sigma, opacity) per layer', () => {
    const layers = shadowLayers({ blurPx: 40, offsetXPx: 10, offsetYPx: 20, opacity: 0.5 });
    const packed = packShadowLayers(layers);
    expect(packed.count).toBe(2);
    expect(Array.from(packed.layers)).toEqual([10, 20, 20, 0.5, 3, 6, 5, 0.175].map(Math.fround));
  });

  it('is empty without layers', () => {
    expect(packShadowLayers([]).count).toBe(0);
  });
});
