/**
 * InputHookService: records mouse, wheel, keyboard, cursor-shape and window-bounds events into
 * events.jsonl during a recording (Requirements 4.1-4.10). Main process only.
 *
 * Sources
 * - Global low-level hook (uiohook-napi, WH_MOUSE_LL / WH_KEYBOARD_LL). It works while the app is
 *   in the background. Mouse drags arrive as `mousemove` (uiohook-napi converts
 *   EVENT_MOUSE_DRAGGED in native code). Synthetic `click` events are ignored.
 * - `GetCursorInfo` polled at ~30 Hz for the cursor shape; a `cursorShape` event is written on
 *   change only (Requirements 4.4, 4.5: unknown or unavailable -> arrow).
 * - Window capture: the captured window's client rect polled at ~30 Hz; on change a
 *   `windowRect` event is written and later positions are normalized to the new rect (4.10).
 * - Safety-net sampler: `GetPhysicalCursorPos` at ~60 Hz, used only when the hook has delivered
 *   no mouse event for more than 50 ms while the position changed. Low-level hooks get no input
 *   while an elevated (administrator) window is in the foreground (UIPI), and libuiohook drops a
 *   move that lands exactly on the last click position; the sampler keeps the cursor track alive
 *   in both cases. Buttons and keys cannot be recovered that way.
 *
 * Timestamps: each event is stamped with `clock.hrNow()` when it reaches JavaScript and mapped
 * with `clock.toSourceTime()`. The uiohook `time` field is not used (GetTickCount based, ~15 ms
 * granularity). Events before the clock starts, while it is paused, or after it stops are dropped,
 * so pause/resume need no call here (Requirement 3.4). Hook-to-JS latency is normally well below
 * one frame (Requirement 4.9) but grows if the main thread is blocked.
 *
 * Coordinates: on Windows the hook reports PHYSICAL virtual-desktop pixels (MSLLHOOKSTRUCT.pt is
 * per-monitor aware; verified on a 2560×1440 monitor at 150%: hook x reaches 2559 while the
 * logical width is 1707), so pass `dpiScale: 1`. libuiohook stores positions as int16, so
 * virtual desktops wider than 32767 px are not supported. For injected absolute moves the hook
 * reports the requested point before the OS clips it to the screen, so a position can lie a
 * pixel past the edge; it is kept and flagged `outside`, and the sampler later records the
 * clipped position if the cursor stays there.
 *
 * Moves are recorded for every distinct position the hook delivers (the OS rate follows the
 * mouse report rate, typically 125-1000 Hz, Requirement 4.1); identical consecutive positions are
 * dropped. A move is also written before a button event whose position differs from the last
 * move, so the cursor track passes through every click.
 *
 * Keyboard (4.6, 4.7): key events are subscribed only when `recordKeyboard` is true. Auto-repeat
 * key-downs of a key that is already down are dropped. Key contents are never logged.
 */
import { rm } from 'node:fs/promises';
import {
  createCaptureOriginTracker,
  desktopToCapture,
  type CaptureOriginTracker,
  type LocatedPoint,
  type Point,
  type Rect,
} from '../../domain/coords';
import type { CursorShape, InputEvent, Mods, MouseButton } from '../../domain/input/events';
import { getCursorPosPhysical, getCursorShape, getWindowCaptureRect } from '../native/win32';
import type { RecordingClock } from '../recording/clock';
import { createEventLogHeader, type EventLogCapture, type EventLogHeader } from './eventLog';
import { createEventLogWriter, type EventLogWriter } from './eventLogWriter';
import { keyCodeName } from './keycodes';
import { createPointerOwnership, type OwnOverlayInput } from './pointerOwnership';

export type InputHookCapture = EventLogCapture;

