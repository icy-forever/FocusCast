import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../../shared/testing/pbt';
import { buildCursorTrack, type CursorTrack } from '../cursorTrack';
import { clampViewport, computeLayout, layoutInputFromProject, visibleSourceRect } from '../layout';
import { createDefaultProject, FOLLOW_SPEED_PRESETS, type DeepReadonly, type ProjectModel, type ZoomSegment } from '../model';
import { createTimeMapper } from '../timeMapper';
import { deepFreeze } from '../util/clone';
import { buildCameraTrajectory, transitionDurations } from './trajectory';
import { IDENTITY_VIEWPORT, type Viewport } from './types';

type Cursor = Pick<CursorTrack, 'positionAt' | 'outsideAt'>;
const center: Cursor = { positionAt: () => ({ x: 0.5, y: 0.5 }), outsideAt: () => false };
const still = { vx: 0, vy: 0, vScale: 0 };

function segment(start: number, end: number, options: Partial<ZoomSegment> = {}): ZoomSegment {
  return {
    id: String(start), start, end, enter: 0.6, exit: 0.6, scale: 2, easing: 'linear',
    focusMode: 'fixed', focus: { x: 0.3, y: 0.7 }, origin: 'manual', ...options,
  };
}

function project(...segments: ZoomSegment[]): ProjectModel {
  const p = createDefaultProject({
    duration: (segments.at(-1)?.end ?? 0) + 1,
    sourceFrame: { width: 1920, height: 1080 },
    media: { screen: 'synthetic' },
    inputLogRef: 'synthetic',
  });
  p.zoomSegments = segments;
  p.style.zoomMode = 'content';
  p.style.frame.padding = 0;
  return p;
}

function solve(p: DeepReadonly<ProjectModel>, cursor: Cursor = center) {
  return buildCameraTrajectory(p, cursor, computeLayout(layoutInputFromProject(p), 1080));
}

function expectView(actual: Viewport, expected: Viewport): void {
  expect(actual.cx).toBeCloseTo(expected.cx, 10);
  expect(actual.cy).toBeCloseTo(expected.cy, 10);
  expect(actual.scale).toBeCloseTo(expected.scale, 10);
}

