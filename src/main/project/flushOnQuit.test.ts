import { describe, expect, it, vi } from 'vitest';
import { authorizeExit, type ExitBlock, type ExitChoice } from './flushOnQuit';

describe('native quit decision', () => {
  it('waits for the renderer and disk before allowing release', async () => {
    let received!: (result: 'ready') => void;
    const flush = vi.fn(async () => true);
    const decide = vi.fn(async () => 'return' as const);
    const outcome = authorizeExit({ block: () => undefined, checkEditor: () => new Promise((resolve) => { received = resolve; }), flush, decide });
    expect(flush).not.toHaveBeenCalled();
    received('ready');
    expect(await outcome).toBe(true);
    expect(flush).toHaveBeenCalledOnce();
    expect(decide).not.toHaveBeenCalled();
  });

  it('stays alive on a rejected update and a failed write, retrying only after consent', async () => {
    const replies = ['retry','retry','return'] as const;
    const editor = vi.fn().mockResolvedValueOnce('unsaved').mockResolvedValue('ready');
    const flush = vi.fn(async () => false);
    const decide = vi.fn(async (): Promise<ExitChoice> => replies[decide.mock.calls.length - 1] ?? 'return');
    expect(await authorizeExit({ block: () => undefined, checkEditor: editor, flush, decide })).toBe(false);
    expect(editor).toHaveBeenCalledTimes(3);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(decide.mock.calls).toEqual([['unsaved'], ['unsaved'], ['unsaved']]);
  });

  it.each(['recording','recording-save','export','busy'] as const)('does not pretend %s can be discarded by an editor exit', async (reason) => {
    const editor = vi.fn(async () => 'ready' as const), flush = vi.fn(async () => true);
    expect(await authorizeExit({ block: () => reason, checkEditor: editor, flush, decide: async () => 'discard' })).toBe(false);
    expect(editor).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it('re-checks a recorder that changed while waiting for disk', async () => {
    let block: ExitBlock | undefined;
    const decide = vi.fn(async () => 'discard' as const);
    expect(await authorizeExit({
      block: () => block, checkEditor: async () => 'ready', decide,
      flush: async () => { block = 'recording-save'; return true; },
    })).toBe(false);
    expect(decide).toHaveBeenCalledWith('recording-save');
  });
  it('accepts a deliberate discard only for unsaved editing', async () => {
    expect(await authorizeExit({ block: () => undefined, checkEditor: async () => 'unsaved', flush: async () => false,
      decide: async () => 'discard',
    })).toBe(true);
  });
});