export interface InputHookOptions {
  readonly clock: RecordingClock;
  /** Captured area in physical virtual-desktop px. For window capture: the client rect at start. */
  readonly capture: InputHookCapture;
  /** Hook units -> physical px. 1 on Windows (the hook reports physical px). */
  readonly dpiScale: number;
  readonly recordKeyboard: boolean;
  /** events.jsonl path. Must not exist yet. */
  readonly outPath: string;
  readonly ownOverlay?: OwnOverlayInput;
  /** Called once if writing the log fails (e.g. disk full). The recording itself goes on. */
  readonly onError?: (error: Error) => void;
}

export interface InputHookStopResult {
  /** Events written after the header. */
  readonly eventCount: number;
  /** Moves that came from the safety-net sampler instead of the hook. */
  readonly polledMoveCount: number;
  /** First write error, if the log is incomplete. */
  readonly error?: string;
}

export interface InputHookService {
  /** Opens the log, writes the header and initial state, installs the hook and starts polling. */
  start(): Promise<void>;
  /** Removes the hook, stops polling, flushes and closes the log. Idempotent. */
  stop(): Promise<InputHookStopResult>;
}

// ---------------------------------------------------------------------------------------------
// Hook backend (uiohook-napi adapter, replaceable in tests)
// ---------------------------------------------------------------------------------------------

export interface HookMouseEvent {
  readonly x: number;
  readonly y: number;
  /** libuiohook button: 1 left, 2 right, 3 middle, 4/5 extra buttons. */
  readonly button?: unknown;
}

export interface HookWheelEvent {
  readonly x: number;
  readonly y: number;
  /** Whole notches; libuiohook makes positive mean down (vertical) or right (horizontal). */
  readonly rotation: number;
  /** 3 vertical, 4 horizontal. */
  readonly direction: number;
}

export interface HookKeyEvent {
  readonly keycode: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}

export interface HookHandlers {
  mousemove(e: HookMouseEvent): void;
  mousedown(e: HookMouseEvent): void;
  mouseup(e: HookMouseEvent): void;
  wheel(e: HookWheelEvent): void;
  /** Absent when keyboard recording is off: the backend must not subscribe to keys at all. */
  keydown?: (e: HookKeyEvent) => void;
  keyup?: (e: HookKeyEvent) => void;
}

export interface HookBackend {
  /** Subscribes the handlers and installs the hook. Returns a function that undoes both. */
  start(handlers: HookHandlers): () => void;
}

