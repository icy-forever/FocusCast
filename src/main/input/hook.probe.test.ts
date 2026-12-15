/**
 * Developer probe: runs the real InputHookService on this machine against synthetic input and
 * prints statistics. Skipped unless FOCUSCAST_INPUT_PROBE=1 (Windows only):
 *
 *   $env:FOCUSCAST_INPUT_PROBE='1'; npx vitest run src/main/input/hook.probe.test.ts
 *
 * It opens a small always-on-top Electron window (__probe__/target.cjs) with one zone per cursor
 * shape and a text area, and drives the real cursor with SendInput (__probe__/synth.cjs): moves
 * at 125 Hz and 500 Hz, a hover over each zone, left and right clicks and wheel notches inside
 * the probe window, Ctrl+F24 (a key no application uses), and a move to the bottom-right pixel
 * of the primary monitor for the DPI check. Clicks and keys only go to the probe window. The
 * cursor is put back where it was at the end. Moving the real mouse during the run adds events.
 *
 * Set FOCUSCAST_INPUT_PROBE_KEEP=1 to keep the generated events.jsonl files.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Point, Rect } from '../../domain/coords';
import {
  getCursorPosPhysical,
  getWindowCaptureRect,
  getWindowDpi,
  getWindowFrameRect,
  monitorForWindow,
} from '../native/win32';
import { createRecordingClock } from '../recording/clock';
import { parseEventLog } from './eventLog';
import { createInputHookService } from './hook';
import { summarizeEvents } from './probeStats';

const ENABLED = process.env['FOCUSCAST_INPUT_PROBE'] === '1' && process.platform === 'win32';
const KEEP = process.env['FOCUSCAST_INPUT_PROBE_KEEP'] === '1';
const requireHere = createRequire(import.meta.url);
const PROBE_DIR = fileURLToPath(new URL('./__probe__/', import.meta.url));

type Zone = 'arrow' | 'ibeam' | 'hand' | 'resize' | 'wait';
interface TargetInfo {
  hwnd: string;
  contentPhysical: Rect;
  scaleFactor: number;
  primary: { boundsDip: Rect; boundsPhysical: Rect; scaleFactor: number };
  zones: Record<Zone, Rect>;
  text: Rect;
}
type Step = Record<string, unknown> & { op: string };

const center = (r: Rect): Point => ({ x: r.x + Math.floor(r.width / 2), y: r.y + Math.floor(r.height / 2) });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function startTarget() {
  const electronPath = requireHere('electron') as string;
  const env = { ...process.env };
  delete env['ELECTRON_RUN_AS_NODE'];
  // Electron's main process ignores piped stdin on Windows, so talk over a Node IPC channel.
  const child = spawn(electronPath, [join(PROBE_DIR, 'target.cjs')], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const waiting = new Map<string, (message: Record<string, unknown>) => void>();
  child.on('message', (raw) => {
    const message = raw as Record<string, unknown>;
    const resolve = waiting.get(String(message['type']));
    if (resolve) {
      waiting.delete(String(message['type']));
      resolve(message);
    }
  });
  return {
    next<T>(type: string, timeoutMs = 20_000): Promise<T> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`probe window: no "${type}" message`)), timeoutMs);
        waiting.set(type, (m) => {
          clearTimeout(timer);
          resolve(m as T);
        });
      });
    },
    send(command: Record<string, unknown>) {
      child.send(command);
    },
    async quit() {
      if (child.connected) child.send({ cmd: 'quit' });
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), wait(5000)]);
      if (child.exitCode === null) child.kill();
    },
  };
}

function runSynth(steps: Step[], keepCursor = true): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const args = [join(PROBE_DIR, 'synth.cjs'), JSON.stringify(steps), ...(keepCursor ? ['keep'] : [])];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const output: Record<string, unknown>[] = [];
    let stderr = '';
    createInterface({ input: child.stdout }).on('line', (line) => output.push(JSON.parse(line) as Record<string, unknown>));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(output) : reject(new Error(`synth exited ${code}: ${stderr}`))));
  });
}

const near = (a: number, b: number, tolerance = 1) => Math.abs(a - b) <= tolerance;
/** Electron reports content bounds in whole DIP, so its physical size can be off by up to 2 px. */
const nearRect = (a: Rect | null | undefined, b: Rect | null | undefined) =>
  !!a && !!b && near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width, 2) && near(a.height, b.height, 2);

