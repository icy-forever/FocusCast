/**
 * Native display helpers for screen capture (task 3.4).
 *
 * - `setExcludeFromCapture` marks one of our own windows with `WDA_EXCLUDEFROMCAPTURE`, so
 *   Windows Graphics Capture and Desktop Duplication leave it out of recordings (Requirement 1.8).
 *   Used for the recording control bar, the countdown overlay and the region picker.
 * - `enumerateDxgiOutputs` lists the DXGI outputs in the order ddagrab's `output_idx` uses
 *   (adapter 0 first), with physical desktop coordinates and HMONITOR handles. It is needed to map
 *   a region in virtual-desktop pixels to `output_idx` + offsets, and a monitor's bounds to the
 *   HMONITOR that gfxcapture takes.
 *
 * Both load koffi lazily and never throw; failures return false / null.
 */
import { createRequire } from 'node:module';
import type { Rect } from '../../domain/coords';
import { formatHwnd, parseHwnd } from './win32';

/** `WDA_EXCLUDEFROMCAPTURE` (Windows 10 2004+). Older builds reject it. */
export const WDA_EXCLUDEFROMCAPTURE = 0x11;
/** `WDA_MONITOR`: the pre-2004 fallback; the window shows up black instead of being omitted. */
export const WDA_MONITOR = 0x1;
export const WDA_NONE = 0x0;

/** Result of setExcludeFromCapture. */
export type DisplayAffinityResult = 'excluded' | 'blacked-out' | 'failed';

/** Minimal shape of an Electron BrowserWindow, to avoid importing Electron here. */
export interface NativeWindowLike {
  getNativeWindowHandle(): Buffer;
}

/** HWND (decimal string) from `BrowserWindow.getNativeWindowHandle()`. Null for an empty buffer. */
export function hwndFromNativeHandle(buffer: Buffer): string | null {
  if (buffer.length >= 8) {
    const value = buffer.readBigUInt64LE(0);
    return value === 0n ? null : formatHwnd(value);
  }
  if (buffer.length >= 4) {
    const value = buffer.readUInt32LE(0);
    return value === 0 ? null : String(value);
  }
  return null;
}

/**
 * Excludes a window from all screen capture. Falls back to `WDA_MONITOR` (window captured as
 * black) on Windows builds older than 2004. Call it after the window has been created; it applies
 * immediately, also to captures that are already running.
 */
