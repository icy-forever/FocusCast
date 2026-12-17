import { describe, expect, it, vi } from 'vitest';
import { createConfirmedSaves } from './confirmedSaves';

describe('confirmed save queue', () => {
  it('does not let an older successful write authorize a newer pending snapshot', async () => {
    const releases: ((failure?: string) => void)[] = [];
    const report = vi.fn();
    const write = vi.fn((_snapshot: number) => new Promise<string | undefined>((resolve) => releases.push(resolve)));
    const queue = createConfirmedSaves(write, report);
    const first = queue.enqueue(1);
    const second = queue.enqueue(2);
    await Promise.resolve();
    expect(write.mock.calls).toEqual([[1]]);
    const barrier = queue.settled();
    releases[0]!();
    await first;
    expect(report).not.toHaveBeenCalled();
    expect(write.mock.calls).toEqual([[1], [2]]);
    releases[1]!('disk full');
    await second;
    expect(await barrier).toBe(false);
    expect(report).toHaveBeenLastCalledWith('disk full');
    const retry = queue.enqueue(2);
    await Promise.resolve();
    releases[2]!();
    await retry;
    expect(await queue.settled()).toBe(true);
    expect(report).toHaveBeenLastCalledWith('');
  });
  it('catches IPC rejection and keeps the queue usable', async () => {
    const report = vi.fn();
    const write = vi.fn(async (_snapshot: number): Promise<string | undefined> => undefined);
    write.mockRejectedValueOnce(new Error('offline'));
    const queue = createConfirmedSaves(write, report);
    await queue.enqueue(3);
    expect(await queue.settled()).toBe(false);
    await queue.enqueue(3);
    expect(await queue.settled()).toBe(true);
  });
});
