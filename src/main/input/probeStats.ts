/**
 * Summary statistics for an Input_Event_Log, used by the developer probe
 * (hook.probe.test.ts) to check a recording on real hardware. Pure.
 */
import type { CursorShape, InputEvent } from '../../domain/input/events';

export interface EventLogStats {
  readonly total: number;
  readonly byType: Readonly<Record<InputEvent['type'], number>>;
  readonly firstT: number | null;
  readonly lastT: number | null;
  /** Moves per second over the whole log span. */
  readonly overallMoveRateHz: number;
  /**
   * Move rate while the mouse is moving: 1 / median interval between consecutive moves, counting
   * only intervals shorter than `burstGapS` (longer ones are pauses in the motion).
   */
  readonly activeMoveRateHz: number;
  /** Longest interval between consecutive moves inside a burst, seconds. */
  readonly maxActiveMoveGapS: number;
  readonly buttons: Readonly<Record<string, number>>;
  readonly wheel: { readonly dx: number; readonly dy: number; readonly events: number };
  /** Distinct shapes in order of first appearance. */
  readonly shapes: readonly CursorShape[];
  readonly keyCodes: readonly string[];
  readonly outsideEvents: number;
}

export function summarizeEvents(events: readonly InputEvent[], burstGapS = 0.1): EventLogStats {
  const byType: Record<InputEvent['type'], number> = {
    move: 0,
    down: 0,
    up: 0,
    wheel: 0,
    cursorShape: 0,
    key: 0,
    windowRect: 0,
  };
  const buttons: Record<string, number> = {};
  const shapes: CursorShape[] = [];
  const keyCodes: string[] = [];
  const wheel = { dx: 0, dy: 0, events: 0 };
  const intervals: number[] = [];
  let lastMoveT: number | null = null;
  let outsideEvents = 0;

  for (const e of events) {
    byType[e.type]++;
    if ('outside' in e && e.outside) outsideEvents++;
    switch (e.type) {
      case 'move':
        if (lastMoveT !== null && e.t - lastMoveT < burstGapS) intervals.push(e.t - lastMoveT);
        lastMoveT = e.t;
        break;
      case 'down':
      case 'up': {
        const key = `${e.button}:${e.type}`;
        buttons[key] = (buttons[key] ?? 0) + 1;
        break;
      }
      case 'wheel':
        wheel.dx += e.dx;
        wheel.dy += e.dy;
        wheel.events++;
        break;
      case 'cursorShape':
        if (!shapes.includes(e.shape)) shapes.push(e.shape);
        break;
      case 'key':
        if (!keyCodes.includes(e.code)) keyCodes.push(e.code);
        break;
      case 'windowRect':
        break;
    }
  }

  const firstT = events[0]?.t ?? null;
  const lastT = events[events.length - 1]?.t ?? null;
  const span = firstT !== null && lastT !== null ? lastT - firstT : 0;
  const median = medianOf(intervals);
  return {
    total: events.length,
    byType,
    firstT,
    lastT,
    overallMoveRateHz: span > 0 ? byType.move / span : 0,
    activeMoveRateHz: median > 0 ? 1 / median : 0,
    maxActiveMoveGapS: intervals.length > 0 ? Math.max(...intervals) : 0,
    buttons,
    wheel,
    shapes,
    keyCodes,
    outsideEvents,
  };
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}
