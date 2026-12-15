import { describe, expect, it } from 'vitest';
import {
  buildSourceList,
  formatMonitorName,
  parseCapturerId,
  resolvePhysicalLength,
  type DisplayDescriptor,
  type RawCapturerSource,
} from './sources';

function screenSource(id: string, displayId: string): RawCapturerSource {
  return {
    id,
    name: 'Entire Screen',
    displayId,
    thumbnailDataUrl: `data:image/jpeg;base64,${id}`,
    thumbnailSize: { width: 480, height: 270 },
  };
}

function windowSource(
  id: string,
  name: string,
  extra: Partial<RawCapturerSource> = {},
): RawCapturerSource {
  return {
    id,
    name,
    displayId: '',
    thumbnailDataUrl: `data:image/jpeg;base64,${id}`,
    thumbnailSize: { width: 480, height: 300 },
    ...extra,
  };
}

const primary: DisplayDescriptor = {
  id: 2528732444,
  boundsPhysical: { x: 0, y: 0, width: 2560, height: 1440 },
  scaleFactor: 1.5,
  isPrimary: true,
};

const secondary: DisplayDescriptor = {
  id: 2779098405,
  boundsPhysical: { x: -1920, y: 120, width: 1920, height: 1080 },
  scaleFactor: 1,
  isPrimary: false,
};

describe('parseCapturerId', () => {
  it('parses screen ids', () => {
    expect(parseCapturerId('screen:0:0')).toEqual({ kind: 'screen', screenId: '0' });
    expect(parseCapturerId('screen:2528732444:0')).toEqual({ kind: 'screen', screenId: '2528732444' });
  });

  it('parses window ids into a decimal HWND and the own-process flag', () => {
    expect(parseCapturerId('window:132456:0')).toEqual({
      kind: 'window',
      hwnd: '132456',
      ownProcess: false,
    });
    expect(parseCapturerId('window:00789:1')).toEqual({ kind: 'window', hwnd: '789', ownProcess: true });
    // 64-bit handles beyond Number.MAX_SAFE_INTEGER stay exact.
    expect(parseCapturerId('window:18446744073709551615:0')).toMatchObject({
      hwnd: '18446744073709551615',
    });
  });

  it('rejects other formats and the null handle', () => {
    for (const id of ['', 'window:abc:0', 'window:12', 'tab:1:0', 'window:0:0', 'screen:x:0', ' window:1:0']) {
      expect(parseCapturerId(id), id).toBeNull();
    }
  });
});

describe('resolvePhysicalLength', () => {
  // Chromium on Windows reports DIP sizes as the enclosing integer of physical / scale.
  const enclosing = (scale: number) => (physical: number) => Math.ceil(physical / scale - 1e-9);
  // ...and a hypothetical rounding implementation, to show the result does not depend on it.
  const rounding = (scale: number) => (physical: number) => Math.round(physical / scale);

  it('recovers even monitor sizes that whole DIP cannot express', () => {
    // 2560 px at 150% is 1706.67 DIP, reported as 1707; dipToScreenRect turns that into 2561.
    expect(resolvePhysicalLength(1707, 2561, enclosing(1.5))).toBe(2560);
    expect(resolvePhysicalLength(1707, 2561, rounding(1.5))).toBe(2560);
    // 3840 px at 175% is 2194.29 DIP → 2195 → 3841.25.
    expect(resolvePhysicalLength(2195, 3841, enclosing(1.75))).toBe(3840);
    expect(resolvePhysicalLength(1093, 1366, enclosing(1.25))).toBe(1366);
  });

  it('keeps exact conversions unchanged', () => {
    expect(resolvePhysicalLength(1280, 1920, enclosing(1.5))).toBe(1920);
    expect(resolvePhysicalLength(960, 1440, enclosing(1.5))).toBe(1440);
    expect(resolvePhysicalLength(1920, 1920, enclosing(1))).toBe(1920);
  });

  it('falls back to the approximation when nothing maps back', () => {
    expect(resolvePhysicalLength(500, 2561, () => 0)).toBe(2561);
  });
});

