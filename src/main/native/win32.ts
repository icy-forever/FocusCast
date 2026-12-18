/**
 * Win32 helpers for the main process, called through koffi (FFI).
 *
 * Loading: koffi and user32/kernel32/dwmapi are loaded lazily on the first call, never at import,
 * so importing this module is safe on any platform. On non-Windows platforms, or when koffi or a
 * DLL fails to load, every helper returns null (see `win32Status()` for the reason). Helpers never
 * throw.
 *
 * Coordinates: every rect and point is in PHYSICAL virtual-desktop pixels. Win32 returns
 * coordinates in the DPI awareness of the calling thread (verified on Windows 11: in a
 * DPI-unaware process such as node.exe even GetPhysicalCursorPos returns virtualized logical
 * values). Each geometry call therefore runs inside `SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2)`
 * and restores the previous context afterwards. The Electron main process is already per-monitor
 * aware, where this is a no-op; it matters for tests and scripts that run under plain Node.
 *
 * HWNDs are passed as decimal strings (the format of `SourceInfo.hwnd` and desktopCapturer ids)
 * and converted to pointer-sized BigInts for koffi.
 */
import { createRequire } from 'node:module';
import type { CursorShape } from '../../domain/input/events';
import type { Point, Rect } from '../../domain/coords';

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit-tested on every platform)
// ---------------------------------------------------------------------------------------------

/** Largest pointer-sized value. */
const MAX_HANDLE = (1n << 64n) - 1n;

/**
 * Parses a decimal HWND string. Leading zeros are accepted. Returns null for anything that is not
 * a positive integer that fits in a pointer.
 */
export function parseHwnd(hwnd: string): bigint | null {
  if (!/^\d{1,20}$/.test(hwnd)) return null;
  const value = BigInt(hwnd);
  return value > 0n && value <= MAX_HANDLE ? value : null;
}

/** Canonical decimal string of a handle (inverse of parseHwnd). */
export function formatHwnd(handle: bigint): string {
  return handle.toString(10);
}

/** System cursor ids (`IDC_*`, winuser.h) and the shape category each one is recorded as. */
export const SYSTEM_CURSOR_SHAPES: readonly { readonly name: string; readonly id: number; readonly shape: CursorShape }[] =
  Object.freeze([
    { name: 'IDC_ARROW', id: 32512, shape: 'arrow' },
    { name: 'IDC_IBEAM', id: 32513, shape: 'ibeam' },
    { name: 'IDC_WAIT', id: 32514, shape: 'wait' },
    { name: 'IDC_SIZENWSE', id: 32642, shape: 'resize' },
    { name: 'IDC_SIZENESW', id: 32643, shape: 'resize' },
    { name: 'IDC_SIZEWE', id: 32644, shape: 'resize' },
    { name: 'IDC_SIZENS', id: 32645, shape: 'resize' },
    { name: 'IDC_SIZEALL', id: 32646, shape: 'resize' },
    { name: 'IDC_HAND', id: 32649, shape: 'hand' },
    { name: 'IDC_APPSTARTING', id: 32650, shape: 'wait' },
  ]);

/**
 * Shape category of a cursor handle. `systemHandles` maps the shared handles returned by
 * `LoadCursorW(NULL, IDC_*)` to their category. Any other handle (application-defined cursors,
 * IDC_CROSS, IDC_NO, IDC_HELP, a hidden cursor) is recorded as an arrow (Requirement 4.5).
 */
export function classifyCursorHandle(
  handle: bigint | null,
  systemHandles: ReadonlyMap<bigint, CursorShape>,
): CursorShape {
  if (handle === null || handle === 0n) return 'arrow';
  return systemHandles.get(handle) ?? 'arrow';
}