describe.runIf(ENABLED)('input hook probe (real hardware)', () => {
  it('records synthetic input on this machine', { timeout: 120_000 }, async () => {
    const { uIOhook } = await import('uiohook-napi');
    const dir = await mkdtemp(join(tmpdir(), 'focuscast-input-probe-'));
    const original = getCursorPosPhysical();
    const target = startTarget();
    const report: Record<string, unknown> = { logDir: KEEP ? dir : '(deleted)' };

    // Raw tap on the same process-wide hook, for the DPI check and the latency measurement.
    const raw: { type: string; x: number; y: number; hr: bigint }[] = [];
    const tap = (type: string) => (e: { x: number; y: number }) => raw.push({ type, x: e.x, y: e.y, hr: process.hrtime.bigint() });
    const tapMove = tap('move');
    const tapDown = tap('down');
    uIOhook.on('mousemove', tapMove);
    uIOhook.on('mousedown', tapDown);

    try {
      const info = await target.next<TargetInfo>('ready');
      // Exact physical bounds from GetMonitorInfo. Electron's dipToScreenRect can be 1 px off at
      // 150% (1707 DIP -> 2561 px for a 2560 px monitor); see displayPhysicalBounds in sources.ts.
      const monitor = monitorForWindow(info.hwnd);
      expect(monitor?.primary).toBe(true);
      const primary = monitor?.rect ?? info.primary.boundsPhysical;
      const { zones, text } = info;
      report['display'] = { primary: info.primary, monitorInfoRect: monitor?.rect, windowScaleFactor: info.scaleFactor };

      // ---- Phase A: monitor capture of the primary display, keyboard on ----------------------
      const pathA = join(dir, 'monitor.jsonl');
      const clockA = createRecordingClock();
      clockA.start();
      const serviceA = createInputHookService({
        clock: clockA,
        capture: { kind: 'monitor', rect: primary },
        dpiScale: 1,
        recordKeyboard: true,
        outPath: pathA,
      });
      await serviceA.start();

      const inset = (r: Rect, d: number): [Point, Point] => [
        { x: r.x + d, y: r.y + d },
        { x: r.x + r.width - d, y: r.y + r.height - d },
      ];
      const [from125, to125] = inset(text, 20);
      const [to500, from500] = inset(text, 40);
      const corner = { x: primary.x + primary.width - 1, y: primary.y + primary.height - 1 };
      const marks = await runSynth([
        { op: 'move', ...center(text) },
        { op: 'sleep', ms: 100 },
        { op: 'mark', label: 'path125' },
        { op: 'path', from: from125, to: to125, ms: 800, hz: 125 },
        { op: 'mark', label: 'path500' },
        { op: 'path', from: from500, to: to500, ms: 400, hz: 500 },
        { op: 'mark', label: 'pathEnd' },
        ...(['arrow', 'ibeam', 'hand', 'resize', 'wait'] as const).flatMap((name): Step[] => [
          { op: 'move', ...center(zones[name]) },
          { op: 'sleep', ms: 250 },
        ]),
        { op: 'move', ...center(text) },
        { op: 'sleep', ms: 60 },
        { op: 'mark', label: 'leftDown' },
        { op: 'down', button: 'left' },
        { op: 'sleep', ms: 60 },
        { op: 'up', button: 'left' },
        { op: 'sleep', ms: 100 },
        { op: 'down', button: 'right' },
        { op: 'sleep', ms: 60 },
        { op: 'up', button: 'right' },
        { op: 'sleep', ms: 100 },
        { op: 'wheel', delta: -120 },
        { op: 'sleep', ms: 30 },
        { op: 'wheel', delta: -120 },
        { op: 'sleep', ms: 30 },
        { op: 'wheel', delta: 120, horizontal: true },
        { op: 'sleep', ms: 50 },
        { op: 'key', vk: 0xa2 }, // VK_LCONTROL
        { op: 'key', vk: 0x87 }, // VK_F24
        { op: 'sleep', ms: 30 },
        { op: 'key', vk: 0x87, up: true },
        { op: 'key', vk: 0xa2, up: true },
        { op: 'sleep', ms: 50 },
        { op: 'move', ...corner },
        { op: 'sleep', ms: 150 },
        { op: 'mark', label: 'corner' },
      ]);
      await wait(150);

      // DPI check while the cursor sits on the bottom-right pixel.
      target.send({ cmd: 'cursor' });
      const electronCursor = await target.next<{ dip: Point; physical: Point }>('cursor');
      const physicalCursor = getCursorPosPhysical();
      const lastRawMove = raw.filter((e) => e.type === 'move').at(-1);
      report['dpi'] = {
        target: corner,
        hookRaw: lastRawMove && { x: lastRawMove.x, y: lastRawMove.y },
        getPhysicalCursorPos: physicalCursor,
        electronDip: electronCursor.dip,
        electronDipTimesScale: {
          x: electronCursor.dip.x * info.primary.scaleFactor,
          y: electronCursor.dip.y * info.primary.scaleFactor,
        },
        electronDipToScreenPoint: electronCursor.physical,
        logicalSize: { width: info.primary.boundsDip.width, height: info.primary.boundsDip.height },
      };

      // Hook -> JS latency of the synthetic left click.
      const downMark = marks.find((m) => m['mark'] === 'leftDown');
      const firstDown = raw.find((e) => e.type === 'down' && downMark && e.hr > BigInt(String(downMark['hr'])));
      if (downMark && firstDown) {
        report['clickLatencyMs'] = Number(firstDown.hr - BigInt(String(downMark['hr']))) / 1e6;
      }

      const resultA = await serviceA.stop();
      clockA.stop();
      const logA = parseEventLog(await readFile(pathA, 'utf8'));
      const statsA = summarizeEvents(logA.events);
      const markTime = (label: string) => {
        const m = marks.find((x) => x['mark'] === label);
        return m ? clockA.toSourceTime(BigInt(String(m['hr']))) : null;
      };
      const rateBetween = (a: string, b: string) => {
        const ta = markTime(a);
        const tb = markTime(b);
        if (ta === null || tb === null) return null;
        const moves = logA.events.filter((e) => e.type === 'move' && e.t > ta && e.t <= tb);
        return { moves: moves.length, seconds: tb - ta, hz: moves.length / (tb - ta) };
      };
      report['monitor'] = {
        result: resultA,
        parseErrors: logA.errors,
        truncated: logA.truncated,
        stats: statsA,
        synthetic125Hz: rateBetween('path125', 'path500'),
        synthetic500Hz: rateBetween('path500', 'pathEnd'),
      };

      // ---- Phase B: window capture of the probe window, keyboard off -------------------------
      const hwnd = info.hwnd;
      const clientRect = getWindowCaptureRect(hwnd);
      const frameRect = getWindowFrameRect(hwnd);
      expect(clientRect).not.toBeNull();
      const pathB = join(dir, 'window.jsonl');
      const clockB = createRecordingClock();
      clockB.start();
      const serviceB = createInputHookService({
        clock: clockB,
        capture: { kind: 'window', hwnd, initialRect: clientRect as Rect },
        dpiScale: 1,
        recordKeyboard: false,
        outPath: pathB,
      });
      await serviceB.start();
      await runSynth([{ op: 'move', ...center(text) }, { op: 'sleep', ms: 100 }]);
      target.send({ cmd: 'move', dx: 120, dy: 60 });
      const moved = await target.next<TargetInfo>('moved');
      await wait(200);
      await runSynth([{ op: 'path', from: center(moved.text), to: { x: moved.text.x + 60, y: moved.text.y + 30 }, ms: 240, hz: 125 }]);
      await wait(100);
      const resultB = await serviceB.stop();
      const logB = parseEventLog(await readFile(pathB, 'utf8'));
      const rects = logB.events.filter((e) => e.type === 'windowRect');
      const lastRect = rects.at(-1);
      report['window'] = {
        result: resultB,
        parseErrors: logB.errors,
        dpi: getWindowDpi(hwnd),
        clientRect,
        frameRect,
        electronContentPhysical: info.contentPhysical,
        afterMove: { electronContentPhysical: moved.contentPhysical, windowRectEvents: rects },
        stats: summarizeEvents(logB.events),
      };

      console.log(`[input probe]\n${JSON.stringify(report, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2)}`);

      // ---- Checks ---------------------------------------------------------------------------
      expect(logA.errors).toEqual([]);
      expect(logB.errors).toEqual([]);
      expect(logA.header?.keyboard).toBe(true);
      expect(statsA.activeMoveRateHz).toBeGreaterThanOrEqual(60);
      // A person using the mouse at the same time can disturb the following, hence soft checks.
      // 100 moves were injected at 125 Hz and 200 at 500 Hz; the hook must keep (almost) all.
      expect.soft(rateBetween('path125', 'path500')?.moves ?? 0).toBeGreaterThanOrEqual(95);
      expect.soft(rateBetween('path500', 'pathEnd')?.moves ?? 0).toBeGreaterThanOrEqual(190);
      expect.soft(statsA.buttons).toMatchObject({ 'left:down': 1, 'left:up': 1, 'right:down': 1, 'right:up': 1 });
      expect.soft(statsA.wheel).toMatchObject({ dx: 1, dy: 2 });
      expect.soft(statsA.keyCodes).toEqual(expect.arrayContaining(['ControlLeft', 'F24']));
      expect.soft(statsA.shapes).toEqual(expect.arrayContaining(['arrow', 'ibeam', 'hand', 'resize', 'wait']));
      expect.soft(lastRawMove).toMatchObject(corner);
      expect.soft(physicalCursor).toEqual(corner);
      expect.soft(near(electronCursor.physical.x, corner.x) && near(electronCursor.physical.y, corner.y)).toBe(true);
      expect.soft(nearRect(clientRect, info.contentPhysical)).toBe(true);
      expect.soft(nearRect(lastRect && { x: lastRect.x, y: lastRect.y, width: lastRect.w, height: lastRect.h }, moved.contentPhysical)).toBe(true);
    } finally {
      uIOhook.off('mousemove', tapMove);
      uIOhook.off('mousedown', tapDown);
      if (original) await runSynth([{ op: 'move', ...original }]).catch(() => undefined);
      await target.quit();
      if (!KEEP) await rm(dir, { recursive: true, force: true });
    }
  });
});