describe('Source_Time interpolation', () => {
  it('holds a single sample at duration zero, clamps queries and rejects invalid times', () => {
    const p = project();
    for (const duration of [0, 0.001, 1]) {
      const camera = solve({ ...p, duration });
      for (const t of [-Infinity, 0, 0.0005, duration, Infinity]) {
        expect(camera.viewportAt(t)).toEqual(IDENTITY_VIEWPORT);
        expect(camera.velocityAt(t)).toEqual(still);
      }
      expect(() => camera.viewportAt(NaN)).toThrow(RangeError);
      expect(() => camera.velocityAt(NaN)).toThrow(RangeError);
    }
    for (const duration of [NaN, -1, Infinity]) expect(() => solve({ ...p, duration })).toThrow(RangeError);
  });

  it('hits off-grid endpoints and returns the slope of the actual clamped path, not the aim', () => {
    const s = segment(0.103, 2.713, { enter: 0.247, exit: 0.321, focus: { x: 0, y: 1 } });
    const { viewportAt, velocityAt } = solve(project(s));
    const hold = { cx: 0.25, cy: 0.75, scale: 2 };
    expect(viewportAt(s.start)).toEqual(IDENTITY_VIEWPORT);
    expect(viewportAt(s.start + s.enter)).toEqual(hold);
    expect(viewportAt(s.end - s.exit)).toEqual(hold);
    expect(viewportAt(s.end)).toEqual(IDENTITY_VIEWPORT);
    expectView(viewportAt(s.start + s.enter / 2), { cx: 0.375, cy: 0.625, scale: 1.5 });
    const speed = velocityAt(s.start + 0.0001);
    expect(speed.vx).toBeCloseTo(-0.25 / s.enter, 9);
    expect(speed.vy).toBeCloseTo(0.25 / s.enter, 9);
    expect(speed.vScale).toBeCloseTo(1 / s.enter, 9);
    expect(velocityAt(s.end - 0.001).vScale).toBeCloseTo(-1 / s.exit, 9);
    for (const t of [s.start - 0.0001, 1, s.end]) expect(velocityAt(t)).toEqual(still);
  });

  it('keeps all four easing curves distinct and pins their endpoints', () => {
    for (const easing of ['linear', 'easeInOut', 'easeOut', 'spring'] as const) {
      const { viewportAt } = solve(project(segment(0, 3, { easing, enter: 1, exit: 1 })));
      const atQuarter = viewportAt(0.25).scale;
      if (easing === 'spring') expect(atQuarter).toBeCloseTo(1.472, 2);
      else expect(atQuarter).toBeCloseTo(1 + { linear: 0.25, easeInOut: 0.15625, easeOut: 0.578125 }[easing], 4);
      expect(viewportAt(0)).toEqual(IDENTITY_VIEWPORT);
      expect(viewportAt(1)).toEqual({ cx: 0.3, cy: 0.7, scale: 2 });
      expect(viewportAt(2.25).scale).toBeCloseTo(3 - atQuarter, 10);
      expect(viewportAt(3)).toEqual(IDENTITY_VIEWPORT);
    }
  });

  it('uses source seconds, not the output duration of a speed range or cut', () => {
    const p = project(segment(1, 3));
    const mapper = createTimeMapper(p.duration, [{ start: 2, end: 2.7 }], [{ start: 1, end: 2, speed: 2 }]);
    const camera = solve(p);
    const scaleAtOutput = (t: number) => camera.viewportAt(mapper.toSource(t)).scale;
    expect(scaleAtOutput(1.15)).toBeCloseTo(1.5, 10);
    expect(scaleAtOutput(1.499)).toBe(2);
    expect(scaleAtOutput(1.5)).toBeCloseTo(1.5, 10);
  });

  it.each([0, 0.001, 0.75, 1])('glides directly across a %s s gap with no dip or jump', (gap) => {
    const a = segment(1, 3.4, { exit: 0.4 });
    const b = segment(a.end + gap, 7, { enter: 0.7, scale: 4, focus: { x: 0.7, y: 0.3 } });
    const { viewportAt } = solve(project(a, b));
    const begin = a.end - a.exit;
    const finish = b.start + b.enter;
    for (const t of [begin, a.end - 1e-6, a.end, b.start, b.start + 1e-6, finish]) {
      const u = (t - begin) / (finish - begin);
      expectView(viewportAt(t), { cx: 0.3 + 0.4 * u, cy: 0.7 - 0.4 * u, scale: 2 + 2 * u });
    }
  });

  it('returns to the full frame for a gap just over one second', () => {
    const { viewportAt } = solve(project(segment(0, 2), segment(3.00001, 5)));
    for (const t of [2, 2.5, 3.00001]) expect(viewportAt(t)).toEqual(IDENTITY_VIEWPORT);
  });

  it('keeps the exact peak of every short segment in a chain, even with no holds', () => {
    const segments = [2, 5, 1.1].map((scale, i) =>
      segment(i * 0.501, (i + 1) * 0.501, { scale, enter: 1.7, exit: 0.4, easing: 'easeInOut' }),
    );
    const { viewportAt } = solve(project(...segments));
    for (const s of segments) expect(viewportAt(s.start + 0.501 * 1.7 / 2.1).scale).toBeCloseTo(s.scale, 10);
  });
});