export function setExcludeFromCapture(win: NativeWindowLike | string, exclude = true): DisplayAffinityResult {
  const hwnd = typeof win === 'string' ? win : hwndFromNativeHandle(win.getNativeWindowHandle());
  const handle = hwnd === null ? null : parseHwnd(hwnd);
  const api = getApi();
  if (handle === null || !api) return 'failed';
  try {
    if (!exclude) return api.SetWindowDisplayAffinity(handle, WDA_NONE) ? 'excluded' : 'failed';
    if (api.SetWindowDisplayAffinity(handle, WDA_EXCLUDEFROMCAPTURE)) return 'excluded';
    return api.SetWindowDisplayAffinity(handle, WDA_MONITOR) ? 'blacked-out' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Current affinity of a window (`GetWindowDisplayAffinity`), or null on failure. */
export function getDisplayAffinity(hwnd: string): number | null {
  const handle = parseHwnd(hwnd);
  const api = getApi();
  if (handle === null || !api) return null;
  try {
    const out = [0];
    return api.GetWindowDisplayAffinity(handle, out) ? (out[0] ?? null) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// DXGI outputs
// ---------------------------------------------------------------------------------------------

export interface DxgiOutput {
  /** Adapter index in `IDXGIFactory1::EnumAdapters` order. ddagrab only sees adapter 0. */
  readonly adapterIndex: number;
  /** Output index on its adapter: ddagrab `output_idx` when adapterIndex is 0. */
  readonly outputIndex: number;
  /** GDI device name, e.g. `\\.\DISPLAY1`. */
  readonly deviceName: string;
  /** Desktop coordinates in physical virtual-desktop pixels. */
  readonly rect: Rect;
  /** HMONITOR as a decimal string (gfxcapture `hmonitor=`). */
  readonly hmonitor: string;
  readonly attachedToDesktop: boolean;
  /** DXGI_MODE_ROTATION: 1 identity, 2 = 90°, 3 = 180°, 4 = 270°; 0 unspecified. */
  readonly rotation: number;
}

/**
 * All DXGI outputs attached to the desktop, adapters in enumeration order. Null when DXGI or koffi
 * is unavailable. Runs inside per-monitor DPI awareness so coordinates are physical pixels.
 */
export function enumerateDxgiOutputs(): DxgiOutput[] | null {
  const api = getApi();
  if (!api) return null;
  try {
    return api.enumerateOutputs();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// koffi binding (lazy)
// ---------------------------------------------------------------------------------------------

interface Api {
  SetWindowDisplayAffinity(hwnd: bigint, affinity: number): boolean;
  GetWindowDisplayAffinity(hwnd: bigint, out: number[]): boolean;
  enumerateOutputs(): DxgiOutput[];
}

let cached: Api | null | undefined;

function getApi(): Api | null {
  if (cached !== undefined) return cached;
  cached = null;
  if (process.platform !== 'win32') return null;
  try {
    cached = bind();
  } catch {
    cached = null;
  }
  return cached;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- koffi bindings are declared at runtime */
function bind(): Api {
  const koffi = createRequire(import.meta.url)('koffi') as any;
  const user32 = koffi.load('user32.dll');
  const SetWindowDisplayAffinity = user32.func('__stdcall', 'SetWindowDisplayAffinity', 'bool', ['void *', 'uint32']);
  const GetWindowDisplayAffinity = user32.func('__stdcall', 'GetWindowDisplayAffinity', 'bool', [
    'void *',
    koffi.out(koffi.pointer('uint32')),
  ]);
  let setThreadDpi: ((ctx: number | bigint) => number | bigint) | null = null;
  try {
    setThreadDpi = user32.func('__stdcall', 'SetThreadDpiAwarenessContext', 'intptr_t', ['intptr_t']);
  } catch {
    setThreadDpi = null;
  }

  let dxgi: any = null;
  const GUID = koffi.struct({ d1: 'uint32', d2: 'uint16', d3: 'uint16', d4: koffi.array('uint8', 8) });
  const RECT = koffi.struct({ left: 'long', top: 'long', right: 'long', bottom: 'long' });
  const OUTPUT_DESC = koffi.struct({
    DeviceName: koffi.array('uint16', 32),
    DesktopCoordinates: RECT,
    AttachedToDesktop: 'int',
    Rotation: 'int',
    Monitor: 'void *',
  });
  const Enum = koffi.proto('__stdcall', 'DxgiEnum', 'long', ['void *', 'uint32', koffi.out(koffi.pointer('void *'))]);
  const GetDesc = koffi.proto('__stdcall', 'DxgiOutputGetDesc', 'long', ['void *', koffi.out(koffi.pointer(OUTPUT_DESC))]);
  const Release = koffi.proto('__stdcall', 'ComRelease', 'uint32', ['void *']);
  // IID_IDXGIFactory1 {770aae78-f26f-4dba-a829-253c83d1b387}
  const IID_IDXGIFactory1 = { d1: 0x770aae78, d2: 0xf26f, d3: 0x4dba, d4: [0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87] };
  // vtable slots: IUnknown 0-2, IDXGIObject 3-6, IDXGIFactory::EnumAdapters 7,
  // IDXGIAdapter::EnumOutputs 7, IDXGIOutput::GetDesc 7.
  const SLOT_RELEASE = 2;
  const SLOT_ENUM = 7;
  const SLOT_GET_DESC = 7;
  const method = (obj: unknown, slot: number): unknown =>
    koffi.decode(koffi.decode(obj, 'void *'), slot * koffi.sizeof('void *'), 'void *');
  const release = (obj: unknown): void => {
    if (obj) koffi.call(method(obj, SLOT_RELEASE), Release, obj);
  };

  return {
    SetWindowDisplayAffinity: (hwnd, affinity) => SetWindowDisplayAffinity(hwnd, affinity) as boolean,
    GetWindowDisplayAffinity: (hwnd, out) => GetWindowDisplayAffinity(hwnd, out) as boolean,
    enumerateOutputs() {
      if (!dxgi) dxgi = koffi.load('dxgi.dll');
      const CreateDXGIFactory1 = dxgi.func('__stdcall', 'CreateDXGIFactory1', 'long', [
        koffi.pointer(GUID),
        koffi.out(koffi.pointer('void *')),
      ]);
      const previous = setThreadDpi ? setThreadDpi(-4) : 0; // PER_MONITOR_AWARE_V2
      const outputs: DxgiOutput[] = [];
      const factoryOut: unknown[] = [null];
      try {
        if (CreateDXGIFactory1(IID_IDXGIFactory1, factoryOut) !== 0 || !factoryOut[0]) throw new Error('CreateDXGIFactory1 failed');
        const factory = factoryOut[0];
        try {
          for (let a = 0; a < 16; a++) {
            const adapterOut: unknown[] = [null];
            if (koffi.call(method(factory, SLOT_ENUM), Enum, factory, a, adapterOut) !== 0) break;
            const adapter = adapterOut[0];
            try {
              for (let o = 0; o < 16; o++) {
                const outputOut: unknown[] = [null];
                if (koffi.call(method(adapter, SLOT_ENUM), Enum, adapter, o, outputOut) !== 0) break;
                const output = outputOut[0];
                try {
                  const desc: any = {};
                  if (koffi.call(method(output, SLOT_GET_DESC), GetDesc, output, desc) !== 0) continue;
                  const r = desc.DesktopCoordinates;
                  const name = String.fromCharCode(...(desc.DeviceName as number[])).replace(/\0[\s\S]*$/, '');
                  const monitor = koffi.address(desc.Monitor) as bigint;
                  outputs.push({
                    adapterIndex: a,
                    outputIndex: o,
                    deviceName: name,
                    rect: { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top },
                    hmonitor: formatHwnd(monitor),
                    attachedToDesktop: desc.AttachedToDesktop !== 0,
                    rotation: desc.Rotation,
                  });
                } finally {
                  release(output);
                }
              }
            } finally {
              release(adapter);
            }
          }
        } finally {
          release(factory);
        }
      } finally {
        if (setThreadDpi && previous !== 0 && previous !== 0n) setThreadDpi(previous);
      }
      return outputs.filter((output) => output.attachedToDesktop);
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
