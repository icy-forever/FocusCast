/**
 * Capture types shared by the main process and the renderer.
 * No Electron, Node or DOM imports: every process loads this module.
 */
import type { Rect } from '../domain/coords';

export type { Rect, Size } from '../domain/coords';

/** What the user chose to record (design: CaptureSource.kind). */
export type CaptureSourceKind = 'monitor' | 'window' | 'region';

/** FFmpeg source filter used to grab the screen. */
export type CaptureBackend = 'gfxcapture' | 'ddagrab';

/** Result of the startup self-check, produced once by the main process and cached. */
export interface CaptureCapabilities {
  /** Absolute path of the bundled ffmpeg executable that was probed. */
  readonly ffmpegPath: string;
  /** Version string from `ffmpeg -version`, e.g. "9.1-essentials_build-www.gyan.dev"; empty if unknown. */
  readonly ffmpegVersion: string;
  /** Windows Graphics Capture source filter (monitor and window capture, cursor can be excluded). */
  readonly gfxcapture: boolean;
  /** Desktop Duplication source filter (monitor and region capture fallback). */
  readonly ddagrab: boolean;
  /** Whether the global input hook native module loaded. */
  readonly uiohook: boolean;
  /** Human-readable reason screen capture cannot start (Requirement 27.6). Absent when usable. */
  readonly error?: string;
  /** Human-readable reason the input hook failed to load. Absent when `uiohook` is true. */
  readonly uiohookError?: string;
}

// ---------------------------------------------------------------------------------------------
// Capture sources and region selection (task 3.1, Requirements 1.1-1.3)
// ---------------------------------------------------------------------------------------------

/** A monitor or top-level window the user can record, as listed by `capture:listSources`. */
export interface SourceInfo {
  /** desktopCapturer id: `screen:<n>:0` or `window:<hwnd>:<0|1>`. Stable for one listing only. */
  readonly id: string;
  readonly kind: 'monitor' | 'window';
  /** Monitors: "显示器 1 · 2560×1440" (physical size). Windows: the window title. */
  readonly name: string;
  /** JPEG data URL, at most 480×300, aspect ratio of the source. Empty string if unavailable. */
  readonly thumbnailDataUrl: string;
  /** PNG data URL of the owning application's icon (windows only, when available). */
  readonly iconDataUrl?: string;
  /** Electron `Display.id` (monitors only, when it could be matched). */
  readonly displayId?: number;
  /** Win32 window handle as a decimal string (windows only), for gfxcapture `hwnd=`. */
  readonly hwnd?: string;
  /**
   * Monitor bounds in physical virtual-desktop pixels. Undefined for windows: their bounds are
   * resolved when capture starts (task 3.4).
   */
  readonly boundsPhysical?: Rect;
  /**
   * Display scale factor (1.5 = 150%). For windows this is the primary display's factor, a
   * placeholder until capture start resolves the monitor the window is on.
   */
  readonly scaleFactor: number;
  /** True for the primary monitor. */
  readonly isPrimary?: boolean;
}

/** Aspect-ratio lock for the region selection (Requirement 1.3). */
export type AspectLock = '16:9' | '9:16' | '1:1' | '4:3' | 'free';

/** All aspect locks in display order. */
export const ASPECT_LOCKS: readonly AspectLock[] = Object.freeze([
  '16:9',
  '9:16',
  '1:1',
  '4:3',
  'free',
]);

export function isAspectLock(value: unknown): value is AspectLock {
  return typeof value === 'string' && (ASPECT_LOCKS as readonly string[]).includes(value);
}

/** Argument of `capture:pickRegion`. */
export interface PickRegionRequest {
  /** Display to show the picker on; defaults to the display under the mouse pointer. */
  readonly displayId?: number;
  /** Initial aspect lock; the user can change it in the picker. */
  readonly aspect: AspectLock;
}