/** Converts a Win32 RECT (left/top/right/bottom) to x/y/width/height. */
export function rectFromWin32(r: { left: number; top: number; right: number; bottom: number }): Rect {
  return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

export interface CursorInfo {
  /** Shape category; 'arrow' for any cursor that is not one of the classified system cursors. */
  readonly shape: CursorShape;
  /** `CURSOR_SHOWING`: false while an application hides the cursor (e.g. while typing). */
  readonly showing: boolean;
  /** `CURSOR_SUPPRESSED`: true while touch or pen input suppresses the cursor. */
  readonly suppressed: boolean;
  /** True when the handle matched a classified system cursor (false means "fell back to arrow"). */
  readonly recognized: boolean;
}

export interface MonitorInfo {
  /** HMONITOR as a decimal string, usable as gfxcapture `hmonitor=`. */
  readonly hmonitor: string;
  /** Monitor bounds, physical px. */
  readonly rect: Rect;
  /** Work area (without the taskbar), physical px. */
  readonly workRect: Rect;
  readonly primary: boolean;
}

export interface Win32Status {
  readonly available: boolean;
  /** Why the helpers are unavailable. Absent when available. */
  readonly error?: string;
}

/** Whether the Win32 helpers work in this process. Triggers the lazy load. */
export function win32Status(): Win32Status {
  const api = getApi();
  return api ? { available: true } : { available: false, error: loadError ?? 'unknown error' };
}

/** `GetCursorInfo`, classified. Null when the call fails or Win32 is unavailable. */
export function getCursorInfo(): CursorInfo | null {
  return call((api) => {
    const info = { cbSize: api.cursorInfoSize, flags: 0, hCursor: 0n, ptScreenPos: { x: 0, y: 0 } };
    if (!api.GetCursorInfo(info)) return null;
    const handle = toHandle(info.hCursor);
    const recognized = handle !== null && api.systemCursors.has(handle);
    return {
      shape: classifyCursorHandle(handle, api.systemCursors),
      showing: (info.flags & CURSOR_SHOWING) !== 0,
      suppressed: (info.flags & CURSOR_SUPPRESSED) !== 0,
      recognized,
    };
  });
}

/** True only while the actual point hits this visible native window (or one of its children). */
export function windowOwnsPhysicalPoint(hwnd: string, point: Point): boolean {
  if (!Number.isInteger(point.x) || !Number.isInteger(point.y)) return false;
  return callWithHwnd(hwnd, (api, handle) => withPerMonitorDpi(api, () => {
    const hit = toHandle(api.WindowFromPoint(point));
    return hit !== null && (hit === handle || toHandle(api.GetAncestor(hit, 2)) === handle); // GA_ROOT
  })) === true;
}

/** Current cursor shape category (Requirement 4.4), or null when it cannot be determined. */
export function getCursorShape(): CursorShape | null {
  return getCursorInfo()?.shape ?? null;
}

/** Cursor position in physical virtual-desktop px (`GetPhysicalCursorPos`). */
export function getCursorPosPhysical(): Point | null {
  return call((api) =>
    withPerMonitorDpi(api, () => {
      const p = { x: 0, y: 0 };
      return api.GetPhysicalCursorPos(p) ? { x: p.x, y: p.y } : null;
    }),
  );
}

/**
 * The area gfxcapture records for a window with `capture_border=0`: the client area
 * (`GetClientRect` + `ClientToScreen`), physical px. Null when the handle is invalid, the window
 * is minimized or has an empty client area, or Win32 is unavailable.
 */
export function getWindowCaptureRect(hwnd: string): Rect | null {
  return callWithHwnd(hwnd, (api, handle) =>
    withPerMonitorDpi(api, () => {
      if (!api.IsWindow(handle) || api.IsIconic(handle)) return null;
      const client = { left: 0, top: 0, right: 0, bottom: 0 };
      if (!api.GetClientRect(handle, client)) return null;
      const origin = { x: 0, y: 0 };
      if (!api.ClientToScreen(handle, origin)) return null;
      const rect = { x: origin.x, y: origin.y, width: client.right - client.left, height: client.bottom - client.top };
      return rect.width > 0 && rect.height > 0 ? rect : null;
    }),
  );
}

/**
 * The window's visible frame (`DWMWA_EXTENDED_FRAME_BOUNDS`, without the invisible resize borders
 * and drop shadow), physical px. This is what gfxcapture records with `capture_border=1`.
 */
export function getWindowFrameRect(hwnd: string): Rect | null {
  return callWithHwnd(hwnd, (api, handle) => {
    if (!api.DwmGetWindowAttribute) return null;
    const r = { left: 0, top: 0, right: 0, bottom: 0 };
    const hr = api.DwmGetWindowAttribute(handle, DWMWA_EXTENDED_FRAME_BOUNDS, r, api.rectSize);
    if (hr !== 0) return null;
    const rect = rectFromWin32(r);
    return rect.width > 0 && rect.height > 0 ? rect : null;
  });
}

/** `IsWindow`. Null when the handle string is invalid or Win32 is unavailable. */
export function isWindow(hwnd: string): boolean | null {
  return callWithHwnd(hwnd, (api, handle) => api.IsWindow(handle));
}

/** `IsIconic` (minimized). Null when the handle string is invalid or Win32 is unavailable. */
export function isIconic(hwnd: string): boolean | null {
  return callWithHwnd(hwnd, (api, handle) => api.IsIconic(handle));
}

/** `GetDpiForWindow`: 96 = 100%, 144 = 150%. Null on failure. */
export function getWindowDpi(hwnd: string): number | null {
  return callWithHwnd(hwnd, (api, handle) => {
    if (!api.GetDpiForWindow) return null;
    const dpi = api.GetDpiForWindow(handle);
    return dpi > 0 ? dpi : null;
  });
}

/** The monitor that contains most of the window (`MonitorFromWindow`, nearest). */
export function monitorForWindow(hwnd: string): MonitorInfo | null {
  return callWithHwnd(hwnd, (api, handle) =>
    withPerMonitorDpi(api, () => {
      const hmonitor = toHandle(api.MonitorFromWindow(handle, MONITOR_DEFAULTTONEAREST));
      if (hmonitor === null) return null;
      const info = {
        cbSize: api.monitorInfoSize,
        rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 },
        rcWork: { left: 0, top: 0, right: 0, bottom: 0 },
        dwFlags: 0,
      };
      if (!api.GetMonitorInfoW(hmonitor, info)) return null;
      return {
        hmonitor: formatHwnd(hmonitor),
        rect: rectFromWin32(info.rcMonitor),
        workRect: rectFromWin32(info.rcWork),
        primary: (info.dwFlags & MONITORINFOF_PRIMARY) !== 0,
      };
    }),
  );
}

