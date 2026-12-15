import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import {
  HOLD_RAMP,
  buildCursorTrack,
  smoothingToSigma,
  type CursorTrack,
} from './cursorTrack';
import type { InputEvent, MouseButton } from './input/events';

const FRAME = { width: 1920, height: 1080 };

function move(t: number, x: number, y: number, outside = false): InputEvent {
  return { t, type: 'move', x, y, outside };
}
function down(t: number, x: number, y: number, button: MouseButton = 'left'): InputEvent {
  return { t, type: 'down', button, x, y, outside: false };
}
function up(t: number, x: number, y: number, button: MouseButton = 'left'): InputEvent {
  return { t, type: 'up', button, x, y, outside: false };
}

function build(events: readonly InputEvent[], smoothing: number, duration = lastTime(events)): CursorTrack {
  return buildCursorTrack(events, { smoothing, frameSize: FRAME, duration });
}

function lastTime(events: readonly InputEvent[]): number {
  return events.reduce((max, e) => Math.max(max, e.t), 0);
}

/** Euclidean distance in Source_Frame pixels. */
function pxDistance(a: { x: number; y: number }, b: { x: number; y: number }, frame = FRAME): number {
  return Math.hypot((a.x - b.x) * frame.width, (a.y - b.y) * frame.height);
}

/** Deterministic PRNG so the fixtures are stable. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A realistic session: minimum-jerk moves with 1 px tremor at 60 Hz, then plain clicks, clicks
 * on a moving cursor, double clicks and drags.
 */
function session(seed: number, count = 24): InputEvent[] {
  const rnd = mulberry32(seed);
  const events: InputEvent[] = [];
  let t = 0;
  let x = 0.5;
  let y = 0.5;
  events.push(move(t, x, y));
  const tremor = (): number => ((rnd() - 0.5) * 2) / FRAME.width;
  /** Moves to (tx, ty); with clickAtStep, clicks without stopping (the up comes 4 polls later). */
  const travel = (tx: number, ty: number, seconds: number, clickAtStep = -1): void => {
    const x0 = x;
    const y0 = y;
    const steps = Math.max(2, Math.round(seconds * 60));
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const s = u * u * u * (10 - 15 * u + 6 * u * u);
      t += 1 / 60;
      x = x0 + (tx - x0) * s + (i < steps ? tremor() : 0);
      y = y0 + (ty - y0) * s + (i < steps ? tremor() : 0);
      events.push(move(t, x, y));
      if (i === clickAtStep) events.push(down(t + 0.004, x, y));
      if (i === Math.min(steps, clickAtStep + 4)) events.push(up(t + 0.004, x, y));
    }
  };
  const click = (button: MouseButton = 'left'): void => {
    events.push(down(t, x, y, button));
    t += 0.05 + rnd() * 0.07;
    events.push(up(t, x, y, button));
  };
  for (let c = 0; c < count; c++) {
    const tx = 0.05 + 0.9 * rnd();
    const ty = 0.05 + 0.9 * rnd();
    const seconds = 0.15 + rnd() * 0.85;
    switch (c % 4) {
      case 0:
        travel(tx, ty, seconds);
        t += rnd() * 0.3;
        click(rnd() < 0.3 ? 'right' : 'left');
        break;
      case 1:
        travel(tx, ty, seconds, Math.max(1, Math.floor(seconds * 30)));
        break;
      case 2:
        travel(tx, ty, seconds);
        t += 0.05 + rnd() * 0.2;
        click();
        t += 0.03;
        click();
        break;
      default:
        travel(tx, ty, seconds);
        t += 0.1;
        events.push(down(t, x, y));
        travel(0.05 + 0.9 * rnd(), 0.05 + 0.9 * rnd(), 0.4);
        t += 0.05;
        events.push(up(t, x, y));
    }
    t += 0.1 + rnd() * 0.6;
  }
  return events;
}

function sampleTimes(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let i = 0; from + i * step <= to + 1e-12; i++) out.push(from + i * step);
  return out;
}

