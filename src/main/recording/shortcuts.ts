import { readFile, rename, writeFile } from 'node:fs/promises';
import type { RecordingRequest, RecordingShortcuts, ShortcutSettings } from '../../shared/recording';
import type { RecordingController } from './controller';

export interface ShortcutPort {
  register(accelerator: string, action: () => void): boolean;
  unregister(accelerator: string): void;
}

export const DEFAULT_RECORDING_SHORTCUTS: RecordingShortcuts = { record: 'Ctrl+Shift+R', pause: 'Ctrl+Shift+P' };
const keys = ['record', 'pause'] as const;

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

/** Keep the current pair if either newly requested accelerator conflicts. */
export function createRecordingShortcuts(
  port: ShortcutPort, controller: RecordingController, file?: string,
) {
  let current = DEFAULT_RECORDING_SHORTCUTS;
  let registered: string[] = [];
  let armed: RecordingRequest | null = null;
  let disposed = false;
  let queue = Promise.resolve<unknown>(undefined);
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const op = queue.then(fn, fn);
    queue = op.catch(() => undefined);
    return op;
  };

  function action(key: typeof keys[number]): void {
    const state = controller.status().phase;
    if (key === 'record') {
      if (state === 'recording' || state === 'paused') void controller.command('stop').catch(() => undefined);
      else if (armed && ['idle', 'saved', 'error'].includes(state)) void controller.start(armed).catch(() => undefined);
    } else if (state === 'recording' || state === 'paused') {
      void controller.command(state === 'recording' ? 'pause' : 'resume').catch(() => undefined);
    }
  }

  function unregisterOwned(): void {
    for (const key of registered) port.unregister(key);
    registered = [];
  }
  function registerPair(value: RecordingShortcuts): void {
    for (const key of keys) {
      if (!port.register(value[key], () => action(key))) throw new Error(`${value[key]} 已被系统或其他应用占用。`);
      registered.push(value[key]);
    }
  }

  async function update(value: RecordingShortcuts, persist: boolean): Promise<ShortcutSettings> {
    if (disposed) return { shortcuts: current, active: false };
    let next: RecordingShortcuts;
    try {
      next = { record: normalized(value.record), pause: normalized(value.pause) };
      if (next.record === next.pause) throw new Error('录制与暂停不能使用同一个快捷键。');
    } catch (error) {
      return { shortcuts: current, active: registered.length === 2, notice: error instanceof Error ? error.message : '快捷键无效。' };
    }
    const previous = current;
    const wasActive = registered.length === 2;
    if (!wasActive || next.record !== current.record || next.pause !== current.pause) {
      unregisterOwned();
      try {
        registerPair(next);
        current = next;
      } catch (error) {
        unregisterOwned();
        if (wasActive) {
          try { registerPair(previous); } catch { unregisterOwned(); }
        }
        return { shortcuts: previous, active: registered.length === 2, notice: error instanceof Error ? error.message : '快捷键注册失败。' };
      }
    }
    if (persist && file) {
      try {
        await writeFile(`${file}.tmp`, JSON.stringify(current));
        await rename(`${file}.tmp`, file);
      } catch {
        return { shortcuts: current, active: true, notice: '快捷键本次已生效，但无法保存下次启动设置。' };
      }
    }
    return { shortcuts: current, active: true };
  }
  return {
    arm: (request: RecordingRequest | null) => { armed = request; },
    init: () => run(async () => {
      let config = current;
      if (file) {
        try {
          const old = JSON.parse(await readFile(file, 'utf8')) as Partial<RecordingShortcuts> | null;
          if (old && typeof old.record === 'string' && typeof old.pause === 'string') config = { record: old.record, pause: old.pause };
        } catch { /* fall back to defaults */ }
      }
      return update(config, false);
    }),
    settings: (value?: RecordingShortcuts) => run(async (): Promise<ShortcutSettings> =>
      value ? update(value, true) : { shortcuts: current, active: registered.length === 2 }),
    dispose: () => { armed = null; disposed = true; unregisterOwned(); },
  };
}

export type RecordingShortcutManager = ReturnType<typeof createRecordingShortcuts>;