describe('center motion', () => {
  it('uses the cropped, smoothed cursor; holds the aim in the dead zone or outside the frame', () => {
    const p = project(segment(0, 5, { focusMode: 'follow' }));
    p.crop.left = 0.2;
    const cursor = buildCursorTrack(
      [
        { type: 'move', x: 0.72, y: 0.5, outside: false, t: 0 }, // source x = 0.65
        { type: 'move', x: 0.64, y: 0.5, outside: false, t: 1 }, // 0.55 inside dead zone
        { type: 'move', x: 0.1, y: 0.5, outside: false, t: 2 }, // cropped away
        { type: 'move', x: 0.45, y: 0.5, outside: true, t: 3 },
      ],
      { frameSize: p.sourceFrame, duration: p.duration, smoothing: 60 },
    );
    const camera = solve(p, cursor);
    expect(camera.viewportAt(0.6).cx).toBeCloseTo(0.65, 6);
    expect(camera.viewportAt(1).cx).toBeCloseTo(0.65, 6);
    // Once outside, a changing reported position must not disturb a settled camera.
    const a = camera.viewportAt(4).cx;
    const b = camera.viewportAt(4 + 1 / 30).cx;
    expect(Math.abs(b - a) * p.sourceFrame.width).toBeLessThan(0.1);
  });

  it('glides to the incoming follow aim, then responds to a reversal without crossing the new aim', () => {
    const p = project(segment(0, 1), segment(1.5, 5, { focusMode: 'follow', enter: 0.5 }));
    p.style.cameraFollow.deadZone = 0;
    const { viewportAt } = solve(p, {
      ...center,
      positionAt: (t) => ({ x: t < 1.5 ? 0.4 : t < 2.1 ? 0.7 : t < 2.2 ? 0.3 : 0.65, y: 0.5 }),
    });
    expect(viewportAt(2).cx).toBeCloseTo(0.7, 9);
    const x = viewportAt(2.2).cx;
    expect(x).toBeLessThan(0.65);
    expect(viewportAt(2.204).cx).toBeGreaterThanOrEqual(x);
    expect(viewportAt(3).cx).toBeLessThanOrEqual(0.65);
  });

  it('selects the specified critically damped response and holds when the cursor becomes unavailable', () => {
    const p = project(segment(0, 5, { focusMode: 'follow' }));
    const cursor: Cursor = {
      positionAt: (t) => ({ x: t <= 1 || t > 1.3 ? 0.5 : 0.7, y: 0.5 }),
      outsideAt: (t) => t > 1.3,
    };
    for (const speed of ['slow', 'medium', 'fast'] as const) {
      p.style.cameraFollow.speed = speed;
      const camera = solve(p, cursor);
      const w = Math.sqrt(FOLLOW_SPEED_PRESETS[speed].stiffness);
      expect(camera.viewportAt(1.2).cx).toBeCloseTo(0.7 - 0.2 * (1 + 0.2 * w) * Math.exp(-0.2 * w), 10);
      expect(camera.viewportAt(4).cx).toBeCloseTo(0.7, 6);
    }
  });

  it('limits an underdamped pan at the frame edge and reports zero speed while pinned', () => {
    const p = project(segment(0, 3, { focusMode: 'follow' }));
    p.style.cameraFollow = { speed: 'custom', custom: { stiffness: 1000, damping: 1 }, deadZone: 0, portraitFill: false };
    const camera = solve(p, { ...center, positionAt: (t) => ({ x: t <= 1 ? 0.5 : 0.99, y: 0.5 }) });
    expect(camera.viewportAt(1.1).cx).toBe(0.75);
    expect(camera.velocityAt(1.1)).toEqual(still);
  });

  it('uses a 4 ms grid, then interpolates; custom critical, under- and over-damping stay distinct', () => {
    const p = project(segment(0, 4, { focusMode: 'follow' }));
    const cursor: Cursor = { ...center, positionAt: (t) => ({ x: t > 1 ? 0.62 : 0.5, y: 0.5 }) };
    const custom = (damping: number) => {
      p.style.cameraFollow = { speed: 'custom', custom: { stiffness: 100, damping }, deadZone: 0, portraitFill: false };
      return solve(p, cursor);
    };
    const critical = custom(20);
    const expected = 0.62 - 0.12 * (1 + 0.04) * Math.exp(-0.04);
    expect(critical.viewportAt(1.004).cx).toBeCloseTo(expected, 12);
    expect(critical.viewportAt(1.002).cx).toBeCloseTo((0.5 + expected) / 2, 12);
    expect(custom(1).viewportAt(1.32).cx).toBeGreaterThan(0.62);
    expect(custom(200).viewportAt(1.32).cx).toBeLessThan(critical.viewportAt(1.32).cx);
  });

  it('follows only horizontally between zooms in portrait fill, never in content mode', () => {
    const p = project(segment(2, 4));
    p.duration = 6;
    p.style.cameraFollow.portraitFill = true;
    p.style.aspect = '9:16';
    const cursor = { ...center, positionAt: () => ({ x: 0.7, y: 0.9 }) };
    expect(solve(p, cursor).viewportAt(1)).toEqual(IDENTITY_VIEWPORT);
    p.style.zoomMode = 'whole';
    const camera = solve(p, cursor);
    for (const t of [1.99, 5.99]) {
      const v = camera.viewportAt(t);
      expect(v.scale).toBeCloseTo(1920 / 607.5, 10);
      expect(v.cx).toBeCloseTo(0.7, 5);
      expect(v.cy).toBeCloseTo(0.5, 10);
    }
  });

  it('never consults mutable inputs at query time and never exposes the sample table', () => {
    const p = project(segment(0, 3, { focusMode: 'follow' }));
    let calls = 0;
    const cursor: Cursor = { ...center, positionAt: () => { calls++; return { x: 0.7, y: 0.3 }; } };
    const camera = solve(p, cursor);
    const built = calls;
    expect(built).toBeGreaterThan(0);
    p.zoomSegments.length = 0;
    p.style.cameraFollow.speed = 'fast';
    camera.viewportAt(1).cx = -100;
    camera.velocityAt(1).vx = -100;
    expect(camera.viewportAt(1)).toEqual({ cx: 0.7, cy: 0.3, scale: 2 });
    expect(camera.velocityAt(1)).toEqual(still);
    expect(calls).toBe(built);
  });
});

