/**
 * Camera motion in Source_Time (6.9). Build once per edit, then seek without ever advancing
 * the spring, reading the cursor or depending on the previous query. The caller maps Output_Time
 * with TimeMapper first: a speed change stretches the motion, a cut skips over it.
 */
import { captureToSource } from '../coords';
import type { CursorTrack } from '../cursorTrack';
import { clampViewport, type Layout } from '../layout';
import { resolveSpring, type DeepReadonly, type Easing, type ProjectModel, type SpringParams, type ZoomSegment } from '../model';
import {
  classifyTime,
  initialTargetState,
  isChainedWithNext,
  portraitFillScale,
  stepTarget,
  type CameraRegion,
} from './target';
import type { Viewport } from './types';

const HZ = 250; // 4 ms. Index the grid with integers, never t += 0.004.
const TIME_EPS = 1e-9;

export interface CameraVelocity {
  /** Translation in normalized source units and zoom in scale units, per source second. */
  vx: number;
  vy: number;
  vScale: number;
}

export interface CameraTrajectory {
  /** Clamp to the first/last sample beyond the recording. Both queries reject NaN. */
  viewportAt(t: number): Viewport;
  /** Slope of the interpolant, right-sided at knots, zero outside [0, duration). */
  velocityAt(t: number): CameraVelocity;
}

/** Proportional compression, before joining neighboring transitions (8.6). */
export function transitionDurations(segment: Pick<ZoomSegment, 'start' | 'end' | 'enter' | 'exit'>) {
  const { start, end, enter, exit } = segment;
  const duration = end - start;
  if (enter + exit <= duration) return { enter, exit };
  const shortened = duration * (enter / (enter + exit));
  return { enter: shortened, exit: duration - shortened };
}

function ease(curve: Easing, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  switch (curve) {
    case 'linear': return u;
    case 'easeInOut': return u * u * (3 - 2 * u);
    case 'easeOut': return 1 - (1 - u) ** 3;
    case 'spring': {
      // First crest of a damped step, normalized to arrive at rest without exceeding the zoom limits.
      const angle = Math.PI * u;
      const wave = Math.cos(angle) + (5 / Math.PI) * Math.sin(angle);
      return (1 - Math.exp(-5 * u) * wave) / (1 + Math.exp(-5));
    }
  }
}

function mix(a: Viewport, b: Viewport, u: number): Viewport {
  if (u <= 0) return a;
  if (u >= 1) return b;
  return { cx: a.cx + u * (b.cx - a.cx), cy: a.cy + u * (b.cy - a.cy), scale: a.scale + u * (b.scale - a.scale) };
}

// Exact unit-mass spring over a step with constant target: map [position - target, velocity]
// to its value dt seconds later. Handles under-, critically and over-damped custom settings.
function springMatrix({ stiffness: k, damping }: SpringParams, dt: number) {
  const a = damping / 2;
  const d = a * a - k;
  const w = Math.sqrt(Math.abs(d));
  const decay = Math.exp(-a * dt);
  const c = decay * (d < 0 ? Math.cos(w * dt) : Math.cosh(w * dt));
  const s = decay * (w === 0 ? dt : (d < 0 ? Math.sin(w * dt) : Math.sinh(w * dt)) / w);
  return { xx: c + a * s, xv: s, vx: -k * s, vv: c - a * s };
}

function springAxis(x: number, v: number, target: number, m: ReturnType<typeof springMatrix>, preset: boolean) {
  const error = x - target;
  // On a reversal, don't keep drifting away. On a shorter step, stop at the new target even
  // if momentum from the previous one would cross it. Custom springs may intentionally ring.
  if (preset && v * error >= 0) v = 0;
  const next = m.xx * error + m.xv * v;
  if (preset && next * error <= 0) return { x: target, v: 0 };
  return { x: target + next, v: m.vx * error + m.vv * v };
}

type CameraProject = DeepReadonly<Pick<ProjectModel, 'duration' | 'crop' | 'zoomSegments' | 'style'>>;

/**
 * Pass sorted, non-overlapping project segments and a CursorTrack in capture (pre-crop) space.
 * Enter/exit and gap endpoints are extra knots: even an off-grid, fully compressed segment
 * reaches its exact peak and a touching pair never gets an intervening full-frame sample.
 */
