import { describe, expect, it, vi } from 'vitest';
import { createConfirmedSaves } from './confirmedSaves';

const accept = async (): Promise<string | undefined> => undefined;

describe('confirmed save queue', () => {
  it('does not let an older accepted update authorize a newer rejected snapshot', async () => {
    const releases: ((failure?: string) => void)[] = [];
    const report = vi.fn();
    const write = vi.fn((_snapshot: number) => new Promise<string | undefined>((resolve) => releases.push(resolve)));
    const flush = vi.fn(accept);
    const queue = createConfirmedSaves(write, flush, report);
    const first = queue.enqueue(1);
    const second = queue.enqueue(2);
    await Promise.resolve();
    expect(write.mock.calls).toEqual([[1]]);
    const barrier = queue.settled();
    releases[0]!();
    await first;
    expect(report).not.toHaveBeenCalled();
    expect(write.mock.calls).toEqual([[1], [2]]);
    releases[1]!('update rejected');
    await second;
    expect(await barrier).toBe(false);
    expect(flush).not.toHaveBeenCalled();
    expect(report).toHaveBeenLastCalledWith('update rejected');
    const retry = queue.retry(2);
    await Promise.resolve();
    releases[2]!();
    expect(await retry).toBe(true);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenLastCalledWith('');
  });

  it('catches IPC rejection and keeps the queue usable', async () => {
    const report = vi.fn();
    const write = vi.fn(async (_snapshot: number): Promise<string | undefined> => undefined);
    write.mockRejectedValueOnce(new Error('offline'));
    const queue = createConfirmedSaves(write, accept, report);
    await queue.enqueue(3);
    expect(await queue.settled()).toBe(false);
    expect(await queue.retry(3)).toBe(true);
  });

  it('debounces persistence; retries failed disk writes without another model update', async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn(async (_snapshot: number): Promise<string | undefined> => undefined);
      const flush = vi.fn(accept).mockResolvedValueOnce('disk full');
      const report = vi.fn();
      const queue = createConfirmedSaves(write, flush, report);
      await queue.enqueue(1);
      await vi.advanceTimersByTimeAsync(1500);
      await queue.enqueue(2);
      await vi.advanceTimersByTimeAsync(1999);
      expect(flush).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenLastCalledWith('disk full');
      expect(await queue.retry(2)).toBe(true);
      expect(report).toHaveBeenLastCalledWith('');
      expect(write.mock.calls).toEqual([[1],[2]]);
    } finally { vi.useRealTimers(); }
  });

  it('ignores a late disk failure, and a barrier waits for the newest project', async () => {
    const releases: ((failure?: string) => void)[] = [];
    const report = vi.fn();
    const flush = vi.fn(() => new Promise<string | undefined>((resolve) => releases.push(resolve)));
    const q = createConfirmedSaves(accept, flush, report);
    await q.enqueue(1);
    const pending = q.settled();
    await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
    await q.enqueue(2);
    releases[0]!('obsolete failure');
    await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(2));
    expect(report).not.toHaveBeenCalled();
    releases[1]!();
    expect(await pending).toBe(true);
    expect(report).toHaveBeenCalledExactlyOnceWith('');
  });
});