/** The real backend: the process-wide uiohook-napi hook. */
export async function loadUiohookBackend(): Promise<HookBackend> {
  const { uIOhook } = await import('uiohook-napi');
  return {
    start(handlers) {
      const removers: (() => void)[] = [];
      uIOhook.on('mousemove', handlers.mousemove);
      removers.push(() => uIOhook.off('mousemove', handlers.mousemove));
      uIOhook.on('mousedown', handlers.mousedown);
      removers.push(() => uIOhook.off('mousedown', handlers.mousedown));
      uIOhook.on('mouseup', handlers.mouseup);
      removers.push(() => uIOhook.off('mouseup', handlers.mouseup));
      uIOhook.on('wheel', handlers.wheel);
      removers.push(() => uIOhook.off('wheel', handlers.wheel));
      const { keydown, keyup } = handlers;
      if (keydown) {
        uIOhook.on('keydown', keydown);
        removers.push(() => uIOhook.off('keydown', keydown));
      }
      if (keyup) {
        uIOhook.on('keyup', keyup);
        removers.push(() => uIOhook.off('keyup', keyup));
      }
      const unsubscribe = () => removers.forEach((remove) => remove());
      try {
        uIOhook.start();
      } catch (error) {
        unsubscribe();
        throw error;
      }
      return () => {
        try {
          uIOhook.stop();
        } finally {
          unsubscribe();
        }
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------

export interface InputHookDeps {
  loadBackend(): Promise<HookBackend>;
  getCursorShape(): CursorShape | null;
  getCursorPos(): Point | null;
  /** Client rect of the captured window, physical px; null while minimized or unavailable. */
  getWindowCaptureRect(hwnd: string): Rect | null;
  openWriter(path: string, header: EventLogHeader): Promise<EventLogWriter>;
  removeFile(path: string): Promise<void>;
}

const DEFAULT_DEPS: InputHookDeps = {
  loadBackend: loadUiohookBackend,
  getCursorShape,
  getCursorPos: getCursorPosPhysical,
  getWindowCaptureRect,
  openWriter: (path, header) => createEventLogWriter(path, header),
  removeFile: (path) => rm(path, { force: true }),
};

/** Cursor-shape and window-rect poll interval (~30 Hz). */
export const SHAPE_POLL_INTERVAL_MS = 33;
/** Safety-net position sampler interval (~60 Hz). */
export const SAMPLER_INTERVAL_MS = 16;
/** The sampler writes only after the hook has been silent this long. */
export const HOOK_SILENCE_NS = 50_000_000n;

const WHEEL_VERTICAL = 3;
const WHEEL_HORIZONTAL = 4;

/** The low-level hook is process-wide; only one service may run at a time. */
let activeService: object | null = null;

export function createInputHookService(options: InputHookOptions, deps: Partial<InputHookDeps> = {}): InputHookService {
  const d: InputHookDeps = { ...DEFAULT_DEPS, ...deps };
  const { clock, capture, dpiScale } = options;
  const ownership = createPointerOwnership(options.ownOverlay);

  // Validate geometry up front; desktopToCapture / the tracker throw RangeError on bad input.
  let tracker: CaptureOriginTracker | null = null;
  let windowRect: Rect | null = null;
  if (capture.kind === 'window') {
    if (!/^\d+$/.test(capture.hwnd)) throw new RangeError(`invalid hwnd: ${capture.hwnd}`);
    tracker = createCaptureOriginTracker(capture.initialRect);
    windowRect = { ...capture.initialRect };
    desktopToCapture({ x: 0, y: 0 }, capture.initialRect, dpiScale);
  } else {
    desktopToCapture({ x: 0, y: 0 }, capture.rect, dpiScale);
  }
  const fixedRect = capture.kind === 'window' ? null : { ...capture.rect };

  const self = {};
  let state: 'idle' | 'starting' | 'running' | 'stopped' = 'idle';
  let stopping: Promise<InputHookStopResult> | null = null;
  let writer: EventLogWriter | null = null;
  let stopHook: (() => void) | null = null;
  const timers: ReturnType<typeof setInterval>[] = [];
  let errorReported = false;

  let lastMove: { x: number; y: number } | null = null;
  let lastRaw: Point | null = null;
  let lastShape: CursorShape | null = null;
  let lastHookMouseHr = -1n << 62n;
  let polledMoveCount = 0;
  const pressedKeys = new Set<number>();

  const toCapture = (pos: Point, t: number): LocatedPoint =>
    tracker ? tracker.toCapture(pos, t, dpiScale) : desktopToCapture(pos, fixedRect as Rect, dpiScale);

  /** Source_Time of "now", or null while the clock does not accept events. */
  const sourceNow = (): number | null => clock.toSourceTime(clock.hrNow());

  const emit = (event: InputEvent) => {
    if (!writer) return;
    writer.write(event);
    if (!errorReported && writer.error) reportError(writer.error);
  };

  const reportError = (error: Error) => {
    if (errorReported) return;
    errorReported = true;
    options.onError?.(error);
  };

  /** Writes a move unless it repeats the last recorded position. */
  const writeMove = (t: number, raw: Point): boolean => {
    const p = toCapture(raw, t);
    const x = round6(p.x);
    const y = round6(p.y);
    lastRaw = { x: raw.x, y: raw.y };
    if (lastMove && lastMove.x === x && lastMove.y === y) return false;
    lastMove = { x, y };
    emit({ t: roundTime(t), type: 'move', x, y, outside: p.outside });
    return true;
  };

  const writeShape = (t: number) => {
    const shape = d.getCursorShape() ?? 'arrow';
    if (shape === lastShape) return;
    lastShape = shape;
    emit({ t: roundTime(t), type: 'cursorShape', shape });
  };

  const writeWindowRect = (t: number, rect: Rect) => {
    const rt = roundTime(t);
    emit({ t: rt, type: 'windowRect', x: rect.x, y: rect.y, w: rect.width, h: rect.height });
    tracker?.update({ t: rt, x: rect.x, y: rect.y, w: rect.width, h: rect.height });
    windowRect = { ...rect };
  };

  const pollWindow = (t: number) => {
    if (capture.kind !== 'window') return;
    const rect = d.getWindowCaptureRect(capture.hwnd);
    if (!rect || (windowRect && sameRect(rect, windowRect))) return;
    writeWindowRect(t, rect);
    // The cursor may be still while the window moves; re-express it in the new window space.
    if (lastRaw && ownership.move(lastRaw)) writeMove(t, lastRaw);
  };

  const handlers: HookHandlers = {
    mousemove(e) {
      const hr = clock.hrNow();
      lastHookMouseHr = hr;
      const t = clock.toSourceTime(hr);
      if (t === null) return;
      const raw = { x: e.x, y: e.y };
      if (ownership.move(raw)) writeMove(t, raw);
    },
    mousedown(e) {
      writeButton('down', e);
    },
    mouseup(e) {
      writeButton('up', e);
    },
    wheel(e) {
      const hr = clock.hrNow();
      lastHookMouseHr = hr;
      const t = clock.toSourceTime(hr);
      if (t === null) return;
      const delta = wheelDelta(e);
      if (!delta) return;
      const raw = { x: e.x, y: e.y };
      if (!ownership.wheel(raw)) return;
      writeMove(t, raw);
      const p = toCapture(raw, t);
      emit({ t: roundTime(t), type: 'wheel', dx: delta.dx, dy: delta.dy, x: round6(p.x), y: round6(p.y), outside: p.outside });
    },
    ...(options.recordKeyboard
      ? {
          keydown(e: HookKeyEvent) {
            const t = sourceNow();
            if (t === null || pressedKeys.has(e.keycode)) return;
            pressedKeys.add(e.keycode);
            emit({ t: roundTime(t), type: 'key', action: 'down', code: keyCodeName(e.keycode), mods: modsOf(e) });
          },
          keyup(e: HookKeyEvent) {
            pressedKeys.delete(e.keycode);
            const t = sourceNow();
            if (t === null) return;
            emit({ t: roundTime(t), type: 'key', action: 'up', code: keyCodeName(e.keycode), mods: modsOf(e) });
          },
        }
      : {}),
  };

  function writeButton(type: 'down' | 'up', e: HookMouseEvent) {
    const button = mouseButton(e.button);
    const hr = clock.hrNow();
    lastHookMouseHr = hr;
    if (!button) return;
    const t = clock.toSourceTime(hr);
    const raw = { x: e.x, y: e.y };
    // Track release even during pause so a floating-control drag cannot leak into resumed media.
    if (!ownership.button(type, button, raw, t !== null) || t === null) return;
    writeMove(t, raw);
    const p = toCapture(raw, t);
    emit({ t: roundTime(t), type, button, x: round6(p.x), y: round6(p.y), outside: p.outside });
  }

  const pollTick = () => {
    if (writer?.error) reportError(writer.error);
    const t = sourceNow();
    if (t === null) return;
    pollWindow(t);
    const point = options.ownOverlay && d.getCursorPos();
    if (!point || ownership.move(point)) writeShape(t);
  };

  const samplerTick = () => {
    const hr = clock.hrNow();
    if (hr - lastHookMouseHr <= HOOK_SILENCE_NS) return;
    const t = clock.toSourceTime(hr);
    if (t === null) return;
    const pos = d.getCursorPos();
    if (!pos || (lastRaw && lastRaw.x === pos.x && lastRaw.y === pos.y)) return;
    if (ownership.move(pos) && writeMove(t, pos)) polledMoveCount++;
  };

  async function cleanupAfterFailedStart() {
    timers.splice(0).forEach(clearInterval);
    if (writer) {
      await writer.close().catch(() => undefined);
      writer = null;
      await d.removeFile(options.outPath).catch(() => undefined);
    }
    if (activeService === self) activeService = null;
    state = 'stopped';
  }

  return {
    async start() {
      if (state !== 'idle') throw new Error('InputHookService.start() can only be called once');
      if (activeService) throw new Error('another InputHookService is already running');
      activeService = self;
      state = 'starting';
      try {
        const backend = await d.loadBackend();
        writer = await d.openWriter(
          options.outPath,
          createEventLogHeader(cloneCapture(capture), dpiScale, options.recordKeyboard),
        );

        // Initial state: the window rect, the cursor shape and the cursor position.
        const t0 = sourceNow() ?? clock.now();
        if (capture.kind === 'window') {
          writeWindowRect(t0, capture.initialRect);
          pollWindow(t0);
        }
        writeShape(t0);
        const pos = d.getCursorPos();
        if (pos && ownership.move(pos)) writeMove(t0, pos);

        stopHook = backend.start(handlers);
        timers.push(setInterval(pollTick, SHAPE_POLL_INTERVAL_MS), setInterval(samplerTick, SAMPLER_INTERVAL_MS));
        state = 'running';
      } catch (error) {
        await cleanupAfterFailedStart();
        throw error;
      }
    },

    stop() {
      if (stopping) return stopping;
      stopping = (async (): Promise<InputHookStopResult> => {
        if (state === 'idle') {
          state = 'stopped';
          return { eventCount: 0, polledMoveCount: 0 };
        }
        state = 'stopped';
        timers.splice(0).forEach(clearInterval);
        try {
          stopHook?.();
        } catch {
          // The hook thread is gone either way; nothing else to undo.
        }
        stopHook = null;
        const w = writer;
        let failure: Error | null = null;
        if (w) {
          try {
            await w.close();
          } catch (e) {
            failure = e instanceof Error ? e : new Error(String(e));
          }
          failure ??= w.error;
        }
        if (activeService === self) activeService = null;
        if (failure) reportError(failure);
        return {
          eventCount: w?.eventCount ?? 0,
          polledMoveCount,
          ...(failure ? { error: failure.message } : {}),
        };
      })();
      return stopping;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

/** libuiohook button number -> MouseButton; extra buttons (4, 5) are not recorded. */
export function mouseButton(button: unknown): MouseButton | null {
  switch (button) {
    case 1:
      return 'left';
    case 2:
      return 'right';
    case 3:
      return 'middle';
    default:
      return null;
  }
}

/** Wheel event -> notches, positive dy = down, positive dx = right. Null for a zero delta. */
export function wheelDelta(e: Pick<HookWheelEvent, 'rotation' | 'direction'>): { dx: number; dy: number } | null {
  if (!Number.isFinite(e.rotation) || e.rotation === 0) return null;
  if (e.direction === WHEEL_VERTICAL) return { dx: 0, dy: e.rotation };
  if (e.direction === WHEEL_HORIZONTAL) return { dx: e.rotation, dy: 0 };
  return null;
}

export function modsOf(e: Pick<HookKeyEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): Mods {
  return { ctrl: Boolean(e.ctrlKey), alt: Boolean(e.altKey), shift: Boolean(e.shiftKey), meta: Boolean(e.metaKey) };
}

/** Rounds a coordinate to 6 decimals (avoids -0). */
export function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

/** Rounds Source_Time to whole microseconds. Monotone, so event order is preserved. */
export function roundTime(t: number): number {
  return Math.round(t * 1e6) / 1e6;
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function cloneCapture(capture: InputHookCapture): EventLogCapture {
  return capture.kind === 'window'
    ? { kind: 'window', hwnd: capture.hwnd, initialRect: { ...capture.initialRect } }
    : { kind: capture.kind, rect: { ...capture.rect } };
}
