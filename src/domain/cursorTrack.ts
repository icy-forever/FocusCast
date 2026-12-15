/**
 * Smoothed cursor track (task 6.6, Requirements 11.2 and 11.3).
 *
 * Built once from the input event log, then queried per frame. Every query is a pure lookup into
 * precomputed samples, so results never depend on query order (needed by the camera, 7.9).
 *
 * Pipeline:
 *   1. Raw path. Pointer events (move/down/up/wheel) sorted by time (stable) form a polyline.
 *      A gap longer than HOLD_GAP between two samples at different positions means the cursor
 *      sat still, so the path holds the old position and only moves during the last HOLD_RAMP
 *      before the new sample. Before the first sample and after the last, the path holds.
 *   2. Smoothing 0 returns the raw path exactly (11.2).
 *   3. Smoothing > 0 resamples the raw path every GRID_STEP and applies a zero-phase Gaussian:
 *      BOX_PASSES passes of an extended box filter (Gwosdek et al., 2011), whose variance equals
 *      sigma^2 exactly. The kernel is symmetric, so the track has no lag. Each pass is O(n).
 *      The filter is linear and acts on time only, so filtering x and y separately is isotropic
 *      in pixels whatever the frame's aspect; frameSize only sets the pixel tolerances.
 *   4. Click pins (11.3). A pin runs from a mouse-down until the button is released or the raw
 *      cursor starts moving, whichever comes first; presses at the same resting position (a
 *      double click) share one pin. The final track equals the click position on the whole pin,
 *      so a press-and-hold never drifts.
 *   5. Pins with a duration are walls. The raw path between two walls is smoothed on its own,
 *      as if the cursor rested on the walls' click points before and after, so the smoothed path
 *      neither carries approach lag past a click nor drifts back after a release.
 *   6. Each segment is then corrected with cubic Hermite bumps. At a wall the bump matches the
 *      click position and cancels the smoothed velocity, so the cursor eases into the target and
 *      eases out of it. A click on a moving cursor (zero-length pin) only gets a position bump
 *      and keeps the smoothed velocity. A bump fades to zero offset and zero slope over
 *      CORRECTION_WINDOW_SIGMAS * sigma, clipped at the neighbouring constraints, so bumps never
 *      disturb each other and every constraint holds exactly, even for clicks 80 ms apart.
 *   7. The final samples include the exact pin boundaries and click times, so positionAt(click.t)
 *      returns the click position up to float error. Lookup is binary search + linear
 *      interpolation.
 *
 * Smoothing to sigma (SMOOTHING_SIGMA_MAX * (s / 100) ^ SMOOTHING_EXPONENT):
 *   s = 10 -> 7.9 ms, 30 -> 41 ms (subtle, removes hand tremor), 60 -> 116 ms (default; small
 *   zig-zags gone), 80 -> 179 ms, 100 -> 250 ms (very floaty).
 *
 * Limitation: if several pointer events share the exact same timestamp, the last one in log order
 * defines the position at that instant, so an earlier click at that same instant can be missed.
 */
import type { InputEvent, MouseButton } from './input/events';

export interface CursorPoint {
  x: number;
  y: number;
}

export interface CursorVelocity {
  vx: number;
  vy: number;
}

export interface CursorClick {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly button: MouseButton;
}

export interface CursorTrack {
  /** Smoothed position, in the same normalized space as the input events. */
  positionAt(t: number): CursorPoint;
  /** Velocity of the smoothed track, in normalized units per second. */
  velocityAt(t: number): CursorVelocity;
  /** Unsmoothed path: linear between raw samples, with the hold rule for long gaps. */
  rawPositionAt(t: number): CursorPoint;
  /** "Outside the recorded area" flag of the latest raw sample at or before t. */
  outsideAt(t: number): boolean;
  /**
   * Seconds since the raw cursor last moved or a button went down or up (idle hide, 12.3).
   * Counts from Source_Time 0 when nothing happened before t; never negative.
   */
  stillDurationAt(t: number): number;
  /** Button held at t (the most recently pressed one if several), or null (press shrink, 11.8). */
  buttonDownAt(t: number): MouseButton | null;
  /** Every mouse-down in time order, including those outside the recorded area. */
  readonly clicks: readonly CursorClick[];
}

