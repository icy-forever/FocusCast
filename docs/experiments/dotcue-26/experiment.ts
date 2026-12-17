import { clicksFromEvents, regenerateAutoZoom } from '../../../src/domain/autoZoom';
import { buildCameraTrajectory } from '../../../src/domain/camera/trajectory';
import { IDENTITY_VIEWPORT, type Viewport } from '../../../src/domain/camera/types';
import { buildCursorTrack } from '../../../src/domain/cursorTrack';
import type { InputEvent } from '../../../src/domain/input/events';
import { clampViewport, computeLayout, visibleSourceRect, type Point } from '../../../src/domain/layout';
import { createDefaultStyle, type ZoomSegment } from '../../../src/domain/model';
import { createTimeMapper } from '../../../src/domain/timeMapper';
import { boundaries, crop, duration, edits, events, frameSize, goals, operations, tasks, type Boundary, type Operation, type Task } from './fixture';

const style = createDefaultStyle();
const layout = computeLayout({ aspect: style.aspect, sourceFrame: frameSize, frame: style.frame, crop }, 720);
export const time = createTimeMapper(duration, edits.cuts, edits.speeds);
const ease = (u: number) => { const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t); };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

const menuRadius = 0.035;
interface Located extends Operation { output: number }
export type MapResult = { state: 'ready' | 'empty' | 'uncertain'; entries: Located[] };

function location(ops: readonly Operation[], t: number): Located[] {
  return ops.flatMap(op => {
    const output = time.toOutput(op.t);
    return op.t <= t && output !== null ? [{ ...op, output }] : [];
  });
}
function epochAt(t: number, cues: readonly Boundary[]): Boundary | undefined {
  return cues.findLast(b => b.t <= t);
}

/**
 * Prove continuity or hide the entire layer. Surface IDs are fixture hints, not inferred from HWND,
 * coordinates, a wheel pause, screenshots, focus or keystrokes. Even a stable same ID after a
 * boundary starts a new epoch. A wheel/geometry event is an independent veto, not proof of a switch.
 */
export function locate(p: Point, t: number, cues: readonly Boundary[] = boundaries,
  log: readonly InputEvent[] = events, ops: readonly Operation[] = operations): MapResult {
  const epoch = epochAt(t, cues);
  if (!epoch?.surface || time.toOutput(t) === null ||
    log.some(e => e.t > epoch.t && e.t <= t && (e.type === 'wheel' || e.type === 'windowRect'))) {
    return { state: 'uncertain', entries: [] };
  }
  const entries = location(ops, t)
    .filter(op => op.t >= epoch.t && distance(p, op) <= menuRadius)
    .sort((a, b) => a.output - b.output || a.t - b.t);
  return { state: entries.length ? 'ready' : 'empty', entries };
}

/** A deliberately unsafe negative control: matches screen position but not content/epoch. */
function naiveMap(task: Task) {
  return location(operations, task.at).filter(op => distance(op, task.point) <= menuRadius).at(-1)?.id ?? null;
}
export function compareMap(task: Task) {
  const result = locate(task.point, task.at);
  // The task supplies an occurrence in a spatial group. Resolving that displayed time is a
  // deliberate action, not a guessed nearest match. The harness knows the target ID only to
  // score the task (and simulate the viewer inspecting a timeline preview AFTER each seek).
  const pick = result.entries.find(x => x.id === task.expected);
  const timeline = location(operations, task.at).reverse().slice(0, 6);
  const index = timeline.findIndex(x => x.id === task.expected);
  const timelineSeeks = index === -1 ? timeline.length : index + 1;
  const stale = naiveMap(task);
  return { ...task, mapState: result.state, mapCandidates: result.entries.map(x => x.id),
    mapOutput: pick?.output ?? null, roundTripError: pick ? Math.abs(time.toSource(pick.output) - pick.t) : null,
    mapSteps: 1 + (result.entries.length ? 1 : 0) + (result.entries.length > 1 ? 1 : 0),
    timelineSeeks, timelineTarget: index === -1 ? null : timeline[index]!.output,
    naiveLatest: stale, naiveWrong: stale !== null && stale !== task.expected };
}

