import { describe, expect, it } from 'vitest';
import { createDefaultProject, type ProjectModel } from '../../domain/model';
import type { MediaKey } from '../../shared/project';
import { createProjectInvokeHandlers, type ProjectDialogs, type ProjectIpcStore } from './ipcHandlers';
import { flushProjectsBeforeQuit } from './flushOnQuit';

const ID = '3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f';
const PENDING = '9d7c6b5a-4f3e-4d2c-8b1a-0f9e8d7c6b5a';

function recordingStore() {
  const calls: Array<[string, ...unknown[]]> = [];
  const store: ProjectIpcStore = {
    resolveMedia: async () => undefined,
    update: (projectId, project) => {
      calls.push(['update', projectId, project]);
      return { ok: true };
    },
    flush: async (projectId) => {
      calls.push(['flush', projectId]);
      return { ok: true };
    },
    close: async (projectId) => {
      calls.push(['close', projectId]);
      return { ok: true };
    },
    open: async (dir) => {
      calls.push(['open', dir]);
      return { ok: false, reason: 'not_found', errors: [] };
    },
    allowDir: async (dir) => {
      calls.push(['allowDir', dir]);
    },
    relinkMedia: async (pendingId, key, pick) => {
      const picked = await pick({ key, dir: 'C:\\Projects\\Demo', ref: 'media/screen.mp4' });
      calls.push(['relinkMedia', pendingId, key, picked]);
      return { ok: false, reason: 'canceled', errors: [] };
    },
    dropMissingTrack: async (pendingId, key) => {
      calls.push(['dropMissingTrack', pendingId, key]);
      return { ok: false, reason: 'required', errors: [] };
    },
    finishOpen: async (pendingId) => {
      calls.push(['finishOpen', pendingId]);
      return { ok: false, reason: 'not_found', errors: [] };
    },
    cancelOpen: async (pendingId) => {
      calls.push(['cancelOpen', pendingId]);
    },
  };
  return { store, calls };
}

/** Fake native dialogs: answer with fixed paths and record what was asked. */
function fakeDialogs(folder: string | undefined, file: string | undefined) {
  const asked: Array<[string, ...unknown[]]> = [];
  const dialogs: ProjectDialogs<null> = {
    pickProjectFolder: async () => {
      asked.push(['folder']);
      return folder;
    },
    pickMediaFile: async (_event, key: MediaKey, defaultDir: string) => {
      asked.push(['file', key, defaultDir]);
      return file;
    },
  };
  return { dialogs, asked };
}

const project: ProjectModel = createDefaultProject({
  media: { screen: 'media/screen.mp4' },
  sourceFrame: { width: 1920, height: 1080 },
  duration: 10,
  inputLogRef: 'events.jsonl',
});

