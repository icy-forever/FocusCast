import { describe, expect, it } from 'vitest';
import {
  classifyCursorHandle,
  formatHwnd,
  getCursorInfo,
  getCursorPosPhysical,
  getCursorShape,
  getForegroundWindow,
  getWindowCaptureRect,
  getWindowDpi,
  getWindowFrameRect,
  isIconic,
  isWindow,
  monitorForWindow,
  monitorRectForWindow,
  parseHwnd,
  queryPerformanceCounter,
  queryPerformanceFrequency,
  rectFromWin32,
  SYSTEM_CURSOR_SHAPES,
  win32Status,
} from './win32';

describe('parseHwnd / formatHwnd', () => {
  it('parses decimal handles', () => {
    expect(parseHwnd('393726')).toBe(393726n);
    expect(parseHwnd('00042')).toBe(42n);
    expect(parseHwnd('18446744073709551615')).toBe((1n << 64n) - 1n);
    expect(formatHwnd(393726n)).toBe('393726');
  });

  it.each(['', '0', '000', '-5', '12a', '0x1F', ' 12', '1.5', '18446744073709551616', '123456789012345678901'])(
    'rejects %j',
    (value) => {
      expect(parseHwnd(value)).toBeNull();
    },
  );

  it('round-trips', () => {
    for (const value of [1n, 65539n, 0x7fffffffn, 0xffffffffffn]) {
      expect(parseHwnd(formatHwnd(value))).toBe(value);
    }
  });
});

describe('cursor shape classification', () => {
  it('covers the five required categories', () => {
    const byName = new Map(SYSTEM_CURSOR_SHAPES.map((c) => [c.name, c.shape]));
    expect(byName.get('IDC_ARROW')).toBe('arrow');
    expect(byName.get('IDC_IBEAM')).toBe('ibeam');
    expect(byName.get('IDC_HAND')).toBe('hand');
    for (const name of ['IDC_SIZEWE', 'IDC_SIZENS', 'IDC_SIZENWSE', 'IDC_SIZENESW', 'IDC_SIZEALL']) {
      expect(byName.get(name)).toBe('resize');
    }
    expect(byName.get('IDC_WAIT')).toBe('wait');
    expect(byName.get('IDC_APPSTARTING')).toBe('wait');
    expect(new Set(SYSTEM_CURSOR_SHAPES.map((c) => c.id)).size).toBe(SYSTEM_CURSOR_SHAPES.length);
  });

  it('maps known handles and falls back to arrow', () => {
    const table = new Map([
      [65539n, 'arrow' as const],
      [65541n, 'ibeam' as const],
      [65567n, 'hand' as const],
    ]);
    expect(classifyCursorHandle(65541n, table)).toBe('ibeam');
    expect(classifyCursorHandle(65567n, table)).toBe('hand');
    expect(classifyCursorHandle(999n, table)).toBe('arrow');
    expect(classifyCursorHandle(0n, table)).toBe('arrow');
    expect(classifyCursorHandle(null, table)).toBe('arrow');
  });
});

describe('rectFromWin32', () => {
  it('converts edges to origin and size', () => {
    expect(rectFromWin32({ left: -1920, top: 100, right: 0, bottom: 1180 })).toEqual({
      x: -1920,
      y: 100,
      width: 1920,
      height: 1080,
    });
  });
});

describe.runIf(process.platform !== 'win32')('non-Windows platforms', () => {
  it('reports unavailable and returns null', () => {
    expect(win32Status().available).toBe(false);
    expect(getCursorShape()).toBeNull();
    expect(getWindowCaptureRect('1')).toBeNull();
    expect(queryPerformanceCounter()).toBeNull();
  });
});

describe.runIf(process.platform === 'win32')('Win32 integration (current desktop)', () => {
  it('loads', () => {
    expect(win32Status()).toEqual({ available: true });
  });

  it('reads the cursor', () => {
    const info = getCursorInfo();
    expect(info).not.toBeNull();
    expect(['arrow', 'ibeam', 'hand', 'resize', 'wait']).toContain(info?.shape);
    expect(typeof info?.showing).toBe('boolean');
    expect(getCursorShape()).toBe(info?.shape ?? null);

    const pos = getCursorPosPhysical();
    expect(pos).not.toBeNull();
    expect(Number.isInteger(pos?.x)).toBe(true);
    expect(Number.isInteger(pos?.y)).toBe(true);
  });

  it('reads QueryPerformanceCounter', () => {
    const a = queryPerformanceCounter();
    const b = queryPerformanceCounter();
    expect(a).not.toBeNull();
    expect((b ?? 0n) >= (a ?? 0n)).toBe(true);
    expect(queryPerformanceFrequency()).toBeGreaterThan(0n);
  });

  it('returns null for handles that are not windows', () => {
    expect(isWindow('1')).toBe(false);
    expect(getWindowCaptureRect('1')).toBeNull();
    expect(getWindowFrameRect('1')).toBeNull();
    expect(getWindowCaptureRect('not-a-handle')).toBeNull();
    expect(isWindow('0')).toBeNull();
  });

  it('describes the foreground window in physical pixels', (ctx) => {
    const hwnd = getForegroundWindow();
    // No foreground window (locked session, service desktop): nothing to check.
    if (hwnd === null || isIconic(hwnd)) return ctx.skip();
    expect(isWindow(hwnd)).toBe(true);

    const monitor = monitorForWindow(hwnd);
    expect(monitor).not.toBeNull();
    if (!monitor) return;
    expect(monitor.rect.width).toBeGreaterThan(0);
    expect(monitor.rect.height).toBeGreaterThan(0);
    expect(monitorRectForWindow(hwnd)).toEqual(monitor.rect);
    expect(monitor.hmonitor).toMatch(/^\d+$/);

    const dpi = getWindowDpi(hwnd);
    expect(dpi).not.toBeNull();
    expect(dpi ?? 0).toBeGreaterThanOrEqual(96);

    const frame = getWindowFrameRect(hwnd);
    const client = getWindowCaptureRect(hwnd);
    if (frame && client) {
      // The client area lies inside the DWM frame bounds. Both come back in physical px even
      // though Node is DPI-unaware, which shows the per-monitor-aware thread context works.
      expect(client.x).toBeGreaterThanOrEqual(frame.x);
      expect(client.y).toBeGreaterThanOrEqual(frame.y);
      expect(client.x + client.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(client.y + client.height).toBeLessThanOrEqual(frame.y + frame.height);
    }
  });
});