describe('smoothingToSigma', () => {
  it('maps 0..100 onto 0..0.25 s with a 1.5 power curve', () => {
    expect(smoothingToSigma(0)).toBe(0);
    expect(smoothingToSigma(30)).toBeCloseTo(0.0411, 3);
    expect(smoothingToSigma(60)).toBeCloseTo(0.1162, 3);
    expect(smoothingToSigma(100)).toBeCloseTo(0.25, 10);
    expect(smoothingToSigma(-5)).toBe(0);
    expect(smoothingToSigma(500)).toBeCloseTo(0.25, 10);
    expect(smoothingToSigma(Number.NaN)).toBe(0);
  });
});

describe('raw path', () => {
  it('interpolates linearly between samples and holds before the first and after the last', () => {
    const track = build([move(1, 0.1, 0.2), move(1.05, 0.3, 0.6)], 0);
    expect(track.rawPositionAt(1.025).x).toBeCloseTo(0.2, 12);
    expect(track.rawPositionAt(1.025).y).toBeCloseTo(0.4, 12);
    expect(track.rawPositionAt(0)).toEqual({ x: 0.1, y: 0.2 });
    expect(track.rawPositionAt(9)).toEqual({ x: 0.3, y: 0.6 });
  });

  it('treats a gap over 100 ms as a hold, then moves during the last poll interval', () => {
    const track = build([move(0, 0.1, 0.1), move(1, 0.9, 0.5)], 0);
    expect(track.rawPositionAt(0.5)).toEqual({ x: 0.1, y: 0.1 });
    expect(track.rawPositionAt(1 - HOLD_RAMP)).toEqual({ x: 0.1, y: 0.1 });
    const mid = track.rawPositionAt(1 - HOLD_RAMP / 2);
    expect(mid.x).toBeCloseTo(0.5, 9);
    expect(mid.y).toBeCloseTo(0.3, 9);
    expect(track.rawPositionAt(1)).toEqual({ x: 0.9, y: 0.5 });
  });

  it('sorts events by time', () => {
    const events = session(3, 8);
    const shuffled = [...events].reverse();
    const a = build(events, 60);
    const b = build(shuffled, 60);
    for (const t of sampleTimes(0, lastTime(events), 0.0137)) {
      expect(b.positionAt(t)).toEqual(a.positionAt(t));
    }
  });
});

describe('smoothing', () => {
  it('at smoothing 0 equals the raw path exactly (11.2)', () => {
    const events = session(1);
    const track = build(events, 0);
    for (const t of sampleTimes(-0.5, lastTime(events) + 0.5, 0.0031)) {
      expect(track.positionAt(t)).toEqual(track.rawPositionAt(t));
    }
    const a = move(2, 0.25, 0.75);
    const b = move(2.04, 0.35, 0.55);
    const simple = build([a, b], 0);
    expect(simple.positionAt(2.01).x).toBeCloseTo(0.275, 12);
    expect(simple.positionAt(2.01).y).toBeCloseTo(0.7, 12);
  });

  it('removes jitter from a noisy line without lag', () => {
    const rnd = mulberry32(7);
    const noise = (px: number, size: number): number => ((rnd() - 0.5) * 2 * px) / size;
    // Rest at x = 0.2, glide to x = 0.8 between t = 1 and t = 4 with ±3 px noise, rest again.
    const events: InputEvent[] = [move(0, 0.2, 0.5)];
    for (let i = 1; i <= 180; i++) {
      const t = 1 + i / 60;
      const x = 0.2 + (0.6 * i) / 180;
      events.push(move(t, x + (i < 180 ? noise(3, FRAME.width) : 0), 0.5 + (i < 180 ? noise(3, FRAME.height) : 0)));
    }
    const raw = build(events, 0, 5);
    const smooth = build(events, 60, 5);

    const frames = sampleTimes(1.5, 3.5, 1 / 60);
    const energy = (track: CursorTrack): number => {
      let sum = 0;
      for (let i = 1; i < frames.length - 1; i++) {
        const d2 =
          track.positionAt(frames[i + 1]!).y - 2 * track.positionAt(frames[i]!).y + track.positionAt(frames[i - 1]!).y;
        sum += (d2 * FRAME.height) ** 2;
      }
      return sum;
    };
    expect(energy(smooth)).toBeLessThan(0.01 * energy(raw));

    // A causal follower would trail the line by roughly sigma (~0.12 s, ~45 px here).
    expect(Math.abs(smooth.positionAt(2.5).x - 0.5) * FRAME.width).toBeLessThan(1.5);
    const crossing = sampleTimes(1, 4, 0.0005).find((t) => smooth.positionAt(t).x >= 0.5);
    expect(crossing).toBeDefined();
    expect(Math.abs(crossing! - 2.5)).toBeLessThan(0.01);

    // Velocity comes from the smoothed track: 0.2 normalized units per second along x.
    expect(Math.abs(smooth.velocityAt(2.5).vx - 0.2)).toBeLessThan(0.01);
    const settled = smooth.velocityAt(4.9);
    expect(Math.abs(settled.vx) + Math.abs(settled.vy)).toBeLessThan(1e-9);
  });
});