/** Bounds of the monitor that contains most of the window, physical px. */
export function monitorRectForWindow(hwnd: string): Rect | null {
  return monitorForWindow(hwnd)?.rect ?? null;
}

/** `GetForegroundWindow` as a decimal HWND string, or null when there is none. */
export function getForegroundWindow(): string | null {
  return call((api) => {
    const handle = toHandle(api.GetForegroundWindow());
    return handle === null ? null : formatHwnd(handle);
  });
}

/** `QueryPerformanceCounter` ticks. */
export function queryPerformanceCounter(): bigint | null {
  return call((api) => {
    const out = [0];
    return api.QueryPerformanceCounter(out) ? toBigInt(out[0]) : null;
  });
}

/** `QueryPerformanceFrequency` in ticks per second (10 MHz on current Windows). */
export function queryPerformanceFrequency(): bigint | null {
  return call((api) => {
    if (api.qpcFrequency !== undefined) return api.qpcFrequency;
    const out = [0];
    if (!api.QueryPerformanceFrequency(out)) return null;
    const frequency = toBigInt(out[0]);
    if (frequency === null || frequency <= 0n) return null;
    api.qpcFrequency = frequency;
    return frequency;
  });
}

// ---------------------------------------------------------------------------------------------
// koffi binding (lazy)
// ---------------------------------------------------------------------------------------------

const CURSOR_SHOWING = 0x1;
const CURSOR_SUPPRESSED = 0x2;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const MONITOR_DEFAULTTONEAREST = 2;
const MONITORINFOF_PRIMARY = 0x1;
/** `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2`, a pseudo-handle. */
const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4;

type Handle = bigint;
type NativeHandle = bigint | number | null;
interface Win32Point { x: number; y: number }
interface Win32Rect { left: number; top: number; right: number; bottom: number }

