import { describe, expect, it } from 'vitest';
import {
  calibrateQpc,
  createRecordingClock,
  hrNsToQpcTicks,
  qpcFrequency,
  qpcNow,
  qpcTicksToHrNs,
  qpcToHrNs,
} from './clock';

const MS = 1_000_000n;
const S = 1_000_000_000n;

/** A clock driven by a mutable fake hr source, starting at an arbitrary large offset. */
function fakeClock(startAt = 5_000n * S) {
  let hr = startAt;
  const clock = createRecordingClock(() => hr);
  return {
    clock,
    advance(ns: bigint) {
      hr += ns;
    },
    get hr() {
      return hr;
    },
  };
}

describe('RecordingClock', () => {
  it('is 0 and maps nothing before start', () => {
    const { clock, hr } = fakeClock();
    expect(clock.isRunning()).toBe(false);
    expect(clock.isPaused()).toBe(false);
    expect(clock.now()).toBe(0);
    expect(clock.toSourceTime(hr)).toBeNull();
    expect(clock.pauses()).toEqual([]);
  });

  it('counts Source_Time from start', () => {
    const f = fakeClock();
    f.clock.start();
    const start = f.hr;
    expect(f.clock.now()).toBe(0);
    f.advance(1500n * MS);
    expect(f.clock.isRunning()).toBe(true);
    expect(f.clock.now()).toBe(1.5);
    expect(f.clock.toSourceTime(start)).toBe(0);
    expect(f.clock.toSourceTime(start - 1n)).toBeNull();
    expect(f.clock.toSourceTime(start + 250n * MS)).toBe(0.25);
    expect(f.clock.hrNow()).toBe(f.hr);
  });

  it('excludes paused time and freezes now() while paused', () => {
    const f = fakeClock();
    f.clock.start();
    const start = f.hr;
    f.advance(2n * S);
    f.clock.pause();
    const pauseAt = f.hr;
    expect(f.clock.isPaused()).toBe(true);
    expect(f.clock.isRunning()).toBe(true);
    f.advance(10n * S);
    expect(f.clock.now()).toBe(2);
    // Inside the pause [pauseAt, resume) nothing maps; a timestamp past "now" also maps to null.
    expect(f.clock.toSourceTime(pauseAt)).toBeNull();
    expect(f.clock.toSourceTime(pauseAt + 5n * S)).toBeNull();
    expect(f.clock.toSourceTime(f.hr + S)).toBeNull();
    f.clock.resume();
    const resumeAt = f.hr;
    expect(f.clock.isPaused()).toBe(false);
    expect(f.clock.now()).toBe(2);
    expect(f.clock.toSourceTime(resumeAt)).toBe(2);
    f.advance(500n * MS);
    expect(f.clock.now()).toBe(2.5);
    expect(f.clock.toSourceTime(pauseAt - 1n * S)).toBe(1);
    expect(f.clock.toSourceTime(start + 1n * S)).toBe(1);
    expect(f.clock.pauses()).toEqual([{ startHr: pauseAt, endHr: resumeAt }]);
  });

  it('handles several pauses', () => {
    const f = fakeClock();
    f.clock.start();
    f.advance(1n * S);
    f.clock.pause();
    f.advance(3n * S);
    f.clock.resume();
    f.advance(1n * S);
    f.clock.pause();
    f.advance(7n * S);
    f.clock.resume();
    f.advance(1n * S);
    expect(f.clock.now()).toBe(3);
    expect(f.clock.toSourceTime(f.hr)).toBe(3);
    expect(f.clock.pauses()).toHaveLength(2);
  });

  it('pause and resume are idempotent and ignored outside a recording', () => {
    const f = fakeClock();
    f.clock.pause();
    f.clock.resume();
    expect(f.clock.pauses()).toEqual([]);
    f.clock.start();
    f.advance(S);
    f.clock.pause();
    f.advance(S);
    f.clock.pause();
    expect(f.clock.pauses()).toHaveLength(1);
    f.clock.resume();
    f.clock.resume();
    expect(f.clock.pauses()).toHaveLength(1);
    expect(f.clock.now()).toBe(1);
  });

  it('stop freezes time, closes an open pause and maps later timestamps to null', () => {
    const f = fakeClock();
    f.clock.start();
    f.advance(4n * S);
    f.clock.pause();
    f.advance(S);
    f.clock.stop();
    const stopAt = f.hr;
    f.advance(S);
    expect(f.clock.isRunning()).toBe(false);
    expect(f.clock.isPaused()).toBe(false);
    expect(f.clock.now()).toBe(4);
    expect(f.clock.toSourceTime(stopAt)).toBeNull();
    expect(f.clock.pauses()).toEqual([{ startHr: stopAt - S, endHr: stopAt }]);
    f.clock.pause();
    f.clock.resume();
    f.clock.stop();
    expect(f.clock.pauses()).toHaveLength(1);
    expect(f.clock.now()).toBe(4);
  });

  it('refuses to start twice', () => {
    const f = fakeClock();
    f.clock.start();
    expect(() => f.clock.start()).toThrow(/twice/);
  });

  it('keeps sub-microsecond precision for long recordings', () => {
    const f = fakeClock();
    f.clock.start();
    f.advance(200n * 24n * 3600n * S + 123_456_789n); // 200 days: past 2^53 ns
    expect(f.clock.now()).toBeCloseTo(200 * 24 * 3600 + 0.123456789, 6);
  });

  it('maps timestamps monotonically outside pauses', () => {
    const f = fakeClock();
    f.clock.start();
    const start = f.hr;
    f.advance(S);
    f.clock.pause();
    f.advance(S);
    f.clock.resume();
    f.advance(S);
    let last = -1;
    for (let h = start; h <= f.hr; h += 10n * MS) {
      const t = f.clock.toSourceTime(h);
      if (t === null) continue;
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
    expect(last).toBeCloseTo(2, 9);
  });

  it('defaults to process.hrtime.bigint()', () => {
    const clock = createRecordingClock();
    const before = process.hrtime.bigint();
    const value = clock.hrNow();
    expect(value).toBeGreaterThanOrEqual(before);
    expect(value - before).toBeLessThan(S);
  });
});

describe('QPC conversion', () => {
  it('converts ticks to ns and back at 10 MHz', () => {
    const freq = 10_000_000n;
    expect(qpcTicksToHrNs(251_226_112_579n, freq)).toBe(25_122_611_257_900n);
    expect(hrNsToQpcTicks(25_122_611_257_900n, freq)).toBe(251_226_112_579n);
  });

  it('floors with an odd frequency and round-trips within one tick', () => {
    const freq = 3_579_545n; // ACPI PM timer
    const ticks = 987_654_321_987n;
    const ns = qpcTicksToHrNs(ticks, freq);
    const back = hrNsToQpcTicks(ns, freq);
    expect(ticks - back).toBeGreaterThanOrEqual(0n);
    expect(ticks - back).toBeLessThanOrEqual(1n);
  });

  it('rejects a non-positive frequency', () => {
    expect(() => qpcTicksToHrNs(1n, 0n)).toThrow(RangeError);
    expect(() => hrNsToQpcTicks(1n, -1n)).toThrow(RangeError);
  });

  it('calibrates against an injected counter and keeps the tightest bracket', () => {
    const freq = 10_000_000n;
    const offset = 42_000n; // hr = qpc_ns + 42 µs
    // Sample i: hr before = base, QPC read at base + w/2, hr after = base + w.
    const widths = [5000n, 300n, 2000n];
    let base = 1_000_000n * MS;
    let sample = 0;
    let secondRead = false;
    const width = () => widths[sample] ?? 100n;
    const readHr = () => {
      if (!secondRead) {
        secondRead = true;
        return base;
      }
      secondRead = false;
      const after = base + width();
      base = after + 1000n;
      sample++;
      return after;
    };
    const readQpc = () => hrNsToQpcTicks(base + width() / 2n - offset, freq);
    const calibration = calibrateQpc(readHr, 3, readQpc, freq);
    expect(calibration).not.toBeNull();
    expect(calibration?.frequency).toBe(freq);
    expect(calibration?.uncertaintyNs).toBe(150n);
    const error = (calibration?.offsetNs ?? 0n) - offset;
    expect(error < 0n ? -error : error).toBeLessThan(100n); // one 100 ns tick
    if (calibration) expect(qpcToHrNs(10n, calibration)).toBe(1000n + calibration.offsetNs);
  });

  it('returns null calibration without a counter', () => {
    expect(calibrateQpc(() => 0n, 4, () => null, 10_000_000n)).toBeNull();
    expect(calibrateQpc(() => 0n, 4, () => 1n, null)).toBeNull();
  });

  it.runIf(process.platform === 'win32')('matches process.hrtime on Windows (hrtime is QPC based)', () => {
    const ticks = qpcNow();
    const freq = qpcFrequency();
    expect(ticks).not.toBeNull();
    expect(freq).not.toBeNull();
    expect(freq ?? 0n).toBeGreaterThan(0n);
    const calibration = calibrateQpc();
    expect(calibration).not.toBeNull();
    const offset = calibration?.offsetNs ?? S;
    // Same time base: the offset is within a millisecond (in practice a few µs).
    expect(offset < 0n ? -offset : offset).toBeLessThan(MS);
  });
});