describe('click constraints (11.3)', () => {
  it.each([0, 30, 60, 100])('every click lands on its recorded position at smoothing %i', (smoothing) => {
    for (const seed of [11, 12, 13]) {
      const track = build(session(seed), smoothing);
      expect(track.clicks.length).toBeGreaterThan(20);
      for (const click of track.clicks) {
        expect(pxDistance(track.positionAt(click.t), click)).toBeLessThan(1e-6);
      }
    }
  });

  it.each([30, 60, 100])('hits rapid clicks 80 ms apart at smoothing %i', (smoothing) => {
    const targets = [
      [0.2, 0.2],
      [0.6, 0.3],
      [0.6, 0.3],
      [0.3, 0.8],
      [0.9, 0.9],
    ] as const;
    const events: InputEvent[] = [move(0, 0.5, 0.5)];
    targets.forEach(([x, y], i) => {
      const t = 1 + i * 0.08;
      events.push(move(t - 0.02, x, y), down(t, x, y), up(t + 0.03, x, y));
    });
    events.push(move(2, 0.1, 0.9));
    const track = build(events, smoothing, 3);
    expect(track.clicks).toHaveLength(targets.length);
    for (const click of track.clicks) {
      expect(pxDistance(track.positionAt(click.t), click)).toBeLessThan(1e-6);
    }
  });

  it.each([60, 100])('stays on the click point during a press-and-hold at smoothing %i', (smoothing) => {
    const target = { x: 0.6, y: 0.4 };
    const events: InputEvent[] = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      events.push(move(0.6 + 0.4 * u, 0.1 + (target.x - 0.1) * u, 0.8 + (target.y - 0.8) * u));
    }
    events.push(down(1, target.x, target.y), up(2, target.x, target.y));
    for (let i = 1; i <= 18; i++) events.push(move(2 + i / 60, target.x + (0.3 * i) / 18, target.y + (0.5 * i) / 18));
    const track = build(events, smoothing, 3);
    for (const t of sampleTimes(1, 2, 0.001)) {
      expect(pxDistance(track.positionAt(t), target)).toBeLessThan(1e-6);
    }
    expect(track.velocityAt(1.5)).toEqual({ vx: 0, vy: 0 });
  });

  it.each([60, 100])('eases into a click target without overshoot at smoothing %i', (smoothing) => {
    // Rest at 0.2, straight glide to 0.6 between t = 1 and 1.5, stop, click 50 ms later.
    const events: InputEvent[] = [move(0, 0.2, 0.5)];
    for (let i = 1; i <= 30; i++) events.push(move(1 + i / 60, 0.2 + (0.4 * i) / 30, 0.5));
    events.push(down(1.55, 0.6, 0.5), up(1.65, 0.6, 0.5));
    const track = build(events, smoothing, 3);
    let prev = -Infinity;
    for (const t of sampleTimes(0, 3, 0.001)) {
      const { x, y } = track.positionAt(t);
      expect(x).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(x).toBeLessThanOrEqual(0.6 + 1e-12);
      expect(y).toBeCloseTo(0.5, 12);
      prev = x;
    }
    // It comes to rest on the target by the time of the click.
    expect(Math.abs(track.velocityAt(1.55 - 1e-6).vx)).toBeLessThan(0.05);
  });

  it.each([60, 100])('does not drift back after the release while the cursor rests at smoothing %i', (smoothing) => {
    // Fast straight approach, click 30 ms after stopping, release, rest 1 s, then leave.
    const target = { x: 0.7, y: 0.6 };
    const events: InputEvent[] = [move(0, 0.1, 0.2)];
    for (let i = 1; i <= 12; i++) {
      events.push(move(1 + i / 60, 0.1 + ((target.x - 0.1) * i) / 12, 0.2 + ((target.y - 0.2) * i) / 12));
    }
    const stop = 1 + 12 / 60;
    events.push(down(stop + 0.03, target.x, target.y), up(stop + 0.11, target.x, target.y));
    const leave = stop + 1.11;
    for (let i = 1; i <= 12; i++) events.push(move(leave + i / 60, target.x - (0.4 * i) / 12, target.y));
    const track = build(events, smoothing, 4);

    let far = 0;
    let worstReturn = 0;
    for (const t of sampleTimes(stop + 0.11, leave + 0.2, 0.001)) {
      const d = pxDistance(track.positionAt(t), target);
      far = Math.max(far, d);
      worstReturn = Math.max(worstReturn, far - d);
    }
    expect(worstReturn).toBeLessThan(0.01);
    // Zero-phase anticipation: the cursor starts to leave before the raw cursor does.
    expect(pxDistance(track.positionAt(leave), target)).toBeGreaterThan(1);
  });
});