const time = (minMs: number, maxMs: number) => fc.integer({ min: minMs, max: maxMs }).map((ms) => ms / 1000);
const coord = fc.integer({ min: 0, max: 999 }).map((n) => n / 1000);
const point = fc.record({ x: coord, y: coord });
const scale = fc.integer({ min: 11, max: 50 }).map((n) => n / 10);
const transition = time(100, 2000);
const preset = fc.constantFrom('slow', 'medium', 'fast');
const monotone = fc.constantFrom('linear', 'easeInOut', 'easeOut');
const scenario = fc.record({
  shots: fc.array(fc.record({
    gap: fc.oneof(fc.constantFrom(0, 1, 1.001), time(0, 1500)), length: time(500, 2000),
    scale, enter: transition, exit: transition, easing: fc.oneof(monotone, fc.constant('spring' as const)),
    focusMode: fc.constantFrom('fixed', 'follow'), focus: point,
  }), { minLength: 1, maxLength: 4 }),
  speed: fc.oneof(preset, fc.constant('custom' as const)),
  custom: fc.record({ stiffness: fc.integer({ min: 1, max: 1000 }), damping: fc.integer({ min: 1, max: 200 }) }),
  mode: fc.constantFrom('whole', 'content'),
  aspect: fc.constantFrom('16:9', '9:16', '1:1', '4:3', 'original'),
  portraitFill: fc.boolean(),
  padding: fc.integer({ min: 0, max: 25 }),
  deadZone: fc.integer({ min: 0, max: 90 }),
  phase: coord,
  samples: fc.array(coord, { minLength: 5, maxLength: 30 }),
}).map(({ shots, speed, custom, mode, aspect, portraitFill, padding, deadZone, phase, samples }) => {
  let end = 0;
  const p = project(...shots.map(({ gap, length, ...shot }) => {
    const start = end + gap;
    end = start + length;
    return segment(start, end, shot);
  }));
  p.style.zoomMode = mode;
  p.style.aspect = aspect;
  p.style.frame.padding = padding / 100;
  p.style.cameraFollow = { speed, custom, portraitFill, deadZone: deadZone / 100 };
  const cursor: Cursor = {
    positionAt: (t) => ({ x: 0.5 + 0.49 * Math.sin(t * 7 + phase), y: 0.5 + 0.49 * Math.cos(t * 5 - phase) }),
    outsideAt: (t) => (t + phase) % 2 > 1.7,
  };
  const times = samples.map((u) => u * p.duration);
  for (const s of p.zoomSegments) times.push(s.start, s.end, s.start + transitionDurations(s).enter);
  return { p: deepFreeze(p), cursor, times };
});