const manual: Readonly<ZoomSegment> = Object.freeze({
  id: 'manual-hold', start: 11.35, end: 12.8, scale: 1.8, focusMode: 'fixed',
  focus: { x: .36, y: .67 }, enter: .24, exit: .36, easing: 'easeInOut', origin: 'manual',
});
export const original = () => IDENTITY_VIEWPORT;
export function buildCurrent() {
  const zoomSegments = regenerateAutoZoom([manual], clicksFromEvents(events), style.autoZoom, duration);
  const cursor = buildCursorTrack(events, { duration, smoothing: style.cursor.smoothing, frameSize });
  return { zoomSegments, view: buildCameraTrajectory({ duration, crop, style, zoomSegments }, cursor, layout).viewportAt };
}

type Shot = Readonly<{ start: number; first: number; last: number; end: number; aim: Viewport }>;
export function buildCandidate(baseline: ReturnType<typeof buildCurrent>, cues: readonly Boundary[] = boundaries, log: readonly InputEvent[] = events) {
  const shots: Shot[] = [];
  // Retain user-selected clips verbatim including camera motion into/out of the clip. Here a
  // complete protected epoch is a conservative fallback, not a new edit or persisted value.
  const protectedEpochs = new Set(cues.filter((b, i) =>
    b.t < manual.end && (cues[i + 1]?.t ?? duration) > manual.start));
  cues.forEach((b, i) => {
    if (!b.surface || protectedEpochs.has(b)) return;
    const stop = cues[i + 1]?.t ?? duration;
    // Geometry alone cannot distinguish a window switch; it can invalidate stability.
    const boundary = log.find(e => e.t > b.t && e.t < stop &&
      (e.type === 'windowRect' || e.type === 'wheel'));
    const until = boundary?.t ?? stop;
    const inside = log.filter(e => e.t >= b.t && e.t < until && !time.isCut(e.t));
    const groups: { first: number; last: number; pts: Point[] }[] = [];
    let held: { first: number; last: number; pts: Point[] } | undefined;
    for (const e of inside) {
      if (e.type === 'down' && e.button === 'left' && !e.outside) {
        const last = groups.at(-1);
        if (!last || e.t - last.last > 1.0) {
          held = { first: e.t, last: e.t, pts: [e] };
          groups.push(held);
        } else {
          held = last;
          last.pts.push(e); last.last = e.t;
        }
      } else if ((e.type === 'up' || e.type === 'move') && held && !e.outside) {
        // Bounding box only spans a genuine held trajectory; mouse moves after release do not chase.
        held.pts.push(e); held.last = e.t;
        if (e.type === 'up' && e.button === 'left') held = undefined;
      } else if (e.type === 'key' && e.action === 'down') {
        // Key events are optional and do not prove a text field, actual text or focus semantics.
        const prev = groups.at(-1);
        if (prev && e.t - prev.last <= 0.7) prev.last = e.t;
      }
    }
    groups.forEach((g, j) => {
      const xmin = Math.min(...g.pts.map(p => p.x)), xmax = Math.max(...g.pts.map(p => p.x));
      const ymin = Math.min(...g.pts.map(p => p.y)), ymax = Math.max(...g.pts.map(p => p.y));
      const next = groups[j + 1]?.first ?? Infinity;
      const previousEnd = shots.at(-1)?.end ?? 0;
      const sceneHasCut = b.cause === 'switch';
      const start = Math.max(b.t + (sceneHasCut ? 0.3 : 0), g.first - .38, previousEnd);
      const end = Math.min(until, Math.max(g.last + .66, g.first + .52), next - .36);
      if (end - start < .32) return; // too close to a cut/boundary: stay wide instead of guessing
      const scale = Math.min(2.0, 1 / Math.max(xmax - xmin + .20, ymax - ymin + .20));
      const aim = clampViewport({ cx: (xmin + xmax) / 2, cy: (ymin + ymax) / 2, scale },
        layout, style.zoomMode);
      shots.push({ start, first: g.first, last: g.last, end, aim });
    });
  });
  function view(t: number): Viewport {
    if (!cues.length || (t >= manual.start && t <= manual.end)) return baseline.view(t);
    const cue = epochAt(t, cues);
    // Keep both the baseline/manual and precomputed route for immediate A/B and stateless undo.
    if (cue && protectedEpochs.has(cue)) {
      // Do not let the baseline's auto segment bleeding from the previous scene skip the reset.
      const v = baseline.view(t);
      const u = ease((t - cue.t - .30) / .45);
      return { cx: .5 + (v.cx - .5) * u, cy: .5 + (v.cy - .5) * u, scale: 1 + (v.scale - 1) * u };
    }
    const shot = shots.find(s => t >= s.start && t < s.end);
    if (!shot) return IDENTITY_VIEWPORT;
    const u = Math.min(ease((t - shot.start) / .22), 1 - ease((t - shot.end + .32) / .32));
    return {
      cx: .5 + (shot.aim.cx - .5) * u, cy: .5 + (shot.aim.cy - .5) * u,
      scale: 1 + (shot.aim.scale - 1) * u,
    };
  }
  return { view, shots, protectedEpochCount: protectedEpochs.size };
}

