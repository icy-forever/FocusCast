import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Point, Rect } from '../../domain/coords';
import type { CursorShape, InputEvent } from '../../domain/input/events';
import { createRecordingClock, type RecordingClock } from '../recording/clock';
import type { EventLogHeader } from './eventLog';
import type { EventLogWriter } from './eventLogWriter';
import {
  createInputHookService,
  modsOf,
  mouseButton,
  round6,
  wheelDelta,
  type HookBackend,
  type HookHandlers,
  type InputHookDeps,
  type InputHookOptions,
} from './hook';

const MONITOR: Rect = { x: 0, y: 0, width: 2000, height: 1000 };

/** Test rig: fake hook backend, fake Win32 state, in-memory log, clock on fake timers. */
function rig(overrides: Partial<InputHookOptions> = {}) {
  let handlers: HookHandlers | null = null;
  let hookStarts = 0;
  let hookStops = 0;
  const backend: HookBackend = {
    start(h) {
      handlers = h;
      hookStarts++;
      return () => {
        handlers = null;
        hookStops++;
      };
    },
  };

  const env = {
    shape: 'arrow' as CursorShape | null,
    cursor: null as Point | null,
    windowRect: null as Rect | null,
  };

  const events: InputEvent[] = [];
  let header: EventLogHeader | null = null;
  let writerError: Error | null = null;
  let closed = false;
  const removed: string[] = [];
  const writer: EventLogWriter = {
    write(event) {
      if (!closed) events.push(event);
    },
    flush: async () => undefined,
    close: async () => {
      closed = true;
      if (writerError) throw writerError;
    },
    get eventCount() {
      return events.length;
    },
    get error() {
      return writerError;
    },
  };

  const deps: Partial<InputHookDeps> = {
    loadBackend: async () => backend,
    getCursorShape: () => env.shape,
    getCursorPos: () => env.cursor,
    getWindowCaptureRect: () => env.windowRect,
    openWriter: async (_path, h) => {
      header = h;
      return writer;
    },
    removeFile: async (path) => {
      removed.push(path);
    },
  };

  const clock: RecordingClock = createRecordingClock(() => BigInt(Date.now()) * 1_000_000n);
  const options: InputHookOptions = {
    clock,
    capture: { kind: 'monitor', rect: MONITOR },
    dpiScale: 1,
    recordKeyboard: false,
    outPath: 'C:/rec/events.jsonl',
    ...overrides,
  };
  const service = createInputHookService(options, deps);

  return {
    service,
    clock: options.clock,
    env,
    events,
    removed,
    get header() {
      return header;
    },
    get hook(): HookHandlers {
      if (!handlers) throw new Error('hook is not installed');
      return handlers;
    },
    get installed() {
      return handlers !== null;
    },
    get hookStarts() {
      return hookStarts;
    },
    get hookStops() {
      return hookStops;
    },
    failWrites(error: Error) {
      writerError = error;
    },
    deps,
    backend,
  };
}

const ofType = <T extends InputEvent['type']>(events: InputEvent[], type: T) =>
  events.filter((e): e is Extract<InputEvent, { type: T }> => e.type === type);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('pure helpers', () => {
  it('maps libuiohook buttons', () => {
    expect(mouseButton(1)).toBe('left');
    expect(mouseButton(2)).toBe('right');
    expect(mouseButton(3)).toBe('middle');
    expect(mouseButton(4)).toBeNull();
    expect(mouseButton(undefined)).toBeNull();
  });

  it('normalizes wheel deltas', () => {
    expect(wheelDelta({ rotation: 2, direction: 3 })).toEqual({ dx: 0, dy: 2 });
    expect(wheelDelta({ rotation: -1, direction: 3 })).toEqual({ dx: 0, dy: -1 });
    expect(wheelDelta({ rotation: 1, direction: 4 })).toEqual({ dx: 1, dy: 0 });
    expect(wheelDelta({ rotation: 0, direction: 3 })).toBeNull();
    expect(wheelDelta({ rotation: 1, direction: 9 })).toBeNull();
  });

  it('builds modifier state and rounds coordinates', () => {
    expect(modsOf({ ctrlKey: true, altKey: false, shiftKey: true, metaKey: false })).toEqual({
      ctrl: true,
      alt: false,
      shift: true,
      meta: false,
    });
    expect(round6(1 / 3)).toBe(0.333333);
    expect(Object.is(round6(-1e-9), 0)).toBe(true);
  });
});