describe('camera correctness properties (6.10–6.14)', () => {
  it('Property 4: random seeks, repeats and a fresh sequential pass agree exactly', () => {
    assertProperty(fc.property(scenario, ({ p, cursor, times }) => {
      const first = solve(p, cursor);
      const second = solve(p, cursor);
      const expected = new Map([...times].sort((a, b) => a - b)
        .map((t) => [t, [first.viewportAt(t), first.velocityAt(t)]]));
      for (const t of [...times, ...times.toReversed()]) {
        expect([second.viewportAt(t), second.velocityAt(t)]).toStrictEqual(expected.get(t));
      }
    }));
  });

  it('Property 5: every preset approaches arbitrary steps monotonically on each axis', () => {
    assertProperty(fc.property(point, point, scale, (a, b, zoom) => {
      const p = project(segment(0, 4, { focusMode: 'follow', scale: zoom, exit: 0.2 }));
      const layout = computeLayout(layoutInputFromProject(p), 1080);
      const target = clampViewport({ cx: b.x, cy: b.y, scale: zoom }, layout, 'content');
      p.style.cameraFollow.deadZone = 0;
      for (const speed of ['slow', 'medium', 'fast'] as const) {
        p.style.cameraFollow.speed = speed;
        const camera = solve(p, { ...center, positionAt: (t) => t <= 1 ? a : b });
        let prev = camera.viewportAt(1);
        for (let i = 1; i <= 650; i++) {
          const next = camera.viewportAt(1 + i / 250);
          for (const axis of ['cx', 'cy'] as const) {
            const lo = Math.min(prev[axis], target[axis]);
            const hi = Math.max(prev[axis], target[axis]);
            if (!(lo - 1e-14 <= next[axis] && next[axis] <= hi + 1e-14)) return false;
          }
          prev = next;
        }
        expect(prev.cx).toBeCloseTo(target.cx, 5);
        expect(prev.cy).toBeCloseTo(target.cy, 5);
      }
    }));
  });

  it('Property 6: the visible area stays inside the source or the unzoomed Canvas, including between knots', () => {
    assertProperty(fc.property(scenario, ({ p, cursor, times }) => {
      const layout = computeLayout(layoutInputFromProject(p), 1080);
      const camera = buildCameraTrajectory(p, cursor, layout);
      const mode = p.style.zoomMode;
      const bounds = visibleSourceRect(IDENTITY_VIEWPORT, layout, mode);
      for (const t of times) {
        const v = camera.viewportAt(t);
        const r = visibleSourceRect(v, layout, mode);
        if (!(v.scale >= 1 && r.x >= bounds.x - 1e-9 && r.y >= bounds.y - 1e-9 &&
          r.x + r.w <= bounds.x + bounds.w + 1e-9 && r.y + r.h <= bounds.y + bounds.h + 1e-9)) return false;
        expect(Object.values(camera.velocityAt(t)).every(Number.isFinite)).toBe(true);
      }
    }));
  });

  it('Property 7: non-spring zooms increase on entry and decrease on exit', () => {
    assertProperty(fc.property(monotone, transition, transition, scale, time(500, 4000), (easing, enter, exit, zoom, length) => {
      const s = segment(0.003, 0.003 + length, { easing, enter, exit, scale: zoom });
      const camera = solve(project(s));
      const d = transitionDurations(s);
      let up = 1;
      let down = zoom;
      for (let i = 0; i <= 100; i++) {
        const a = camera.viewportAt(s.start + d.enter * i / 100).scale;
        const b = camera.viewportAt(s.end - d.exit * (1 - i / 100)).scale;
        if (a < up - 1e-12 || b > down + 1e-12) return false;
        up = a;
        down = b;
      }
      expect(up).toBeCloseTo(zoom, 10);
      expect(down).toBe(1);
    }));
  });

  it('Property 8: compressed durations fit exactly, preserve their ratio and reach full zoom', () => {
    const short = fc.record({ enter: transition, exit: transition, length: time(500, 1800) })
      .filter(({ enter, exit, length }) => enter + exit > length);
    assertProperty(fc.property(short, ({ enter, exit, length }) => {
      const s = segment(0.013, 0.013 + length, { enter, exit });
      const d = transitionDurations(s);
      expect(d.enter + d.exit).toBeCloseTo(length, 12);
      expect(d.enter / d.exit).toBeCloseTo(enter / exit, 11);
      const camera = solve(project(s));
      expect(camera.viewportAt(s.start + d.enter).scale).toBe(s.scale);
      expect(camera.viewportAt(s.start + d.enter / 2).scale).toBeCloseTo(1.5, 10);
      expect(camera.viewportAt(s.end - d.exit / 2).scale).toBeCloseTo(1.5, 10);
    }));
  });
});
