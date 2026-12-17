import { readFile, rename, writeFile } from 'node:fs/promises';
import { DEFAULT_RECORDING_SHORTCUTS, type RecordingRequest, type RecordingShortcuts, type ShortcutSettings } from '../../shared/recording';
import type { RecordingController } from './controller';

export interface ShortcutPort {
  register(accelerator: string, action: () => void): boolean;
  unregister(accelerator: string): void;
}

type Bindings = Required<RecordingShortcuts>;

function normalized(value: string): string {
  const pieces = value.replaceAll(/\s/g, '').split('+');
  const key = pieces.pop()?.toUpperCase() ?? '';
  const modifiers = pieces.map((v) => v.toLowerCase());
  if (!/^(?:[A-Z0-9]|F[1-9]|F1[0-9]|F2[0-4])$/.test(key) ||
      !modifiers.some((s) => s === 'ctrl' || s === 'alt' || s === 'super') ||
      modifiers.length !== new Set(modifiers).size || modifiers.some((s) => !['ctrl', 'alt', 'shift', 'super'].includes(s))) {
    throw new Error('使用 Ctrl、Alt 或 Super 加字母、数字或 F1–F24，例如 Ctrl+Shift+R。');
  }
  const names = ['Ctrl', 'Alt', 'Shift', 'Super'].filter((s) => modifiers.includes(s.toLowerCase()));
  return [...names, key].join('+');
}

/** Keep the existing settings on conflict. A migrated mark binding must not break Start/Stop. */
export function createRecordingShortcuts(port: ShortcutPort, controller: RecordingController, file?: string) {
  let current: Bindings = DEFAULT_RECORDING_SHORTCUTS;
  const registered = new Map<keyof Bindings, string>();
  let armed: RecordingRequest | null = null;
  let disposed = false;
  let retainedNotice: string | undefined;
  let queue = Promise.resolve<unknown>(undefined);
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const op = queue.then(fn, fn);
    queue = op.catch(() => undefined);
    return op;
  };

  function action(key: keyof Bindings): void {
    const state = controller.status().phase;
    if (key === 'record') {
      if (state === 'recording' || state === 'paused') void controller.command('stop').catch(() => undefined);
      else if (armed && ['idle', 'saved', 'error'].includes(state)) void controller.start(armed).catch(() => undefined);
    } else if (key === 'pause' && (state === 'recording' || state === 'paused')) {
      void controller.command(state === 'recording' ? 'pause' : 'resume').catch(() => undefined);
    } else if (key === 'mark' && state === 'recording') {
      void controller.command('mark').catch(() => undefined);
    }
  }

  function unregisterOwned(): void {
    for (const accelerator of registered.values()) port.unregister(accelerator);
    registered.clear();
  }
  function register(key: keyof Bindings, value: string): void {
    if (!value) return; // empty marker shortcut is explicitly disabled
    if (!port.register(value, () => action(key))) throw new Error(value + ' 已被系统或其他应用占用。');
    registered.set(key, value);
  }
  function registerSet(value: Bindings, allowUnavailableMark = false): string | undefined {
    register('record', value.record);
    register('pause', value.pause);
    try { register('mark', value.mark); }
    catch (error) { if (!allowUnavailableMark) throw error; return String((error as Error).message); }
  }

  function snapshot(notice: string | undefined = retainedNotice): ShortcutSettings {
    return { shortcuts: current, active: registered.has('record') && registered.has('pause'),
      markActive: registered.has('mark'), ...(notice ? { notice } : {}) };
  }

  async function update(value: RecordingShortcuts, persist: boolean, migrating = false): Promise<ShortcutSettings> {
    if (disposed) return snapshot();
    let next: Bindings;
    try {
      const mark = value.mark ?? current.mark;
      next = { record: normalized(value.record), pause: normalized(value.pause), mark: mark.trim() ? normalized(mark) : '' };
      const unique = Object.values(next).filter(Boolean);
      if (new Set(unique).size !== unique.length) throw new Error('录制、暂停和标记不能使用同一个快捷键。');
    } catch (error) {
      return snapshot(error instanceof Error ? error.message : '快捷键无效。');
    }
    const previous = current;
    const wasActive = registered.has('record') && registered.has('pause');
    if (!wasActive || (next.mark && !registered.has('mark')) ||
        next.record !== current.record || next.pause !== current.pause || next.mark !== current.mark) {
      unregisterOwned();
      try {
        retainedNotice = registerSet(next, migrating);
        current = next;
      } catch (error) {
        unregisterOwned();
        if (wasActive) {
          try { retainedNotice = registerSet(previous, true); } catch { unregisterOwned(); }
        }
        return snapshot(error instanceof Error ? error.message : '快捷键注册失败。');
      }
    }
    if (persist && file) {
      try {
        await writeFile(file + '.tmp', JSON.stringify(current));
        await rename(file + '.tmp', file);
      } catch {
        return snapshot('快捷键本次已生效，但无法保存下次启动设置。');
      }
    }
    return snapshot();
  }
  return {
    arm: (request: RecordingRequest | null) => { armed = request; },
    init: () => run(async () => {
      let config: RecordingShortcuts = current;
      if (file) {
        try {
          const old = JSON.parse(await readFile(file, 'utf8')) as Partial<RecordingShortcuts> | null;
          if (old && typeof old.record === 'string' && typeof old.pause === 'string') {
            // A previous recording binding might already be the newly introduced default.
            const existing = [normalized(old.record), normalized(old.pause)];
            config = { record: old.record, pause: old.pause, mark: typeof old.mark === 'string'
              ? old.mark : existing.includes(DEFAULT_RECORDING_SHORTCUTS.mark) ? '' : DEFAULT_RECORDING_SHORTCUTS.mark };
          }
        } catch { /* fall back to defaults */ }
      }
      return update(config, false, true);
    }),
    settings: (value?: RecordingShortcuts) => run(() => value ? update(value, true) : Promise.resolve(snapshot())),
    dispose: () => { armed = null; disposed = true; unregisterOwned(); },
  };
}

export type RecordingShortcutManager = ReturnType<typeof createRecordingShortcuts>;