export function measure(view: (t: number) => Viewport) {
  const framesPerSecond = 60;
  let spuriousTransitions = 0, spuriousFrames = 0, wasSpurious = false, old = view(0);
  const byGoal = goals.map(g => ({ id: g.id, missed: 0, frames: 0, framedZoom: 0, maxDrift: 0, from: g.from, to: g.to,
    reference: view(g.from), driftLimit: g.maxDrift }));
  const sampled: Viewport[] = [];
  for (let i = 0; i < duration * framesPerSecond; i++) {
    const t = i / framesPerSecond;
    const v = view(t);
    const r = visibleSourceRect(v, layout, style.zoomMode);
    sampled.push(v);
    for (let g = 0; g < goals.length; g++) {
      const a = goals[g]!, b = byGoal[g]!;
      if (t < a.from - 1e-9 || t > a.to + 1e-9) continue;
      b.frames++;
      if (a.points.some(p => p.x < r.x || p.x > r.x + r.w || p.y < r.y || p.y > r.y + r.h)) b.missed++;
      else if (v.scale >= 1.20) b.framedZoom++;
      b.maxDrift = Math.max(b.maxDrift, Math.hypot(v.cx - b.reference.cx, v.cy - b.reference.cy));
    }
    // Compare only 1.15s of known scroll/recovery: intentional push/pull elsewhere is not a fault.
    const moving = Math.abs(v.scale - old.scale) > .004 || Math.hypot(v.cx - old.cx, v.cy - old.cy) > .002;
    const spurious = moving && t >= 5.15 && t < 6.3;
    if (spurious) { spuriousFrames++; if (!wasSpurious) spuriousTransitions++; }
    wasSpurious = spurious; old = v;
  }
  const repairs = byGoal.filter(b => b.missed >= 2 || (b.driftLimit !== undefined && b.maxDrift > b.driftLimit))
    .map(b => b.id);
  return { byGoal, repairs, spuriousTransitions, spuriousFrames, sampled };
}

export function evidence() {
  const current = buildCurrent(), candidate = buildCandidate(current), map = tasks.map(compareMap);
  const variants = [
    { id: 'original', ...measure(original) },
    { id: 'current', ...measure(current.view) },
    { id: 'candidate', ...measure(candidate.view) },
  ];
  return { duration, boundaries, operations, edits, map, variants, pieces: time.pieces(),
    projection: { width: layout.contentRect.w / layout.canvas.width, height: layout.contentRect.h / layout.canvas.height },
    currentSegments: current.zoomSegments, candidateShots: candidate.shots, candidateProtectedEpochs: candidate.protectedEpochCount };
}