interface Win32Api {
  readonly cursorInfoSize: number;
  readonly monitorInfoSize: number;
  readonly rectSize: number;
  readonly systemCursors: ReadonlyMap<bigint, CursorShape>;
  qpcFrequency?: bigint;
  GetCursorInfo(info: { cbSize: number; flags: number; hCursor: NativeHandle; ptScreenPos: Win32Point }): boolean;
  GetPhysicalCursorPos(p: Win32Point): boolean;
  WindowFromPoint(p: Win32Point): NativeHandle;
  GetAncestor(hwnd: Handle, flags: number): NativeHandle;
  GetClientRect(hwnd: Handle, r: Win32Rect): boolean;
  ClientToScreen(hwnd: Handle, p: Win32Point): boolean;
  IsWindow(hwnd: Handle): boolean;
  IsIconic(hwnd: Handle): boolean;
  GetForegroundWindow(): NativeHandle;
  MonitorFromWindow(hwnd: Handle, flags: number): NativeHandle;
  GetMonitorInfoW(
    hmonitor: Handle,
    info: { cbSize: number; rcMonitor: Win32Rect; rcWork: Win32Rect; dwFlags: number },
  ): boolean;
  GetDpiForWindow: ((hwnd: Handle) => number) | null;
  SetThreadDpiAwarenessContext: ((context: number | bigint) => number | bigint) | null;
  DwmGetWindowAttribute: ((hwnd: Handle, attribute: number, out: Win32Rect, size: number) => number) | null;
  QueryPerformanceCounter(out: (number | bigint)[]): boolean;
  QueryPerformanceFrequency(out: (number | bigint)[]): boolean;
}

let cachedApi: Win32Api | null | undefined;
let loadError: string | undefined;

function getApi(): Win32Api | null {
  if (cachedApi !== undefined) return cachedApi;
  cachedApi = null;
  if (process.platform !== 'win32') {
    loadError = `Win32 helpers are not available on ${process.platform}`;
    return null;
  }
  try {
    cachedApi = bind();
  } catch (error) {
    loadError = `failed to load koffi / Win32 libraries: ${error instanceof Error ? error.message : String(error)}`;
  }
  return cachedApi;
}

// koffi's surface as used here. Typed loosely because the bindings are declared at runtime.
interface KoffiLike {
  load(path: string): { func(convention: string, name: string, result: unknown, args: unknown[]): (...args: never[]) => unknown };
  struct(def: Record<string, unknown>): unknown;
  pointer(type: unknown): unknown;
  out(type: unknown): unknown;
  inout(type: unknown): unknown;
  sizeof(type: unknown): number;
}