describe('edge cases', () => {
  it.each([0, 60])('handles an empty log at smoothing %i', (smoothing) => {
    const track = build([], smoothing, 10);
    expect(track.positionAt(1)).toEqual({ x: 0.5, y: 0.5 });
    expect(track.rawPositionAt(1)).toEqual({ x: 0.5, y: 0.5 });
    expect(track.velocityAt(1)).toEqual({ vx: 0, vy: 0 });
    expect(track.outsideAt(1)).toBe(false);
    expect(track.buttonDownAt(1)).toBeNull();
    expect(track.stillDurationAt(2)).toBe(2);
    expect(track.clicks).toEqual([]);
  });

  it('ignores logs without pointer events', () => {
    const track = build([{ t: 1, type: 'key', action: 'down', code: 'KeyA', mods: { ctrl: false, alt: false, shift: false, meta: false } }], 60, 5);
    expect(track.positionAt(2)).toEqual({ x: 0.5, y: 0.5 });
    expect(track.clicks).toEqual([]);
  });

  it.each([0, 60, 100])('holds a single event everywhere at smoothing %i', (smoothing) => {
    const track = build([move(1, 0.3, 0.7)], smoothing, 5);
    for (const t of [-1, 0, 1, 2.5, 5, 9]) {
      expect(track.positionAt(t)).toEqual({ x: 0.3, y: 0.7 });
      expect(track.velocityAt(t)).toEqual({ vx: 0, vy: 0 });
    }
  });

  it('hits a lone click', () => {
    const track = build([down(1, 0.4, 0.6)], 100, 5);
    expect(track.positionAt(1)).toEqual({ x: 0.4, y: 0.6 });
    expect(track.positionAt(4)).toEqual({ x: 0.4, y: 0.6 });
  });
});

describe('state queries', () => {
  it('stillDurationAt counts from the last motion or button event', () => {
    const events: InputEvent[] = [
      move(0, 0.1, 0.1),
      move(0.5, 0.2, 0.2),
      { t: 1, type: 'wheel', dx: 0, dy: -120, x: 0.2, y: 0.2, outside: false },
      down(2, 0.2, 0.2),
      up(2.1, 0.2, 0.2),
      move(2.2, 0.2, 0.2),
    ];
    const track = build(events, 60, 5);
    expect(track.stillDurationAt(-1)).toBe(0);
    expect(track.stillDurationAt(0.4)).toBeCloseTo(0.4, 12);
    expect(track.stillDurationAt(0.9)).toBeCloseTo(0.4, 12);
    expect(track.stillDurationAt(1.5)).toBeCloseTo(1.0, 12);
    expect(track.stillDurationAt(2.05)).toBeCloseTo(0.05, 12);
    expect(track.stillDurationAt(2.5)).toBeCloseTo(0.4, 12);
  });

  it('buttonDownAt reports the held button, the latest press first', () => {
    const events: InputEvent[] = [
      move(0, 0.5, 0.5),
      up(0.5, 0.5, 0.5, 'middle'),
      down(2, 0.5, 0.5, 'left'),
      down(2.05, 0.5, 0.5, 'right'),
      up(2.08, 0.5, 0.5, 'left'),
      up(2.1, 0.5, 0.5, 'right'),
    ];
    const track = build(events, 0, 3);
    expect(track.buttonDownAt(1.99)).toBeNull();
    expect(track.buttonDownAt(2)).toBe('left');
    expect(track.buttonDownAt(2.06)).toBe('right');
    expect(track.buttonDownAt(2.09)).toBe('right');
    expect(track.buttonDownAt(2.1)).toBeNull();
    expect(track.clicks.map((c) => c.button)).toEqual(['left', 'right']);
  });

  it('outsideAt follows the latest raw sample', () => {
    const track = build([move(0, -0.1, 0.5, true), move(1, 0.1, 0.5, false)], 60, 2);
    expect(track.outsideAt(-1)).toBe(true);
    expect(track.outsideAt(0.5)).toBe(true);
    expect(track.outsideAt(1)).toBe(false);
  });
});