describe('formatMonitorName', () => {
  it('includes the physical size when known', () => {
    expect(formatMonitorName(1, { width: 2560, height: 1440 })).toBe('显示器 1 · 2560×1440');
    expect(formatMonitorName(3)).toBe('显示器 3');
  });
});

describe('buildSourceList', () => {
  it('matches screens to displays by display_id, numbering and ordering them like getAllDisplays', () => {
    const list = buildSourceList(
      [screenSource('screen:1:0', String(secondary.id)), screenSource('screen:0:0', String(primary.id))],
      [primary, secondary],
      new Set(),
    );
    expect(list).toEqual([
      {
        id: 'screen:0:0',
        kind: 'monitor',
        name: '显示器 1 · 2560×1440',
        thumbnailDataUrl: 'data:image/jpeg;base64,screen:0:0',
        displayId: primary.id,
        boundsPhysical: { x: 0, y: 0, width: 2560, height: 1440 },
        scaleFactor: 1.5,
        isPrimary: true,
      },
      {
        id: 'screen:1:0',
        kind: 'monitor',
        name: '显示器 2 · 1920×1080',
        thumbnailDataUrl: 'data:image/jpeg;base64,screen:1:0',
        displayId: secondary.id,
        boundsPhysical: { x: -1920, y: 120, width: 1920, height: 1080 },
        scaleFactor: 1,
        isPrimary: false,
      },
    ]);
  });

  it('falls back to display order when display_id is missing and the counts agree', () => {
    const list = buildSourceList(
      [screenSource('screen:0:0', ''), screenSource('screen:1:0', '')],
      [primary, secondary],
      new Set(),
    );
    expect(list.map((s) => [s.id, s.displayId])).toEqual([
      ['screen:0:0', primary.id],
      ['screen:1:0', secondary.id],
    ]);
  });

  it('lists unmatched screens without bounds when the counts disagree', () => {
    const list = buildSourceList(
      [screenSource('screen:0:0', String(primary.id)), screenSource('screen:7:0', ''), screenSource('screen:8:0', '')],
      [primary, secondary],
      new Set(),
    );
    expect(list.map((s) => s.name)).toEqual(['显示器 1 · 2560×1440', '显示器 2', '显示器 3']);
    expect(list[1]).not.toHaveProperty('boundsPhysical');
    expect(list[1]).not.toHaveProperty('displayId');
    expect(list[1]?.scaleFactor).toBe(1.5);
  });

  it('keeps windows after monitors in capturer order with HWND, icon and primary scale', () => {
    const list = buildSourceList(
      [
        windowSource('window:200:0', '  Editor — notes.md  ', { iconDataUrl: 'data:image/png;base64,icon' }),
        screenSource('screen:0:0', String(primary.id)),
        windowSource('window:100:0', 'Browser'),
      ],
      [primary],
      new Set(),
    );
    expect(list.map((s) => s.kind)).toEqual(['monitor', 'window', 'window']);
    expect(list[1]).toEqual({
      id: 'window:200:0',
      kind: 'window',
      name: 'Editor — notes.md',
      thumbnailDataUrl: 'data:image/jpeg;base64,window:200:0',
      iconDataUrl: 'data:image/png;base64,icon',
      hwnd: '200',
      scaleFactor: 1.5,
    });
    expect(list[2]).not.toHaveProperty('iconDataUrl');
    expect(list[2]).not.toHaveProperty('boundsPhysical');
  });

  it('drops own, untitled, zero-size and malformed windows', () => {
    const list = buildSourceList(
      [
        windowSource('window:1:1', 'FocusCast (own process)'),
        windowSource('window:2:0', 'FocusCast (own hwnd)'),
        windowSource('window:3:0', '   '),
        windowSource('window:4:0', 'Minimized', { thumbnailSize: { width: 0, height: 0 } }),
        windowSource('window:x:0', 'Malformed'),
        windowSource('window:5:0', 'Kept'),
      ],
      [primary],
      new Set(['2']),
    );
    expect(list.map((s) => s.name)).toEqual(['Kept']);
  });
});
