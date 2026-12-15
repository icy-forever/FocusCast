import { describe, expect, it } from 'vitest';
import { buildRegionPickerUrl, parseRegionPickerHash } from '../../shared/regionPickerRoute';
import { isAppEntryUrl } from '../security/networkPolicy';
import { parsePickRegionArgs, parseRegionPickedArgs, relativeDipToPhysical } from './regionPickerArgs';

describe('parsePickRegionArgs', () => {
  it('accepts an aspect with or without a display id', () => {
    expect(parsePickRegionArgs([{ aspect: '16:9' }])).toEqual([{ aspect: '16:9' }]);
    expect(parsePickRegionArgs([{ aspect: 'free', displayId: 2528732444 }])).toEqual([
      { aspect: 'free', displayId: 2528732444 },
    ]);
  });

  it('drops unknown keys', () => {
    expect(parsePickRegionArgs([{ aspect: '1:1', extra: 'x' }])).toEqual([{ aspect: '1:1' }]);
  });

  it('rejects malformed requests', () => {
    const bad: unknown[][] = [
      [],
      [{ aspect: '16:9' }, 'extra'],
      [null],
      [['16:9']],
      [{ aspect: '21:9' }],
      [{}],
      [{ aspect: '16:9', displayId: 1.5 }],
      [{ aspect: '16:9', displayId: '1' }],
    ];
    for (const args of bad) {
      expect(() => parsePickRegionArgs(args), JSON.stringify(args)).toThrow(TypeError);
    }
  });
});

describe('parseRegionPickedArgs', () => {
  it('accepts a finite rect with a positive size and copies only its fields', () => {
    expect(parseRegionPickedArgs([{ x: 10.5, y: 0, width: 640, height: 360, extra: true }])).toEqual([
      { x: 10.5, y: 0, width: 640, height: 360 },
    ]);
  });

  it('rejects non-finite, empty, huge or missing values', () => {
    const bad: unknown[] = [
      { x: 0, y: 0, width: 0, height: 10 },
      { x: 0, y: 0, width: 10, height: -1 },
      { x: Number.NaN, y: 0, width: 10, height: 10 },
      { x: 0, y: Number.POSITIVE_INFINITY, width: 10, height: 10 },
      { x: 0, y: 0, width: 1e9, height: 10 },
      { x: '0', y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: 10 },
      null,
    ];
    for (const rect of bad) {
      expect(() => parseRegionPickedArgs([rect]), JSON.stringify(rect)).toThrow(TypeError);
    }
    expect(() => parseRegionPickedArgs([])).toThrow(TypeError);
  });
});

describe('relativeDipToPhysical', () => {
  const display = { x: -2560, y: 0, width: 2560, height: 1440 };

  it('scales, rounds and offsets by the display origin', () => {
    expect(relativeDipToPhysical({ x: 100, y: 50.4, width: 640, height: 360 }, display, 1.5)).toEqual({
      x: -2560 + 150,
      y: 76,
      width: 960,
      height: 540,
    });
  });

  it('clamps inside the display and enforces the minimum size', () => {
    expect(relativeDipToPhysical({ x: 1700, y: 950, width: 100, height: 10 }, display, 1.5)).toEqual({
      x: -2560 + 2560 - 150,
      y: 1440 - 64,
      width: 150,
      height: 64,
    });
    expect(relativeDipToPhysical({ x: -5, y: -5, width: 5000, height: 5000 }, display, 1)).toEqual(display);
  });
});

describe('region picker route', () => {
  it('round-trips through the hash and keeps the URL an app entry URL', () => {
    for (const entry of ['file:///D:/app/out/renderer/index.html', 'http://localhost:5173']) {
      const url = buildRegionPickerUrl(entry, { displayId: 2528732444, aspect: '9:16' });
      expect(isAppEntryUrl(url, entry)).toBe(true);
      expect(parseRegionPickerHash(new URL(url).hash)).toEqual({ displayId: 2528732444, aspect: '9:16' });
    }
  });

  it('carries the exact physical display size when given', () => {
    const url = buildRegionPickerUrl('http://localhost:5173', {
      displayId: 1,
      aspect: 'free',
      physicalSize: { width: 2560, height: 1440 },
    });
    expect(parseRegionPickerHash(new URL(url).hash)).toEqual({
      displayId: 1,
      aspect: 'free',
      physicalSize: { width: 2560, height: 1440 },
    });
    expect(parseRegionPickerHash('#/region-picker?pw=2560&ph=0')).not.toHaveProperty('physicalSize');
  });

  it('ignores other routes and falls back on bad parameters', () => {
    expect(parseRegionPickerHash('')).toBeNull();
    expect(parseRegionPickerHash('#/editor')).toBeNull();
    expect(parseRegionPickerHash('#/region-picker-x')).toBeNull();
    expect(parseRegionPickerHash('#/region-picker')).toEqual({ displayId: 0, aspect: 'free' });
    expect(parseRegionPickerHash('#/region-picker?aspect=21:9&displayId=abc')).toEqual({
      displayId: 0,
      aspect: 'free',
    });
  });
});
