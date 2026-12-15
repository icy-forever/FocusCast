/**
 * NTP-style offset between the renderer's `performance.now()` and the main process hr clock
 * (task 3.5, Requirement 2.4).
 *
 * A ping records t0 (renderer, before the invoke), the main clock reading `server` and t1
 * (renderer, after the reply). Assuming the reply took as long as the request, the main clock read
 * happened at (t0 + t1) / 2, so offset = server − (t0 + t1) / 2 with an error of at most rtt / 2.
 * Among recent samples the one with the smallest round trip is the most accurate.
 */

export interface PingSample {
  /** Renderer time before the request (ms). */
  readonly t0: number;
  /** Renderer time after the reply (ms). */
  readonly t1: number;
  /** Main hr clock in ms read while handling the request. */
  readonly server: number;
}

export interface OffsetEstimate {
  /** mainMs = rendererMs + offsetMs. */
  readonly offsetMs: number;
  /** Round trip of the chosen sample; the offset error is at most half of it. */
  readonly rttMs: number;
}

export function estimateOffset(samples: readonly PingSample[]): OffsetEstimate | null {
  let best: OffsetEstimate | null = null;
  for (const s of samples) {
    const rtt = s.t1 - s.t0;
    if (!(rtt >= 0) || !Number.isFinite(s.server)) continue;
    if (best === null || rtt < best.rttMs) best = { offsetMs: s.server - (s.t0 + s.t1) / 2, rttMs: rtt };
  }
  return best;
}

export interface ClockSync {
  /** Takes `count` pings back to back. */
  measure(count: number): Promise<void>;
  /** Re-pings every `intervalMs`; returns a function that stops it. */
  startPeriodic(intervalMs: number): () => void;
  /** Renderer ms → main hr ms. Throws before the first successful ping. */
  toMainMs(rendererMs: number): number;
  estimate(): OffsetEstimate | null;
}

export function createClockSync(
  ping: () => Promise<number>,
  now: () => number = () => performance.now(),
  windowSize = 16,
): ClockSync {
  const samples: PingSample[] = [];
  let current: OffsetEstimate | null = null;

  const once = async (): Promise<void> => {
    const t0 = now();
    const server = await ping();
    const t1 = now();
    samples.push({ t0, t1, server });
    if (samples.length > windowSize) samples.shift();
    current = estimateOffset(samples);
  };

  return {
    async measure(count) {
      for (let i = 0; i < count; i++) await once();
    },
    startPeriodic(intervalMs) {
      const id = setInterval(() => {
        once().catch((error: unknown) => console.warn('[recorder] clock ping failed', error));
      }, intervalMs);
      return () => clearInterval(id);
    },
    toMainMs(rendererMs) {
      if (!current) throw new Error('Clock offset not measured yet');
      return rendererMs + current.offsetMs;
    },
    estimate: () => current,
  };
}