export interface CursorTrackOptions {
  /** 0..100; 0 draws the raw recorded positions. */
  smoothing: number;
  /** Physical pixel size of the normalized coordinate space. */
  frameSize: { width: number; height: number };
  /** Source_Time length of the recording in seconds. */
  duration: number;
}

/** Sigma in seconds at smoothing 100. */
export const SMOOTHING_SIGMA_MAX = 0.25;
/** Shape of the smoothing -> sigma curve; > 1 keeps low settings subtle. */
export const SMOOTHING_EXPONENT = 1.5;
/** Resampling step of the smoothed track (240 Hz). */
export const GRID_STEP = 1 / 240;
/** A gap between raw samples longer than this (s) means the cursor was stationary. */
export const HOLD_GAP = 0.1;
/** After a hold, the move to the next sample happens within this time (one 60 Hz poll). */
export const HOLD_RAMP = 1 / 60;
/** Width of a click correction window on each side of a constraint, in multiples of sigma. */
export const CORRECTION_WINDOW_SIGMAS = 2;

const BOX_PASSES = 4;
/** Caps memory for very long recordings by widening the grid step. */
const MAX_GRID_SAMPLES = 1 << 22;
/** Two raw positions closer than this (px, per axis) count as the same position. */
const SAME_POSITION_EPS_PX = 1e-6;
/** Final samples closer than this in time are merged (the later one wins). */
const TIME_EPS = 1e-9;

/** Gaussian sigma in seconds for a smoothing setting (clamped to 0..100). */
export function smoothingToSigma(smoothing: number): number {
  const s = Number.isFinite(smoothing) ? Math.min(100, Math.max(0, smoothing)) : 0;
  return SMOOTHING_SIGMA_MAX * Math.pow(s / 100, SMOOTHING_EXPONENT);
}

export function buildCursorTrack(events: readonly InputEvent[], opts: CursorTrackOptions): CursorTrack {
  const samePosition = makeSamePosition(opts.frameSize);
  const duration = Number.isFinite(opts.duration) ? Math.max(0, opts.duration) : 0;
  const sigma = smoothingToSigma(opts.smoothing);

  const log = readLog(events, samePosition);
  const raw = buildRawPath(log.samples, samePosition);
  const smoothed =
    sigma > 0 && raw.line.t.length > 0
      ? buildSmoothedPath(raw, log.clicks, sigma, duration, samePosition)
      : raw.line;

  return new SampledCursorTrack(smoothed, raw.line, log);
}

// ---------------------------------------------------------------------------------------------
// Event log

interface RawSample {
  t: number;
  x: number;
  y: number;
  outside: boolean;
}

interface LoggedClick extends CursorClick {
  /** Index of the click's own sample in RawLog.samples. */
  readonly sample: number;
  /** Time of the matching mouse-up; Infinity when the button is never released. */
  release: number;
}

interface RawLog {
  samples: RawSample[];
  clicks: LoggedClick[];
  /** Times of cursor motion and button events, ascending. */
  activity: number[];
  /** Button state after each down/up event. */
  buttonT: number[];
  buttonState: (MouseButton | null)[];
}

type PointerInputEvent = Extract<InputEvent, { outside: boolean }>;

type SamePosition = (ax: number, ay: number, bx: number, by: number) => boolean;

function makeSamePosition(frame: { width: number; height: number }): SamePosition {
  const w = Number.isFinite(frame.width) && frame.width > 0 ? frame.width : 1;
  const h = Number.isFinite(frame.height) && frame.height > 0 ? frame.height : 1;
  return (ax, ay, bx, by) =>
    Math.abs(ax - bx) * w <= SAME_POSITION_EPS_PX && Math.abs(ay - by) * h <= SAME_POSITION_EPS_PX;
}

