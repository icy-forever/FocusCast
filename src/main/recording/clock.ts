/**
 * The recording clock: single source of truth for Source_Time (Requirements 2.4, 3.4, 4.9).
 *
 * Every recorder (screen capture, audio, webcam, input hook) stamps its samples with a raw
 * monotonic timestamp from `hrNow()` and maps it to Source_Time with `toSourceTime()`. Source_Time
 * is the time since `start()` minus all paused time, so pauses leave no gap in any track.
 *
 * Raw timestamps are `process.hrtime.bigint()` nanoseconds. On Windows libuv derives hrtime from
 * QueryPerformanceCounter (QPC), the same counter that Windows Graphics Capture, Media Foundation
 * and WASAPI use for their sample timestamps. `qpcNow()`, `qpcTicksToHrNs()` and `calibrateQpc()`
 * convert QPC ticks to this clock's raw timestamps so frames stamped by the OS can be aligned.
 *
 * Interval convention: a pause covers [pause start, resume) and stopping covers [stop, ∞).
 * A raw timestamp inside either maps to null. `now()` is frozen at the pause or stop instant.
 */
import { queryPerformanceCounter, queryPerformanceFrequency } from '../native/win32';

export interface PauseSpan {
  /** Raw timestamp of `pause()`. */
  readonly startHr: bigint;
  /** Raw timestamp of `resume()` (or `stop()` while paused); null while the pause is ongoing. */
  readonly endHr: bigint | null;
}

export interface RecordingClock {
  /** Source_Time 0 = now. A clock is single-use: calling start() twice throws. */
  start(firstFrameHr?: bigint): void;
  /** Freezes Source_Time. No-op when not running or already paused. */
  pause(): void;
  /** Continues Source_Time from where it was paused. No-op when not paused. */
  resume(firstFrameHr?: bigint): void;
  /**
   * Ends the recording: Source_Time stays at the stop instant and later timestamps map to null.
   * Closes an ongoing pause. No-op before start or when already stopped.
   */
  stop(): void;
  /** True between start() and stop(), including while paused. */
  isRunning(): boolean;
  isPaused(): boolean;
  /** Current Source_Time in seconds; 0 before start, frozen while paused and after stop. */
  now(): number;
  /** Raw monotonic timestamp in nanoseconds (the injected source; process.hrtime.bigint()). */
  hrNow(): bigint;
  /**
   * Source_Time in seconds of a raw timestamp. Null before start, inside a pause, at or after
   * stop. Timestamps later than the present are mapped as if no further pause happens, except
   * that they map to null while the clock is paused.
   */
  toSourceTime(hrNs: bigint): number | null;
  /** Raw timestamp at which the initial or resumed run joined the project clock. */
  runStartHr(index: number): bigint | null;
  /** All pauses in order. */
  pauses(): readonly PauseSpan[];
}

const NS_PER_SECOND = 1_000_000_000n;

/** Creates a clock. `hr` returns monotonic nanoseconds; injectable for tests. */
export function createRecordingClock(hr: () => bigint = () => process.hrtime.bigint()): RecordingClock {
  let startHr: bigint | null = null;
  let stopHr: bigint | null = null;
  const spans: { startHr: bigint; endHr: bigint | null }[] = [];

  const currentPause = () => {
    const last = spans[spans.length - 1];
    return last !== undefined && last.endHr === null ? last : undefined;
  };

  /** Source_Time in ns for a raw timestamp that is not inside a pause or after stop. */
  function sourceNs(h: bigint): bigint | null {
    if (startHr === null || h < startHr) return null;
    if (stopHr !== null && h >= stopHr) return null;
    let paused = 0n;
    for (const span of spans) {
      if (h < span.startHr) break;
      if (span.endHr === null || h < span.endHr) return null;
      paused += span.endHr - span.startHr;
    }
    return h - startHr - paused;
  }

  /** Source_Time in ns at the instant `h`, taking the limit from the left at pause/stop edges. */
  function sourceNsFrozen(h: bigint): bigint {
    if (startHr === null) return 0n;
    let end = h;
    if (stopHr !== null && end > stopHr) end = stopHr;
    let paused = 0n;
    for (const span of spans) {
      if (end <= span.startHr) break;
      const spanEnd = span.endHr ?? end;
      if (end < spanEnd) {
        end = span.startHr;
        break;
      }
      paused += spanEnd - span.startHr;
    }
    const value = end - startHr - paused;
    return value > 0n ? value : 0n;
  }

  return {
    start(firstFrameHr) {
      if (startHr !== null) throw new Error('RecordingClock.start() called twice; create a new clock per recording');
      const at = hr();
      startHr = firstFrameHr !== undefined && firstFrameHr <= at ? firstFrameHr : at;
    },
    pause() {
      if (startHr === null || stopHr !== null || currentPause()) return;
      spans.push({ startHr: hr(), endHr: null });
    },
    resume(firstFrameHr) {
      if (stopHr !== null) return;
      const span = currentPause();
      if (span) {
        const at = hr();
        span.endHr = firstFrameHr !== undefined && span.startHr <= firstFrameHr && firstFrameHr <= at ? firstFrameHr : at;
      }
    },
    stop() {
      if (startHr === null || stopHr !== null) return;
      const at = hr();
      const span = currentPause();
      if (span) span.endHr = at;
      stopHr = at;
    },
    isRunning: () => startHr !== null && stopHr === null,
    isPaused: () => currentPause() !== undefined,
    now() {
      return nsToSeconds(sourceNsFrozen(hr()));
    },
    hrNow: () => hr(),
    runStartHr: (index) => index === 0 ? startHr : spans[index - 1]?.endHr ?? null,
    toSourceTime(hrNs) {
      const ns = sourceNs(hrNs);
      return ns === null ? null : nsToSeconds(ns);
    },
    pauses: () => spans.map((s) => ({ startHr: s.startHr, endHr: s.endHr })),
  };
}