describe('createProjectInvokeHandlers', () => {
  const { store, calls } = recordingStore();
  const handlers = createProjectInvokeHandlers<null>(store, fakeDialogs(undefined, undefined).dialogs);

  it('passes well-formed arguments through to the store', async () => {
    const updateArgs = handlers['project:update'].parseArgs([ID, project]);
    expect(handlers['project:update'].handle(null, ...updateArgs)).toEqual({ ok: true });
    await handlers['project:flush'].handle(null, ...handlers['project:flush'].parseArgs([ID]));
    await handlers['project:close'].handle(null, ...handlers['project:close'].parseArgs([ID]));
    await handlers['project:openPath'].handle(null, ...handlers['project:openPath'].parseArgs(['C:\\Projects\\Demo']));
    expect(calls).toEqual([
      ['update', ID, project],
      ['flush', ID],
      ['close', ID],
      ['open', 'C:\\Projects\\Demo'],
    ]);
  });

  it('rejects malformed project ids, payloads and argument counts', () => {
    const update = handlers['project:update'].parseArgs;
    expect(() => update(['not-a-uuid', project])).toThrow(/Invalid arguments/);
    expect(() => update([ID, 'project'])).toThrow(/Invalid arguments/);
    expect(() => update([ID, null])).toThrow(/Invalid arguments/);
    expect(() => update([ID])).toThrow(/Invalid arguments/);
    expect(() => update([ID, project, 'extra'])).toThrow(/Invalid arguments/);
    expect(() => handlers['project:flush'].parseArgs([42])).toThrow(/Invalid arguments/);
    expect(() => handlers['project:close'].parseArgs([])).toThrow(/Invalid arguments/);
  });

  it('rejects empty folder paths and paths containing NUL', () => {
    const openPath = handlers['project:openPath'].parseArgs;
    expect(() => openPath([''])).toThrow(/Invalid arguments/);
    expect(() => openPath(['C:\\Projects\\a\0b'])).toThrow(/Invalid arguments/);
    expect(() => openPath([{ path: 'C:\\' }])).toThrow(/Invalid arguments/);
  });

  it('validates pending open ids and media keys', () => {
    for (const channel of ['project:relinkMedia', 'project:dropMissingTrack'] as const) {
      const parse = handlers[channel].parseArgs;
      expect(parse([PENDING, 'webcam'])).toEqual([PENDING, 'webcam']);
      expect(() => parse([PENDING, 'thumbnail'])).toThrow(/Invalid arguments/);
      expect(() => parse([PENDING, 'C:\\Windows\\evil.mp4'])).toThrow(/Invalid arguments/);
      expect(() => parse(['pending', 'screen'])).toThrow(/Invalid arguments/);
      expect(() => parse([PENDING])).toThrow(/Invalid arguments/);
      expect(() => parse([PENDING, 'screen', 'C:\\file.mp4'])).toThrow(/Invalid arguments/);
    }
    for (const channel of ['project:finishOpen', 'project:cancelOpen'] as const) {
      expect(handlers[channel].parseArgs([PENDING])).toEqual([PENDING]);
      expect(() => handlers[channel].parseArgs([42])).toThrow(/Invalid arguments/);
      expect(() => handlers[channel].parseArgs([])).toThrow(/Invalid arguments/);
    }
    // The renderer cannot pass a path to the open dialog.
    expect(handlers['project:openDialog'].parseArgs([])).toEqual([]);
    expect(() => handlers['project:openDialog'].parseArgs(['C:\\Projects'])).toThrow(/Invalid arguments/);
  });
});

describe('dialog channels', () => {
  it('openDialog allows the chosen folder before opening it, and answers null when cancelled', async () => {
    const chosen = recordingStore();
    const handlers = createProjectInvokeHandlers<null>(chosen.store, fakeDialogs('D:\\Elsewhere\\Demo', undefined).dialogs);
    expect(await handlers['project:openDialog'].handle(null)).toMatchObject({ ok: false, reason: 'not_found' });
    expect(chosen.calls).toEqual([
      ['allowDir', 'D:\\Elsewhere\\Demo'],
      ['open', 'D:\\Elsewhere\\Demo'],
    ]);

    const cancelled = recordingStore();
    const none = createProjectInvokeHandlers<null>(cancelled.store, fakeDialogs(undefined, undefined).dialogs);
    expect(await none['project:openDialog'].handle(null)).toBeNull();
    expect(cancelled.calls).toEqual([]);
  });

  it('relinkMedia shows the file dialog for the requested key, starting in the project folder', async () => {
    const { store, calls } = recordingStore();
    const { dialogs, asked } = fakeDialogs(undefined, 'E:\\Backup\\screen.mov');
    const handlers = createProjectInvokeHandlers<null>(store, dialogs);
    await handlers['project:relinkMedia'].handle(null, PENDING, 'screen');
    expect(asked).toEqual([['file', 'screen', 'C:\\Projects\\Demo']]);
    expect(calls).toEqual([['relinkMedia', PENDING, 'screen', 'E:\\Backup\\screen.mov']]);
  });
});

describe('flushProjectsBeforeQuit', () => {
  it('holds the first quit until every project is flushed, then quits', async () => {
    let listener: ((event: { preventDefault(): void }) => void) | undefined;
    let quits = 0;
    let prevented = 0;
    let releaseFlush!: () => void;
    const app = {
      on: (_event: 'before-quit', l: (event: { preventDefault(): void }) => void) => {
        listener = l;
      },
      quit: () => {
        quits++;
        listener?.({ preventDefault: () => prevented++ });
      },
    };
    const flushed = new Promise<void>((resolve) => {
      releaseFlush = resolve;
    });
    let flushCalls = 0;
    flushProjectsBeforeQuit(app, {
      flushAll: () => {
        flushCalls++;
        return flushed;
      },
    });

    listener?.({ preventDefault: () => prevented++ });
    listener?.({ preventDefault: () => prevented++ }); // second request while flushing
    expect(prevented).toBe(2);
    expect(flushCalls).toBe(1);
    expect(quits).toBe(0);

    releaseFlush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(quits).toBe(1);
    expect(prevented).toBe(2); // the final quit goes through
  });
});