export function buildCameraTrajectory(
  project: CameraProject,
  cursor: Pick<CursorTrack, 'positionAt' | 'outsideAt'>,
  layout: DeepReadonly<Layout>,
): CameraTrajectory {
  const { duration, zoomSegments: segments, crop } = project;
  if (!Number.isFinite(duration) || duration < 0) throw new RangeError('Invalid camera duration');
  const { cameraFollow: follow, zoomMode } = project.style;
  const base = portraitFillScale(layout, follow.portraitFill, zoomMode);
  const home = { cx: 0.5, cy: 0.5, scale: base };
  const spring = resolveSpring(follow);
  const fullStep = springMatrix(spring, 1 / HZ);
  const preset = follow.speed !== 'custom';
  const clamp = (view: Viewport) => clampViewport(view, layout, zoomMode);

  // Four doubles per sample (~4.8 MB per ten active minutes). Static idle intervals need
  // just endpoints. Budget an extra tick per span for rounding, plus four phase boundaries.
  const gridSize = base > 1 ? Math.ceil(duration * HZ) : segments.reduce((sum, segment, i) => {
    const end = isChainedWithNext(segments, i) ? segments[i + 1]!.start : segment.end;
    return sum + Math.ceil((end - segment.start) * HZ) + 1;
  }, 0);
  const capacity = gridSize + 4 * segments.length + 2;
  const times = new Float64Array(capacity);
  const xs = new Float64Array(capacity);
  const ys = new Float64Array(capacity);
  const scales = new Float64Array(capacity);
  let count = 0;
  let now = 0;
  let current = home;

  function record(t: number, view: Viewport): void {
    current = clamp(view);
    now = t;
    times[count] = t;
    xs[count] = current.cx;
    ys[count] = current.cy;
    scales[count] = current.scale;
    count++;
  }

  // Merge the regular grid with phase boundaries. Never integrate a whole 4 ms across a knot.
  function through(end: number, sample: (t: number, dt: number) => Viewport): void {
    end = Math.min(end, duration);
    for (let i = Math.floor(now * HZ) + 1; i / HZ < end - TIME_EPS; i++) {
      const t = i / HZ;
      if (t - now > TIME_EPS) record(t, sample(t, t - now));
    }
    if (end > now) record(end, sample(end, end - now));
  }

  let state = initialTargetState();
  function aim(t: number, region: CameraRegion): Viewport {
    const point = captureToSource(cursor.positionAt(t), crop);
    const step = stepTarget(state, {
      t, region, currentViewport: current, follow, layout, zoomMode, portraitFillScale: base,
      cursor: { ...point, outside: point.outside || cursor.outsideAt(t) },
    });
    state = step.state;
    return step.target;
  }

  // Follow a moving aim during entry too. Ease the visible camera towards this moving spring,
  // not towards raw target jumps (e.g. when the cursor just crossed the dead zone).
  function tracker(initial: Viewport) {
    let view = initial;
    let vx = 0;
    let vy = 0;
    return (target: Viewport, dt: number): Viewport => {
      const matrix = Math.abs(dt - 1 / HZ) < 1e-12 ? fullStep : springMatrix(spring, dt);
      const x = springAxis(view.cx, vx, target.cx, matrix, preset);
      const y = springAxis(view.cy, vy, target.cy, matrix, preset);
      view = clamp({ cx: x.x, cy: y.x, scale: target.scale });
      vx = view.cx === x.x ? x.v : 0;
      vy = view.cy === y.x ? y.v : 0;
      return view;
    };
  }

  function idleUntil(end: number): void {
    if (base === 1) {
      state = initialTargetState();
      // A constant interval is exactly represented by its two endpoints.
      if (end > now) record(end, home);
    } else {
      const followX = tracker(current);
      through(end, (t, dt) => followX(aim(t, { kind: 'idle' }), dt));
    }
  }

  record(0, home);
  idleUntil(segments[0]?.start ?? duration);
  for (const [index, segment] of segments.entries()) {
    const { enter, exit } = transitionDurations(segment);
    const enterEnd = segment.start + enter;
    // A compressed segment has one shared apex; avoid an ulp-sized false hold and speed spike.
    const exitStart = segment.end - exit > enterEnd + TIME_EPS ? segment.end - exit : enterEnd;
    const from = current;
    const start = now;

    // For a chain the preceding exit was deferred. Its exit, the gap (possibly zero) and
    // this entry form ONE glide, using the incoming easing, to the incoming entry aim.
    const region = classifyTime(segment.start, segments);
    const entry = aim(segment.start, region);
    const followAim = tracker(entry);
    const move = (t: number, dt: number) =>
      segment.focusMode === 'fixed' ? entry : followAim(aim(t, region), dt);
    const glide = (t: number, to: Viewport) =>
      mix(from, to, ease(segment.easing, (t - start) / (enterEnd - start)));
    const previous = segments[index - 1];
    if (previous && start < segment.start) {
      // Pre-aim the bridge at the next entry, rather than chasing unrelated cursor moves in the gap.
      through(previous.end, (t) => glide(t, entry));
      through(segment.start, (t) => glide(t, entry));
    }
    through(enterEnd, (t, dt) => glide(t, move(t, dt)));
    through(exitStart, move);

    if (!isChainedWithNext(segments, index)) {
      const last = current;
      through(segment.end, (t) => mix(last, home, ease(segment.easing, (t - exitStart) / (segment.end - exitStart))));
      idleUntil(segments[index + 1]?.start ?? duration);
    }
  }

  return sampledTrajectory(times, xs, ys, scales, count);
}

// Keep only the samples. No query has access to the project, cursor or mutable solver state.
function sampledTrajectory(
  times: Float64Array,
  xs: Float64Array,
  ys: Float64Array,
  scales: Float64Array,
  count: number,
): CameraTrajectory {
  function indexAt(t: number): number {
    if (Number.isNaN(t)) throw new RangeError('Source_Time must not be NaN');
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (times[mid]! <= t) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }

  const at = (i: number): Viewport => ({ cx: xs[i]!, cy: ys[i]!, scale: scales[i]! });
  return Object.freeze({
    viewportAt(t: number): Viewport {
      const i = indexAt(t);
      if (i + 1 === count || t <= times[i]!) return at(i);
      // Both bounds are convex constraints in (center, scale): half-window is proportional
      // to 1/scale. Interpolating two clamped samples therefore remains within bounds.
      return mix(at(i), at(i + 1), (t - times[i]!) / (times[i + 1]! - times[i]!));
    },
    velocityAt(t: number): CameraVelocity {
      const i = indexAt(t);
      if (t < 0 || i + 1 === count) return { vx: 0, vy: 0, vScale: 0 };
      const dt = times[i + 1]! - times[i]!;
      return {
        vx: (xs[i + 1]! - xs[i]!) / dt,
        vy: (ys[i + 1]! - ys[i]!) / dt,
        vScale: (scales[i + 1]! - scales[i]!) / dt,
      };
    },
  });
}