function bind(): Win32Api {
  // createRequire keeps the load synchronous and lazy, and works both in the CommonJS main bundle
  // and under Vitest. koffi is a runtime dependency that electron-vite keeps external.
  const requireFromHere = createRequire(import.meta.url);
  const koffi = requireFromHere('koffi') as KoffiLike;

  // Anonymous structs: named koffi types are process-global and would clash with other bindings.
  const POINT = koffi.struct({ x: 'long', y: 'long' });
  const RECT = koffi.struct({ left: 'long', top: 'long', right: 'long', bottom: 'long' });
  const CURSORINFO = koffi.struct({ cbSize: 'uint32', flags: 'uint32', hCursor: 'void *', ptScreenPos: POINT });
  const MONITORINFO = koffi.struct({ cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32' });

  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const fn = (lib: typeof user32, name: string, result: unknown, args: unknown[]) =>
    lib.func('__stdcall', name, result, args) as unknown;
  const optional = (lib: typeof user32, name: string, result: unknown, args: unknown[]) => {
    try {
      return fn(lib, name, result, args);
    } catch {
      return null; // Older Windows builds lack some exports.
    }
  };

  let dwmapi: typeof user32 | null = null;
  try {
    dwmapi = koffi.load('dwmapi.dll');
  } catch {
    dwmapi = null;
  }

  const LoadCursorW = fn(user32, 'LoadCursorW', 'void *', ['void *', 'uintptr_t']) as (
    instance: null,
    id: number,
  ) => NativeHandle;
  const systemCursors = new Map<bigint, CursorShape>();
  for (const { id, shape } of SYSTEM_CURSOR_SHAPES) {
    const handle = toHandle(LoadCursorW(null, id));
    if (handle !== null && !systemCursors.has(handle)) systemCursors.set(handle, shape);
  }

  return {
    cursorInfoSize: koffi.sizeof(CURSORINFO),
    monitorInfoSize: koffi.sizeof(MONITORINFO),
    rectSize: koffi.sizeof(RECT),
    systemCursors,
    GetCursorInfo: fn(user32, 'GetCursorInfo', 'bool', [koffi.inout(koffi.pointer(CURSORINFO))]) as Win32Api['GetCursorInfo'],
    GetPhysicalCursorPos: fn(user32, 'GetPhysicalCursorPos', 'bool', [koffi.out(koffi.pointer(POINT))]) as Win32Api['GetPhysicalCursorPos'],
    WindowFromPoint: fn(user32, 'WindowFromPoint', 'uintptr_t', [POINT]) as Win32Api['WindowFromPoint'],
    GetAncestor: fn(user32, 'GetAncestor', 'uintptr_t', ['void *', 'uint32']) as Win32Api['GetAncestor'],
    GetClientRect: fn(user32, 'GetClientRect', 'bool', ['void *', koffi.out(koffi.pointer(RECT))]) as Win32Api['GetClientRect'],
    ClientToScreen: fn(user32, 'ClientToScreen', 'bool', ['void *', koffi.inout(koffi.pointer(POINT))]) as Win32Api['ClientToScreen'],
    IsWindow: fn(user32, 'IsWindow', 'bool', ['void *']) as Win32Api['IsWindow'],
    IsIconic: fn(user32, 'IsIconic', 'bool', ['void *']) as Win32Api['IsIconic'],
    GetForegroundWindow: fn(user32, 'GetForegroundWindow', 'void *', []) as Win32Api['GetForegroundWindow'],
    MonitorFromWindow: fn(user32, 'MonitorFromWindow', 'void *', ['void *', 'uint32']) as Win32Api['MonitorFromWindow'],
    GetMonitorInfoW: fn(user32, 'GetMonitorInfoW', 'bool', ['void *', koffi.inout(koffi.pointer(MONITORINFO))]) as Win32Api['GetMonitorInfoW'],
    GetDpiForWindow: optional(user32, 'GetDpiForWindow', 'uint32', ['void *']) as Win32Api['GetDpiForWindow'],
    SetThreadDpiAwarenessContext: optional(user32, 'SetThreadDpiAwarenessContext', 'intptr_t', ['intptr_t']) as Win32Api['SetThreadDpiAwarenessContext'],
    DwmGetWindowAttribute: dwmapi
      ? (optional(dwmapi, 'DwmGetWindowAttribute', 'int32', ['void *', 'uint32', koffi.out(koffi.pointer(RECT)), 'uint32']) as Win32Api['DwmGetWindowAttribute'])
      : null,
    QueryPerformanceCounter: fn(kernel32, 'QueryPerformanceCounter', 'bool', [koffi.out(koffi.pointer('int64'))]) as Win32Api['QueryPerformanceCounter'],
    QueryPerformanceFrequency: fn(kernel32, 'QueryPerformanceFrequency', 'bool', [koffi.out(koffi.pointer('int64'))]) as Win32Api['QueryPerformanceFrequency'],
  };
}

/** Runs `fn` with the calling thread switched to per-monitor DPI awareness v2, then restores it. */
function withPerMonitorDpi<T>(api: Win32Api, fn: () => T): T {
  const set = api.SetThreadDpiAwarenessContext;
  const previous = set ? set(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) : 0;
  try {
    return fn();
  } finally {
    if (set && previous !== 0 && previous !== 0n) set(previous);
  }
}

function call<T>(fn: (api: Win32Api) => T | null): T | null {
  const api = getApi();
  if (!api) return null;
  try {
    return fn(api);
  } catch {
    return null;
  }
}

function callWithHwnd<T>(hwnd: string, fn: (api: Win32Api, handle: Handle) => T | null): T | null {
  const handle = parseHwnd(hwnd);
  if (handle === null) return null;
  return call((api) => fn(api, handle));
}

function toHandle(value: unknown): bigint | null {
  const v = toBigInt(value);
  return v === null || v === 0n ? null : v;
}

function toBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  return null;
}