function isPointer(e: InputEvent): e is PointerInputEvent {
  return (
    (e.type === 'move' || e.type === 'down' || e.type === 'up' || e.type === 'wheel') &&
    Number.isFinite(e.x) &&
    Number.isFinite(e.y)
  );
}

function readLog(events: readonly InputEvent[], samePosition: SamePosition): RawLog {
  // Array.prototype.sort is stable, so events with equal t keep their log order.
  const pointer = events.filter((e): e is PointerInputEvent => Number.isFinite(e.t) && isPointer(e));
  pointer.sort((a, b) => a.t - b.t);

  const log: RawLog = { samples: [], clicks: [], activity: [], buttonT: [], buttonState: [] };
  const held: MouseButton[] = [];
  const pressed = new Map<MouseButton, LoggedClick>();
  for (const e of pointer) {
    const prev = log.samples[log.samples.length - 1];
    const moved = prev === undefined || !samePosition(prev.x, prev.y, e.x, e.y);
    log.samples.push({ t: e.t, x: e.x, y: e.y, outside: e.outside });

    if (e.type === 'down') {
      const click: LoggedClick = {
        t: e.t,
        x: e.x,
        y: e.y,
        button: e.button,
        sample: log.samples.length - 1,
        release: Infinity,
      };
      // A second down without an up in between ends the earlier press.
      const earlier = pressed.get(e.button);
      if (earlier) earlier.release = e.t;
      pressed.set(e.button, click);
      log.clicks.push(click);
      removeButton(held, e.button);
      held.push(e.button);
      log.buttonT.push(e.t);
      log.buttonState.push(e.button);
      log.activity.push(e.t);
    } else if (e.type === 'up') {
      const click = pressed.get(e.button);
      if (click) {
        click.release = e.t;
        pressed.delete(e.button);
      }
      if (removeButton(held, e.button)) {
        log.buttonT.push(e.t);
        log.buttonState.push(held[held.length - 1] ?? null);
      }
      log.activity.push(e.t);
    } else if (moved) {
      log.activity.push(e.t);
    }
  }
  return log;
}