describe('determinism', () => {
  it('gives the same answers in any query order and across rebuilds', () => {
    const events = session(21);
    const track = build(events, 60);
    const rnd = mulberry32(99);
    const times = Array.from({ length: 3000 }, () => -1 + rnd() * (lastTime(events) + 2));
    times.sort((a, b) => a - b);
    const shuffled = times.map((t, i) => ({ t, i }));
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    const inOrder = times.map((t) => [track.positionAt(t), track.velocityAt(t)]);
    const rebuilt = build(events, 60);
    for (const { t, i } of shuffled) {
      expect([rebuilt.positionAt(t), rebuilt.velocityAt(t)]).toEqual(inOrder[i]);
      expect([track.positionAt(t), track.velocityAt(t)]).toEqual(inOrder[i]);
    }
  });
});

describe('properties', () => {
  /** Light check of Property 15 (formal test is task 6.7): random logs, every click within 1 px. */
  it('lands every click within 1 px for random logs', () => {
    const step = fc.record({
      dtMs: fc.integer({ min: 1, max: 400 }),
      kind: fc.constantFrom('move', 'move', 'move', 'down', 'up', 'wheel'),
      stay: fc.boolean(),
      x: fc.double({ min: -0.2, max: 1.2, noNaN: true }),
      y: fc.double({ min: -0.2, max: 1.2, noNaN: true }),
      button: fc.constantFrom<MouseButton>('left', 'right', 'middle'),
    });
    assertProperty(
      fc.property(
        fc.array(step, { maxLength: 80 }),
        fc.integer({ min: 0, max: 100 }),
        fc.record({ width: fc.integer({ min: 320, max: 7680 }), height: fc.integer({ min: 240, max: 4320 }) }),
        (steps, smoothing, frameSize) => {
          let t = 0;
          let x = 0.5;
          let y = 0.5;
          const events: InputEvent[] = steps.map((s) => {
            t += s.dtMs / 1000;
            if (!s.stay) {
              x = s.x;
              y = s.y;
            }
            const outside = x < 0 || x > 1 || y < 0 || y > 1;
            if (s.kind === 'down' || s.kind === 'up') return { t, type: s.kind, button: s.button, x, y, outside };
            if (s.kind === 'wheel') return { t, type: 'wheel', dx: 0, dy: 120, x, y, outside };
            return { t, type: 'move', x, y, outside };
          });
          const track = buildCursorTrack(events, { smoothing, frameSize, duration: t });
          for (const click of track.clicks) {
            const p = track.positionAt(click.t);
            expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
            expect(pxDistance(p, click, frameSize)).toBeLessThanOrEqual(1);
          }
        },
      ),
    );
  });
});

describe('performance', () => {
  it('builds 10 minutes of 60 Hz moves at smoothing 100 quickly', () => {
    const rnd = mulberry32(5);
    const events: InputEvent[] = [];
    let x = 0.5;
    let y = 0.5;
    for (let i = 0; i < 600 * 60; i++) {
      const t = i / 60;
      x = Math.min(1, Math.max(0, x + (rnd() - 0.5) * 0.01));
      y = Math.min(1, Math.max(0, y + (rnd() - 0.5) * 0.01));
      events.push(move(t, x, y));
      if (i % 300 === 150) events.push(down(t + 0.004, x, y), up(t + 0.012, x, y));
    }
    build(events, 100, 600); // warm-up
    const start = performance.now();
    const track = build(events, 100, 600);
    const elapsed = performance.now() - start;
    console.log(`cursorTrack: built 10 min of 60 Hz moves at smoothing 100 in ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(1500);
    expect(track.clicks).toHaveLength(120);
  });
});
