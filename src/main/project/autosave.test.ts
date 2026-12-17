import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutosaveScheduler } from './autosave';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Records saves and how many ran at the same time; each save waits for `gate` if set. */
function recordingSaver() {
  const saved: string[] = [];
  let active = 0;
  let maxActive = 0;
  const gates: Deferred[] = [];
  let holdSaves = false;
  const save = async (snapshot: string) => {
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      if (holdSaves) {
        const gate = deferred();
        gates.push(gate);
        await gate.promise;
      }
      saved.push(snapshot);
    } finally {
      active--;
    }
  };
  return {
    save,
    saved,
    gates,
    get maxActive() {
      return maxActive;
    },
    hold(value: boolean) {
      holdSaves = value;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createAutosaveScheduler', () => {
  it('coalesces a burst of changes into one save of the latest snapshot', async () => {
    const saver = recordingSaver();
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });

    for (const [i, snapshot] of ['a', 'b', 'c', 'd'].entries()) {
      if (i > 0) await vi.advanceTimersByTimeAsync(300);
      scheduler.markDirty(snapshot);
    }
    await vi.advanceTimersByTimeAsync(2000);

    expect(saver.saved).toEqual(['d']);
    expect(scheduler.dirty).toBe(false);
  });

  it('saves exactly 2 s after the last change (trailing debounce)', async () => {
    const saver = recordingSaver();
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });

    scheduler.markDirty('first');
    await vi.advanceTimersByTimeAsync(1500);
    scheduler.markDirty('second');
    await vi.advanceTimersByTimeAsync(1999);
    expect(saver.saved).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(saver.saved).toEqual(['second']);
  });

  it('never runs two saves at once and writes the latest snapshot after the running one', async () => {
    const saver = recordingSaver();
    saver.hold(true);
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });

    scheduler.markDirty('v1');
    await vi.advanceTimersByTimeAsync(2000);
    expect(saver.gates).toHaveLength(1); // v1 is being written

    scheduler.markDirty('v2');
    scheduler.markDirty('v3');
    await vi.advanceTimersByTimeAsync(2000); // timer fires while v1 is still running
    expect(saver.gates).toHaveLength(1);

    saver.hold(false);
    saver.gates[0]?.resolve();
    await scheduler.flush(); // waits for the running loop; nothing else is pending

    expect(saver.saved).toEqual(['v1', 'v3']);
    expect(saver.maxActive).toBe(1);
  });

  it('flush saves pending data immediately and cancels the timer', async () => {
    const saver = recordingSaver();
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });

    scheduler.markDirty('pending');
    await scheduler.flush();
    expect(saver.saved).toEqual(['pending']);

    await vi.advanceTimersByTimeAsync(5000);
    expect(saver.saved).toEqual(['pending']);

    await scheduler.flush(); // nothing pending: no extra write
    expect(saver.saved).toEqual(['pending']);
  });

  it('flush waits for a running save and then writes newer data', async () => {
    const saver = recordingSaver();
    saver.hold(true);
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });

    scheduler.markDirty('old');
    await vi.advanceTimersByTimeAsync(2000);
    scheduler.markDirty('new');

    let flushed = false;
    const flushing = scheduler.flush().then(() => {
      flushed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed).toBe(false);

    saver.hold(false);
    saver.gates[0]?.resolve();
    await flushing;

    expect(saver.saved).toEqual(['old', 'new']);
    expect(saver.maxActive).toBe(1);
  });

  it('flush never returns before an update arriving during the actual write', async () => {
    const saver = recordingSaver();
    saver.hold(true);
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });
    scheduler.markDirty('old');
    const flushing = scheduler.flush();
    expect(saver.gates).toHaveLength(1);
    scheduler.markDirty('new');
    saver.hold(false);
    saver.gates[0]?.resolve();
    await flushing;
    expect(saver.saved).toEqual(['old', 'new']);
    expect(scheduler.dirty).toBe(false);
    expect(saver.maxActive).toBe(1);
  });

  it('reports failures, keeps the data dirty and retries on the next flush', async () => {
    const errors: unknown[] = [];
    let fail = true;
    const saved: string[] = [];
    const scheduler = createAutosaveScheduler({
      delayMs: 2000,
      save: async (snapshot: string) => {
        if (fail) throw new Error('disk full');
        saved.push(snapshot);
      },
      onError: (error) => errors.push(error),
    });

    scheduler.markDirty('data');
    await vi.advanceTimersByTimeAsync(2000);
    expect(errors).toHaveLength(1);
    expect(scheduler.dirty).toBe(true);

    await expect(scheduler.flush()).rejects.toThrow('disk full');
    expect(errors).toHaveLength(2);

    fail = false;
    await scheduler.flush();
    expect(saved).toEqual(['data']);
    expect(scheduler.dirty).toBe(false);
  });

  it('dispose drops pending data, ignores later changes and waits for a running save', async () => {
    const saver = recordingSaver();
    const scheduler = createAutosaveScheduler({ delayMs: 2000, save: saver.save });

    scheduler.markDirty('dropped');
    await scheduler.dispose();
    scheduler.markDirty('ignored');
    await vi.advanceTimersByTimeAsync(5000);
    expect(saver.saved).toEqual([]);

    const running = recordingSaver();
    running.hold(true);
    const second = createAutosaveScheduler({ delayMs: 2000, save: running.save });
    second.markDirty('in flight');
    await vi.advanceTimersByTimeAsync(2000);

    let disposed = false;
    const disposing = second.dispose().then(() => {
      disposed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(disposed).toBe(false);

    running.gates[0]?.resolve();
    await disposing;
    expect(running.saved).toEqual(['in flight']);
  });
});