function removeButton(held: MouseButton[], button: MouseButton): boolean {
  const i = held.indexOf(button);
  if (i < 0) return false;
  held.splice(i, 1);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Raw path

/** Piecewise-linear track. Times are non-decreasing; at equal times the later point wins. */
interface Polyline {
  readonly t: Float64Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
}

interface RawPath {
  line: Polyline;
  /** Knot index of each raw sample. */
  knotOfSample: Int32Array;
}

function buildRawPath(samples: readonly RawSample[], samePosition: SamePosition): RawPath {
  const t: number[] = [];
  const x: number[] = [];
  const y: number[] = [];
  const knotOfSample = new Int32Array(samples.length);
  let prev: RawSample | undefined;
  samples.forEach((s, i) => {
    if (prev && s.t - prev.t > HOLD_GAP && !samePosition(prev.x, prev.y, s.x, s.y)) {
      t.push(s.t - HOLD_RAMP);
      x.push(prev.x);
      y.push(prev.y);
    }
    knotOfSample[i] = t.length;
    t.push(s.t);
    x.push(s.x);
    y.push(s.y);
    prev = s;
  });
  return { line: { t: Float64Array.from(t), x: Float64Array.from(x), y: Float64Array.from(y) }, knotOfSample };
}

// ---------------------------------------------------------------------------------------------
// Smoothed path

/**
 * Interval on which the final track sits exactly on a click position: from the first mouse-down
 * of a stationary run until the last of its presses is released or the raw cursor starts moving,
 * whichever comes first. Zero length (a === b) for a click on a moving cursor.
 */
interface Pin {
  a: number;
  /** Infinite when the press lasts until the end of the log without motion. */
  b: number;
  x: number;
  y: number;
  clicks: LoggedClick[];
}

interface Grid {
  t0: number;
  step: number;
  n: number;
}

function buildSmoothedPath(
  rawPath: RawPath,
  clicks: readonly LoggedClick[],
  sigma: number,
  duration: number,
  samePosition: SamePosition,
): Polyline {
  const line = rawPath.line;
  const knots = line.t.length;
  const t0 = Math.min(0, line.t[0]!);
  const t1 = Math.max(duration, line.t[knots - 1]!);
  const grid = makeGrid(t0, t1);

  const raw = { x: new Float64Array(grid.n), y: new Float64Array(grid.n) };
  resample(line, grid, raw.x, raw.y);
  const out = { x: new Float64Array(grid.n), y: new Float64Array(grid.n) };

  // Presses on a resting cursor are walls: the motion between two walls is smoothed on its own,
  // as if the cursor rested on the walls' click points forever before and after. So the track
  // neither lags into a press because of the approach nor drifts back after the release.
  const pins = findPins(rawPath, clicks, samePosition);
  const segment: SegmentSmoothing = {
    grid,
    raw,
    out,
    sigmaSamples: sigma / grid.step,
    window: CORRECTION_WINDOW_SIGMAS * sigma,
  };
  let leftWall: Pin | undefined;
  let inner: Pin[] = [];
  for (const pin of pins) {
    if (pin.b > pin.a) {
      smoothSegment(segment, leftWall, inner, pin);
      leftWall = pin;
      inner = [];
    } else {
      inner.push(pin);
    }
  }
  smoothSegment(segment, leftWall, inner, undefined);

  // During a press the cursor sits exactly on the click (no drift).
  const fx = out.x;
  const fy = out.y;
  for (const pin of pins) {
    const end = lastGridIndexAtOrBefore(grid, pin.b);
    for (let k = firstGridIndexAtOrAfter(grid, pin.a); k <= end; k++) {
      fx[k] = pin.x;
      fy[k] = pin.y;
    }
  }

  return mergeSamples(grid, fx, fy, exactSamples(pins));
}

function makeGrid(t0: number, t1: number): Grid {
  const span = Math.max(0, t1 - t0);
  let step = GRID_STEP;
  let n = Math.ceil(span / step - 1e-9) + 1;
  if (n > MAX_GRID_SAMPLES) {
    n = MAX_GRID_SAMPLES;
    step = span / (n - 1);
  }
  return { t0, step, n };
}

function gridTime(grid: Grid, k: number): number {
  return grid.t0 + k * grid.step;
}

function firstGridIndexAtOrAfter(grid: Grid, t: number): number {
  if (t === -Infinity) return 0;
  if (t === Infinity) return grid.n;
  let k = Math.min(grid.n, Math.max(0, Math.ceil((t - grid.t0) / grid.step)));
  while (k > 0 && gridTime(grid, k - 1) >= t) k--;
  while (k < grid.n && gridTime(grid, k) < t) k++;
  return k;
}

function lastGridIndexAtOrBefore(grid: Grid, t: number): number {
  if (t === Infinity) return grid.n - 1;
  if (t === -Infinity) return -1;
  let k = Math.min(grid.n - 1, Math.max(-1, Math.floor((t - grid.t0) / grid.step)));
  while (k < grid.n - 1 && gridTime(grid, k + 1) <= t) k++;
  while (k >= 0 && gridTime(grid, k) > t) k--;
  return k;
}

/** Samples the raw polyline at every grid time (one forward walk over the knots). */
function resample(line: Polyline, grid: Grid, outX: Float64Array, outY: Float64Array): void {
  const last = line.t.length - 1;
  let j = 0;
  for (let k = 0; k < grid.n; k++) {
    const t = gridTime(grid, k);
    while (j < last && line.t[j + 1]! <= t) j++;
    // Same rules as polylineAt: hold before the first knot and after the last.
    if (t < line.t[0]! || j === last) {
      outX[k] = line.x[j]!;
      outY[k] = line.y[j]!;
      continue;
    }
    const ta = line.t[j]!;
    const u = (t - ta) / (line.t[j + 1]! - ta);
    outX[k] = line.x[j]! + (line.x[j + 1]! - line.x[j]!) * u;
    outY[k] = line.y[j]! + (line.y[j + 1]! - line.y[j]!) * u;
  }
}

/**
 * Zero-phase approximate Gaussian with standard deviation `sigma` (in samples): BOX_PASSES passes
 * of an extended box filter, each with variance sigma^2 / BOX_PASSES. The signal is extended
 * with its edge values (the cursor holds before and after the log).
 */
function gaussianSmooth(src: Float64Array, sigma: number): Float64Array {
  const n = src.length;
  if (!(sigma > 0) || n < 2) return src.slice();
  const v = (sigma * sigma) / BOX_PASSES;
  // Integer radius r with r(r+1)/3 <= v, plus outer weight alpha that makes the variance exact.
  const r = Math.floor((Math.sqrt(1 + 12 * v) - 1) / 2);
  const exactAlpha = ((2 * r + 1) * (v - (r * (r + 1)) / 3)) / (2 * ((r + 1) * (r + 1) - v));
  const alpha = Math.min(1, Math.max(0, exactAlpha));
  const prefix = new Float64Array(n + 2 * (r + 1) + 1);
  let a = src.slice();
  let b = new Float64Array(n);
  for (let pass = 0; pass < BOX_PASSES; pass++) {
    extendedBoxPass(a, b, r, alpha, prefix);
    [a, b] = [b, a];
  }
  return a;
}

/** dst[i] = (sum of src[i-r..i+r] + alpha * (src[i-r-1] + src[i+r+1])) / (2r + 1 + 2 alpha). */
function extendedBoxPass(
  src: Float64Array,
  dst: Float64Array,
  r: number,
  alpha: number,
  prefix: Float64Array,
): void {
  const n = src.length;
  const pad = r + 1;
  const ref = src[0]!; // summing offsets from ref keeps the prefix sums small and exact for constants
  prefix[0] = 0;
  for (let k = 0; k < n + 2 * pad; k++) {
    const j = k - pad;
    prefix[k + 1] = prefix[k]! + (src[j < 0 ? 0 : j >= n ? n - 1 : j]! - ref);
  }
  const weight = 2 * r + 1 + 2 * alpha;
  for (let i = 0; i < n; i++) {
    const inner = prefix[i + r + pad + 1]! - prefix[i - r + pad]!;
    const lo = i - r - 1;
    const hi = i + r + 1;
    const outer = src[lo < 0 ? 0 : lo]! - ref + (src[hi >= n ? n - 1 : hi]! - ref);
    dst[i] = ref + (inner + alpha * outer) / weight;
  }
}

/** One pin per stationary run of the raw path that contains clicks, in time order. */
function findPins(raw: RawPath, clicks: readonly LoggedClick[], samePosition: SamePosition): Pin[] {
  const { t, x, y } = raw.line;
  const knots = t.length;
  // Runs: maximal groups of consecutive knots at the position of the run's first knot.
  const runLast: number[] = [];
  const runOfKnot = new Int32Array(knots);
  let anchor = 0;
  for (let k = 0; k < knots; k++) {
    if (k === 0 || !samePosition(x[anchor]!, y[anchor]!, x[k]!, y[k]!)) {
      anchor = k;
      runLast.push(k);
    } else {
      runLast[runLast.length - 1] = k;
    }
    runOfKnot[k] = runLast.length - 1;
  }

  const pins: Pin[] = [];
  let lastRun = -1;
  for (const click of clicks) {
    const run = runOfKnot[raw.knotOfSample[click.sample]!]!;
    const last = runLast[run]!;
    const motion = last === knots - 1 ? Infinity : t[last]!; // the raw cursor leaves the run here
    const end = Math.min(motion, click.release);
    const pin = pins[pins.length - 1];
    if (run === lastRun && pin) {
      // Same run: the cursor did not move between these presses (e.g. a double click).
      pin.clicks.push(click);
      pin.b = Math.max(pin.b, end);
      continue;
    }
    lastRun = run;
    pins.push({ a: click.t, b: end, x: click.x, y: click.y, clicks: [click] });
  }
  return pins;
}

interface XY {
  x: Float64Array;
  y: Float64Array;
}

interface SegmentSmoothing {
  grid: Grid;
  /** Raw path resampled on the grid. */
  raw: XY;
  /** Final track on the grid, written segment by segment. */
  out: XY;
  sigmaSamples: number;
  /** Correction window in seconds. */
  window: number;
}

interface Constraint {
  t: number;
  x: number;
  y: number;
  /** Zero velocity required (wall boundary); otherwise the smoothed velocity is kept. */
  stationary: boolean;
}

/**
 * Smooths the raw path between two walls (stationary pins; undefined means an open end) and
 * writes it to `out` for the grid samples strictly between them, corrected so that it meets the
 * walls' click points with zero velocity and passes through every click on a moving cursor
 * (`inner`, zero-length pins) with its smoothed velocity.
 */
function smoothSegment(
  s: SegmentSmoothing,
  left: Pin | undefined,
  inner: readonly Pin[],
  right: Pin | undefined,
): void {
  const { grid } = s;
  const lo = left ? left.b : -Infinity;
  const hi = right ? right.a : Infinity;
  if (!(lo < hi)) return;

  // Local samples from the last grid point at or before the left wall to the first at or after
  // the right wall. The edge samples hold the walls' click points, and the filter extends edges
  // with constant values, so the walls look like rest forever.
  const kLo = left ? Math.max(0, lastGridIndexAtOrBefore(grid, lo)) : 0;
  const kHi = right ? Math.min(grid.n - 1, firstGridIndexAtOrAfter(grid, hi)) : grid.n - 1;
  const lx = s.raw.x.slice(kLo, kHi + 1);
  const ly = s.raw.y.slice(kLo, kHi + 1);
  if (left) {
    lx[0] = left.x;
    ly[0] = left.y;
  }
  if (right) {
    lx[lx.length - 1] = right.x;
    ly[ly.length - 1] = right.y;
  }
  const sx = gaussianSmooth(lx, s.sigmaSamples);
  const sy = gaussianSmooth(ly, s.sigmaSamples);
  const local: Grid = { t0: gridTime(grid, kLo), step: grid.step, n: lx.length };

  const first = left ? kLo + 1 : 0;
  const last = right ? kHi - 1 : grid.n - 1;
  for (let k = first; k <= last; k++) {
    s.out.x[k] = sx[k - kLo]!;
    s.out.y[k] = sy[k - kLo]!;
  }

  const points: Constraint[] = [];
  if (left) points.push({ t: lo, x: left.x, y: left.y, stationary: true });
  for (const pin of inner) {
    if (pin.a >= lo && pin.a <= hi) points.push({ t: pin.a, x: pin.x, y: pin.y, stationary: false });
  }
  if (right) points.push({ t: hi, x: right.x, y: right.y, stationary: true });

  points.forEach((p, i) => {
    const rx = p.x - gridValueAt(local, sx, p.t);
    const ry = p.y - gridValueAt(local, sy, p.t);
    const vx = p.stationary ? -gridSlopeAt(local, sx, p.t) : 0;
    const vy = p.stationary ? -gridSlopeAt(local, sy, p.t) : 0;
    const isLeftWall = left !== undefined && i === 0;
    const isRightWall = right !== undefined && i === points.length - 1;
    if (!isLeftWall) {
      const width = Math.min(s.window, p.t - (points[i - 1]?.t ?? -Infinity));
      if (width > 0) addCorrection(grid, s.out, p.t, width, 'before', rx, ry, vx, vy);
    }
    if (!isRightWall) {
      const width = Math.min(s.window, (points[i + 1]?.t ?? Infinity) - p.t);
      if (width > 0) addCorrection(grid, s.out, p.t, width, 'after', rx, ry, vx, vy);
    }
  });
}

/**
 * Adds a cubic Hermite correction on one side of a constraint at time `at`: offset (rx, ry) and
 * velocity change (vx, vy) at `at`, fading to zero offset and zero slope at the far end of the
 * window. Windows end at the neighbouring constraints, so corrections never disturb each other.
 */
function addCorrection(
  grid: Grid,
  out: XY,
  at: number,
  width: number,
  side: 'before' | 'after',
  rx: number,
  ry: number,
  vx: number,
  vy: number,
): void {
  const mx = vx * width;
  const my = vy * width;
  if (side === 'before') {
    const start = at - width;
    for (let k = firstGridIndexAtOrAfter(grid, start); k < grid.n; k++) {
      const t = gridTime(grid, k);
      if (t >= at) break;
      const u = (t - start) / width; // 0 at the window start, 1 at the constraint
      const h01 = u * u * (3 - 2 * u);
      const h11 = u * u * (u - 1);
      out.x[k] = out.x[k]! + h01 * rx + h11 * mx;
      out.y[k] = out.y[k]! + h01 * ry + h11 * my;
    }
  } else {
    const end = at + width;
    for (let k = lastGridIndexAtOrBefore(grid, at) + 1; k < grid.n; k++) {
      const t = gridTime(grid, k);
      if (t >= end) break;
      const u = (t - at) / width; // 0 at the constraint, 1 at the window end
      const h00 = 1 + u * u * (2 * u - 3);
      const h10 = u * (1 - u) * (1 - u);
      out.x[k] = out.x[k]! + h00 * rx + h10 * mx;
      out.y[k] = out.y[k]! + h00 * ry + h10 * my;
    }
  }
}

function gridValueAt(grid: Grid, values: Float64Array, t: number): number {
  const pos = (t - grid.t0) / grid.step;
  if (!(pos > 0)) return values[0]!;
  if (pos >= grid.n - 1) return values[grid.n - 1]!;
  const k = Math.floor(pos);
  const u = pos - k;
  return values[k]! + (values[k + 1]! - values[k]!) * u;
}

/** Slope at t, interpolated from central differences at the neighbouring grid points. */
function gridSlopeAt(grid: Grid, values: Float64Array, t: number): number {
  const n = grid.n;
  if (n < 2) return 0;
  const diff = (k: number): number => {
    const lo = k > 0 ? k - 1 : 0;
    const hi = k < n - 1 ? k + 1 : n - 1;
    return (values[hi]! - values[lo]!) / ((hi - lo) * grid.step);
  };
  const pos = (t - grid.t0) / grid.step;
  if (!(pos > 0)) return diff(0);
  if (pos >= n - 1) return diff(n - 1);
  const k = Math.floor(pos);
  const u = pos - k;
  return diff(k) + (diff(k + 1) - diff(k)) * u;
}

interface ExactSample {
  t: number;
  x: number;
  y: number;
}

/** Pin boundaries and click times, in time order (pins and their clicks are already sorted). */
function exactSamples(pins: readonly Pin[]): ExactSample[] {
  const out: ExactSample[] = [];
  for (const pin of pins) {
    if (Number.isFinite(pin.a)) out.push({ t: pin.a, x: pin.x, y: pin.y });
    for (const c of pin.clicks) out.push({ t: c.t, x: c.x, y: c.y });
    if (Number.isFinite(pin.b)) out.push({ t: pin.b, x: pin.x, y: pin.y });
  }
  return out;
}

/** Merges grid samples with exact samples; an exact sample replaces a grid sample at its time. */
function mergeSamples(grid: Grid, fx: Float64Array, fy: Float64Array, exact: readonly ExactSample[]): Polyline {
  const cap = grid.n + exact.length;
  const t = new Float64Array(cap);
  const x = new Float64Array(cap);
  const y = new Float64Array(cap);
  let len = 0;
  const push = (ti: number, xi: number, yi: number): void => {
    if (len > 0 && ti - t[len - 1]! <= TIME_EPS) len--; // same instant: the later sample wins
    t[len] = ti;
    x[len] = xi;
    y[len] = yi;
    len++;
  };

  let k = 0;
  let e = 0;
  while (k < grid.n || e < exact.length) {
    const tg = k < grid.n ? gridTime(grid, k) : Infinity;
    const s = exact[e];
    if (s !== undefined && s.t <= tg + TIME_EPS) {
      if (Math.abs(s.t - tg) <= TIME_EPS) k++;
      push(s.t, s.x, s.y);
      e++;
    } else {
      push(tg, fx[k]!, fy[k]!);
      k++;
    }
  }
  return { t: t.subarray(0, len), x: x.subarray(0, len), y: y.subarray(0, len) };
}

// ---------------------------------------------------------------------------------------------
// Queries

/** Index of the last element <= t, or -1. */
function lastAtOrBefore(values: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function polylineAt(line: Polyline, t: number): CursorPoint {
  const n = line.t.length;
  if (n === 0) return { x: 0.5, y: 0.5 };
  const i = lastAtOrBefore(line.t, t);
  if (i < 0) return { x: line.x[0]!, y: line.y[0]! };
  if (i >= n - 1) return { x: line.x[n - 1]!, y: line.y[n - 1]! };
  const ta = line.t[i]!;
  const u = (t - ta) / (line.t[i + 1]! - ta);
  const xa = line.x[i]!;
  const ya = line.y[i]!;
  return { x: xa + (line.x[i + 1]! - xa) * u, y: ya + (line.y[i + 1]! - ya) * u };
}

function polylineSlope(line: Polyline, t: number): CursorVelocity {
  const i = lastAtOrBefore(line.t, t);
  if (i < 0 || i >= line.t.length - 1) return { vx: 0, vy: 0 };
  const dt = line.t[i + 1]! - line.t[i]!;
  return { vx: (line.x[i + 1]! - line.x[i]!) / dt, vy: (line.y[i + 1]! - line.y[i]!) / dt };
}

class SampledCursorTrack implements CursorTrack {
  readonly clicks: readonly CursorClick[];
  private readonly smoothed: Polyline;
  private readonly raw: Polyline;
  private readonly sampleT: Float64Array;
  private readonly sampleOutside: readonly boolean[];
  private readonly activity: readonly number[];
  private readonly buttonT: readonly number[];
  private readonly buttonState: readonly (MouseButton | null)[];

  constructor(smoothed: Polyline, raw: Polyline, log: RawLog) {
    this.smoothed = smoothed;
    this.raw = raw;
    this.clicks = Object.freeze(log.clicks.map(({ t, x, y, button }) => Object.freeze({ t, x, y, button })));
    this.sampleT = Float64Array.from(log.samples, (s) => s.t);
    this.sampleOutside = log.samples.map((s) => s.outside);
    this.activity = log.activity;
    this.buttonT = log.buttonT;
    this.buttonState = log.buttonState;
  }

  positionAt(t: number): CursorPoint {
    return polylineAt(this.smoothed, t);
  }

  velocityAt(t: number): CursorVelocity {
    return polylineSlope(this.smoothed, t);
  }

  rawPositionAt(t: number): CursorPoint {
    return polylineAt(this.raw, t);
  }

  outsideAt(t: number): boolean {
    if (this.sampleOutside.length === 0) return false;
    const i = lastAtOrBefore(this.sampleT, t);
    return this.sampleOutside[Math.max(0, i)]!;
  }

  stillDurationAt(t: number): number {
    if (!Number.isFinite(t)) return 0;
    const i = lastAtOrBefore(this.activity, t);
    const since = i < 0 ? 0 : this.activity[i]!;
    return Math.max(0, t - since);
  }

  buttonDownAt(t: number): MouseButton | null {
    const i = lastAtOrBefore(this.buttonT, t);
    return i < 0 ? null : this.buttonState[i]!;
  }
}