function nsToSeconds(ns: bigint): number {
  // Split to keep full precision: Number(ns) alone is exact only below 2^53 ns (~104 days).
  return Number(ns / NS_PER_SECOND) + Number(ns % NS_PER_SECOND) / 1e9;
}

// ---------------------------------------------------------------------------------------------
// QueryPerformanceCounter alignment
// ---------------------------------------------------------------------------------------------

/** Current QPC tick count, or null when not on Windows / koffi unavailable. */
export function qpcNow(): bigint | null {
  return queryPerformanceCounter();
}

/** QPC ticks per second (10 MHz on current Windows), or null when unavailable. */
export function qpcFrequency(): bigint | null {
  return queryPerformanceFrequency();
}

/** QPC ticks -> nanoseconds on the QPC time base (floor). */
export function qpcTicksToHrNs(ticks: bigint, frequency: bigint): bigint {
  if (frequency <= 0n) throw new RangeError('QPC frequency must be positive');
  return (ticks * NS_PER_SECOND) / frequency;
}

/** Nanoseconds on the QPC time base -> QPC ticks (floor). Inverse of qpcTicksToHrNs up to rounding. */
export function hrNsToQpcTicks(ns: bigint, frequency: bigint): bigint {
  if (frequency <= 0n) throw new RangeError('QPC frequency must be positive');
  return (ns * frequency) / NS_PER_SECOND;
}

export interface QpcCalibration {
  readonly frequency: bigint;
  /** hrNs ≈ qpcTicksToHrNs(ticks) + offsetNs. About 0 on Windows, where hrtime is QPC-based. */
  readonly offsetNs: bigint;
  /** Half-width of the tightest hr-read bracket around a QPC read; bounds the offset error. */
  readonly uncertaintyNs: bigint;
}

/**
 * Measures the offset between QPC and a raw hr source by bracketing QPC reads between two hr
 * reads and keeping the tightest bracket. Null when QPC is unavailable.
 */
export function calibrateQpc(
  hr: () => bigint = () => process.hrtime.bigint(),
  samples = 16,
  readQpc: () => bigint | null = qpcNow,
  frequency: bigint | null = qpcFrequency(),
): QpcCalibration | null {
  if (frequency === null || frequency <= 0n) return null;
  let best: { offset: bigint; halfWidth: bigint } | null = null;
  for (let i = 0; i < Math.max(1, samples); i++) {
    const before = hr();
    const ticks = readQpc();
    const after = hr();
    if (ticks === null) return null;
    const halfWidth = (after - before) / 2n;
    const offset = before + halfWidth - qpcTicksToHrNs(ticks, frequency);
    if (best === null || halfWidth < best.halfWidth) best = { offset, halfWidth };
  }
  return best && { frequency, offsetNs: best.offset, uncertaintyNs: best.halfWidth };
}

/** QPC ticks -> raw hr timestamp of a RecordingClock, using a calibration. */
export function qpcToHrNs(ticks: bigint, calibration: QpcCalibration): bigint {
  return qpcTicksToHrNs(ticks, calibration.frequency) + calibration.offsetNs;
}