describe('InputHookService', () => {
  it('excludes floating actions, drag-out release, and the fallback sampler without masking a later normal click', async () => {
    let front=true, drag=false;
    const current = {x:1012,y:57,button:1};
    const outside = {x:1700,y:460,button:1};
    const r=rig({ownOverlay:{hit:(p)=>front && p.y<78,dragging:()=>drag}});
    r.clock.start();
    await r.service.start();
    vi.advanceTimersByTime(3000);
    r.hook.mousedown(current);
    drag=true;
    r.hook.mousemove(outside);
    r.env.cursor=outside;
    vi.advanceTimersByTime(90); // normal 60 Hz fallback would write outside during this hold
    r.clock.pause();
    r.hook.mouseup(outside);
    drag=false;
    front=false;
    r.clock.resume();
    vi.advanceTimersByTime(15);
    r.hook.mousedown(current); // the same pixel is now actual content
    r.hook.mouseup(current);
    expect(ofType(r.events,'move')).toEqual([{type:'move',t:3.105,x:.506,y:.057,outside:false}]);
    expect(ofType(r.events,'down')).toHaveLength(1);
    expect(ofType(r.events,'up')).toHaveLength(1);
    expect((await r.service.stop()).polledMoveCount).toBe(0);
  });

  it('preserves the release if a content gesture began off the overlay', async () => {
    const r=rig({ownOverlay:{hit:(p)=>p.y<78,dragging:()=>false}});
    r.clock.start(); await r.service.start();
    r.hook.mousedown({x:140,y:150,button:1});
    r.hook.mousemove({x:400,y:35});
    r.hook.mouseup({x:400,y:35,button:1});
    expect(ofType(r.events,'down')).toHaveLength(1);
    expect(ofType(r.events,'up')).toHaveLength(1);
    await r.service.stop();
  });

  it('writes the header and the initial state, then records hook events', async () => {
    const r = rig();
    r.env.cursor = { x: 1000, y: 500 };
    r.clock.start();
    await r.service.start();

    expect(r.header).toEqual({
      type: 'header',
      version: 1,
      capture: { kind: 'monitor', rect: MONITOR },
      dpiScale: 1,
      keyboard: false,
    });
    expect(r.events).toEqual([
      { t: 0, type: 'cursorShape', shape: 'arrow' },
      { t: 0, type: 'move', x: 0.5, y: 0.5, outside: false },
    ]);

    vi.advanceTimersByTime(10);
    r.env.cursor = { x: 500, y: 250 };
    r.hook.mousemove({ x: 500, y: 250 });
    r.hook.mousemove({ x: 500, y: 250 }); // duplicate: dropped
    vi.advanceTimersByTime(10);
    r.hook.mousemove({ x: -200, y: 1500 }); // outside the monitor
    r.env.cursor = { x: -200, y: 1500 };
    expect(r.events.slice(2)).toEqual([
      { t: 0.01, type: 'move', x: 0.25, y: 0.25, outside: false },
      { t: 0.02, type: 'move', x: -0.1, y: 1.5, outside: true },
    ]);
    await r.service.stop();
  });

  it('records buttons with a move first when the position changed, and ignores extra buttons', async () => {
    const r = rig();
    r.clock.start();
    await r.service.start();
    r.hook.mousemove({ x: 100, y: 100 });
    vi.advanceTimersByTime(5);
    r.hook.mousedown({ x: 200, y: 100, button: 1 });
    vi.advanceTimersByTime(5);
    r.hook.mouseup({ x: 200, y: 100, button: 1 });
    r.hook.mousedown({ x: 200, y: 100, button: 2 });
    r.hook.mouseup({ x: 200, y: 100, button: 2 });
    r.hook.mousedown({ x: 200, y: 100, button: 3 });
    r.hook.mousedown({ x: 200, y: 100, button: 4 });
    const recorded = r.events.filter((e) => e.type !== 'cursorShape');
    expect(recorded).toEqual([
      { t: 0, type: 'move', x: 0.05, y: 0.1, outside: false },
      { t: 0.005, type: 'move', x: 0.1, y: 0.1, outside: false },
      { t: 0.005, type: 'down', button: 'left', x: 0.1, y: 0.1, outside: false },
      { t: 0.01, type: 'up', button: 'left', x: 0.1, y: 0.1, outside: false },
      { t: 0.01, type: 'down', button: 'right', x: 0.1, y: 0.1, outside: false },
      { t: 0.01, type: 'up', button: 'right', x: 0.1, y: 0.1, outside: false },
      { t: 0.01, type: 'down', button: 'middle', x: 0.1, y: 0.1, outside: false },
    ]);
    await r.service.stop();
  });

  it('records wheel direction and amount, dropping zero deltas', async () => {
    const r = rig();
    r.clock.start();
    await r.service.start();
    r.hook.wheel({ x: 1000, y: 500, rotation: 3, direction: 3 });
    r.hook.wheel({ x: 1000, y: 500, rotation: -1, direction: 4 });
    r.hook.wheel({ x: 1000, y: 500, rotation: 0, direction: 3 });
    expect(ofType(r.events, 'wheel')).toEqual([
      { t: 0, type: 'wheel', dx: 0, dy: 3, x: 0.5, y: 0.5, outside: false },
      { t: 0, type: 'wheel', dx: -1, dy: 0, x: 0.5, y: 0.5, outside: false },
    ]);
    await r.service.stop();
  });

  it('does not subscribe to keys when keyboard recording is off', async () => {
    const r = rig({ recordKeyboard: false });
    r.clock.start();
    await r.service.start();
    expect(r.hook.keydown).toBeUndefined();
    expect(r.hook.keyup).toBeUndefined();
    expect(r.header?.keyboard).toBe(false);
    await r.service.stop();
  });

  it('records keys with modifiers when enabled and drops auto-repeat', async () => {
    const r = rig({ recordKeyboard: true });
    r.clock.start();
    await r.service.start();
    const key = (keycode: number, ctrlKey = false) => ({ keycode, ctrlKey, altKey: false, shiftKey: false, metaKey: false });
    const keydown = r.hook.keydown;
    const keyup = r.hook.keyup;
    expect(keydown && keyup).toBeTruthy();
    keydown?.(key(0x001d, true)); // ControlLeft
    keydown?.(key(0x001f, true)); // S
    keydown?.(key(0x001f, true)); // auto-repeat
    vi.advanceTimersByTime(20);
    keyup?.(key(0x001f, true));
    keyup?.(key(0x001d, false));
    const ctrl = { ctrl: true, alt: false, shift: false, meta: false };
    expect(ofType(r.events, 'key')).toEqual([
      { t: 0, type: 'key', action: 'down', code: 'ControlLeft', mods: ctrl },
      { t: 0, type: 'key', action: 'down', code: 'KeyS', mods: ctrl },
      { t: 0.02, type: 'key', action: 'up', code: 'KeyS', mods: ctrl },
      { t: 0.02, type: 'key', action: 'up', code: 'ControlLeft', mods: { ...ctrl, ctrl: false } },
    ]);
    await r.service.stop();
  });

  it('drops events before start and while paused, and excludes paused time', async () => {
    const r = rig({ recordKeyboard: true });
    await r.service.start(); // clock not started yet: initial state at t = 0
    r.hook.mousemove({ x: 10, y: 10 });
    expect(ofType(r.events, 'move')).toEqual([]);

    r.clock.start();
    vi.advanceTimersByTime(100);
    r.hook.mousemove({ x: 20, y: 10 });
    r.clock.pause();
    vi.advanceTimersByTime(1000);
    r.hook.mousemove({ x: 30, y: 10 });
    r.hook.mousedown({ x: 30, y: 10, button: 1 });
    r.hook.keydown?.({ keycode: 0x001e, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
    r.clock.resume();
    vi.advanceTimersByTime(50);
    r.hook.mousemove({ x: 40, y: 10 });

    expect(r.events.filter((e) => e.type !== 'cursorShape')).toEqual([
      { t: 0.1, type: 'move', x: 0.01, y: 0.01, outside: false },
      { t: 0.15, type: 'move', x: 0.02, y: 0.01, outside: false },
    ]);
    await r.service.stop();
  });

  it('polls the cursor shape and writes changes only; unknown -> arrow', async () => {
    const r = rig();
    r.env.shape = 'ibeam';
    r.clock.start();
    await r.service.start();
    vi.advanceTimersByTime(100);
    r.env.shape = 'hand';
    vi.advanceTimersByTime(100);
    r.env.shape = null;
    vi.advanceTimersByTime(100);
    r.env.shape = 'arrow';
    vi.advanceTimersByTime(100);
    const shapes = ofType(r.events, 'cursorShape');
    expect(shapes.map((e) => e.shape)).toEqual(['ibeam', 'hand', 'arrow']);
    expect(shapes[1]?.t).toBeGreaterThan(0.1);
    expect(shapes[1]?.t).toBeLessThanOrEqual(0.1 + 0.034);
    await r.service.stop();
  });

  it('tracks the captured window and re-normalizes positions when it moves', async () => {
    const initialRect = { x: 100, y: 100, width: 800, height: 600 };
    const r = rig({ capture: { kind: 'window', hwnd: '4242', initialRect } });
    r.env.windowRect = { ...initialRect };
    r.env.cursor = { x: 500, y: 400 };
    r.clock.start();
    await r.service.start();
    expect(r.header?.capture).toEqual({ kind: 'window', hwnd: '4242', initialRect });
    expect(r.events).toEqual([
      { t: 0, type: 'windowRect', x: 100, y: 100, w: 800, h: 600 },
      { t: 0, type: 'cursorShape', shape: 'arrow' },
      { t: 0, type: 'move', x: 0.5, y: 0.5, outside: false },
    ]);

    // Window moves 400 px right while the cursor stays still.
    vi.advanceTimersByTime(40);
    r.env.windowRect = { x: 500, y: 100, width: 800, height: 600 };
    vi.advanceTimersByTime(40);
    const rects = ofType(r.events, 'windowRect');
    expect(rects).toHaveLength(2);
    expect(rects[1]).toMatchObject({ x: 500, y: 100, w: 800, h: 600 });
    const moves = ofType(r.events, 'move');
    expect(moves.at(-1)).toMatchObject({ x: 0, y: 0.5, outside: false });
    expect(moves.at(-1)?.t).toBe(rects[1]?.t);

    // Later hook positions use the new rect.
    r.hook.mousemove({ x: 900, y: 700 });
    r.env.cursor = { x: 900, y: 700 };
    expect(ofType(r.events, 'move').at(-1)).toMatchObject({ x: 0.5, y: 1, outside: true });

    // Minimized (no rect): nothing is written, the last rect stays in effect.
    r.env.windowRect = null;
    vi.advanceTimersByTime(200);
    expect(ofType(r.events, 'windowRect')).toHaveLength(2);
    await r.service.stop();
  });

  it('fills in moves from the sampler only when the hook is silent', async () => {
    const r = rig();
    r.env.cursor = { x: 0, y: 0 };
    r.clock.start();
    await r.service.start();

    // Hook active: it reports every position; the sampler stays quiet.
    for (let i = 1; i <= 10; i++) {
      vi.advanceTimersByTime(8);
      r.env.cursor = { x: i * 10, y: 0 };
      r.hook.mousemove({ x: i * 10, y: 0 });
    }
    const hookMoves = ofType(r.events, 'move').length;
    expect(hookMoves).toBe(11);

    // Hook silent (e.g. elevated window in front), cursor keeps moving.
    for (let i = 1; i <= 10; i++) {
      r.env.cursor = { x: 100 + i * 10, y: 0 };
      vi.advanceTimersByTime(16);
    }
    const sampled = ofType(r.events, 'move').slice(hookMoves);
    expect(sampled.length).toBeGreaterThan(0);
    expect(sampled.at(-1)).toMatchObject({ x: 0.1, y: 0 });
    // Nothing earlier than 50 ms of silence.
    expect(sampled[0]?.t ?? 0).toBeGreaterThan(0.08 + 0.05);

    // Cursor still: no more moves.
    const count = r.events.length;
    vi.advanceTimersByTime(500);
    expect(ofType(r.events.slice(count), 'move')).toEqual([]);

    const result = await r.service.stop();
    expect(result.polledMoveCount).toBe(sampled.length);
    expect(result.eventCount).toBe(r.events.length);
  });

  it('writes events in non-decreasing time order', async () => {
    const r = rig({ recordKeyboard: true });
    r.env.cursor = { x: 0, y: 0 };
    r.clock.start();
    await r.service.start();
    for (let i = 0; i < 50; i++) {
      vi.advanceTimersByTime(7);
      r.env.cursor = { x: i * 3, y: i };
      if (i % 3 === 0) r.hook.mousemove({ x: i * 3, y: i });
      if (i % 7 === 0) r.env.shape = i % 2 === 0 ? 'hand' : 'ibeam';
      if (i % 11 === 0) r.hook.mousedown({ x: i * 3, y: i, button: 1 });
    }
    const times = r.events.map((e) => e.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    await r.service.stop();
  });

  it('removes the hook and stops polling on stop; stop is idempotent', async () => {
    const r = rig();
    r.clock.start();
    await r.service.start();
    expect(r.installed).toBe(true);
    const first = r.service.stop();
    expect(r.service.stop()).toBe(first);
    await first;
    expect(r.installed).toBe(false);
    expect(r.hookStops).toBe(1);
    const count = r.events.length;
    r.env.shape = 'wait';
    vi.advanceTimersByTime(500);
    expect(r.events).toHaveLength(count);
    await expect(r.service.start()).rejects.toThrow(/once/);
  });

  it('allows only one running service at a time', async () => {
    const a = rig();
    const b = rig();
    await a.service.start();
    await expect(b.service.start()).rejects.toThrow(/already running/);
    await a.service.stop();
    await b.service.start();
    await b.service.stop();
  });

  it('cleans up when the hook cannot be installed', async () => {
    const r = rig();
    r.deps.loadBackend = async () => ({
      start() {
        throw new Error('UIOHOOK_ERROR_SET_WINDOWS_HOOK_EX');
      },
    });
    const service = createInputHookService(
      { clock: r.clock, capture: { kind: 'monitor', rect: MONITOR }, dpiScale: 1, recordKeyboard: false, outPath: 'C:/rec/x.jsonl' },
      r.deps,
    );
    await expect(service.start()).rejects.toThrow(/SET_WINDOWS_HOOK_EX/);
    expect(r.removed).toEqual(['C:/rec/x.jsonl']);
    // The guard is released: another service can start.
    const other = rig();
    await other.service.start();
    await other.service.stop();
  });

  it('reports write errors once and returns them from stop()', async () => {
    const onError = vi.fn();
    const r = rig({ onError });
    r.clock.start();
    await r.service.start();
    r.failWrites(new Error('ENOSPC: no space left on device'));
    vi.advanceTimersByTime(100);
    const result = await r.service.stop();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(result.error).toMatch(/ENOSPC/);
  });

  it('validates its options', () => {
    expect(() => rig({ dpiScale: 0 })).toThrow(RangeError);
    expect(() => rig({ capture: { kind: 'region', rect: { x: 0, y: 0, width: 0, height: 10 } } })).toThrow(RangeError);
    expect(() =>
      rig({ capture: { kind: 'window', hwnd: 'abc', initialRect: { x: 0, y: 0, width: 10, height: 10 } } }),
    ).toThrow(RangeError);
  });

  it('applies dpiScale to hook positions', async () => {
    const r = rig({ dpiScale: 1.5, capture: { kind: 'region', rect: { x: 300, y: 150, width: 1200, height: 600 } } });
    r.clock.start();
    await r.service.start();
    r.hook.mousemove({ x: 600, y: 300 }); // logical -> 900, 450 physical
    expect(ofType(r.events, 'move').at(-1)).toEqual({ t: 0, type: 'move', x: 0.5, y: 0.5, outside: false });
    await r.service.stop();
  });
});
