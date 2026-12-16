import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import {
  changePresetLibrary, emptyPresetLibrary, listPresets, parsePreset, PresetLibrarySchema, serializePreset,
  type PresetAction, type PresetLibrary, type PresetMutation,
} from '../../domain/presets';
import type { Style } from '../../domain/model';
import { deepClone } from '../../domain/util/clone';
import type { PresetList, PresetResult } from '../../shared/presets';
import { errorCode, writeFileAtomic } from './atomicWrite';
import { nodeProjectFs } from './store';

const MAX_BYTES = 1024 * 1024;
async function loadJson(file: string): Promise<string> {
  if (extname(file).toLowerCase() !== '.json') throw new Error('请选择 JSON 预设文件。');
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('预设文件必须小于 1 MB。');
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > stat.size) throw new Error('读取时文件有变动，请重试。');
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await handle.close(); }
}

export function createPresetService(file: string) {
  let current: PresetLibrary | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const init = async (): Promise<PresetLibrary> => {
    if (current) return current;
    try {
      const raw = await readFile(file, 'utf8');
      if (Buffer.byteLength(raw) > MAX_BYTES) throw new Error('本地预设文件过大。');
      current = PresetLibrarySchema.parse(JSON.parse(raw) as unknown);
      return current;
    } catch (e) {
      if (errorCode(e) !== 'ENOENT') throw new Error('无法读取本地预设库。已保留原文件。');
      current = emptyPresetLibrary(); return current;
    }
  };
  const list = (lib: PresetLibrary): PresetList => ({
    presets: deepClone(listPresets(lib)) as PresetList['presets'], defaultId: lib.defaultId,
  });
  const queue = <T,>(run: () => Promise<T>): Promise<T> => {
    const work = chain.then(run);
    chain = work.catch(() => undefined);
    return work;
  };
  const apply = (action: PresetMutation): Promise<PresetResult> => queue(async () => {
    try {
      const result = changePresetLibrary(await init(), action, randomUUID);
      if (!result.ok) return result;
      await mkdir(dirname(file), { recursive: true });
      await writeFileAtomic(nodeProjectFs, file, JSON.stringify(result.library, null, 2) + '\n');
      current = result.library;
      return { ok: true, list: list(current), changed: true };
    } catch {
      return { ok: false, message: '无法保存本地预设库。原有预设未被覆盖。' };
    }
  });
  return {
    async list(): Promise<PresetResult> {
      return queue(async () => {
        try { return { ok: true, list: list(await init()) }; }
        catch { return { ok: false, message: '无法读取本地预设库。已保留原文件。' }; }
      });
    },
    mutate: (action: PresetAction) => apply(action),
    async importFrom(path: string): Promise<PresetResult> {
      try {
        const parsed = parsePreset(await loadJson(path));
        return parsed.ok ? apply({ type: 'import', preset: parsed.preset }) : parsed;
      } catch {
        return { ok: false, message: '无法读取该 JSON。请选择不超过 1 MB 的预设文件。' };
      }
    },
    async exportTo(id: string, path: string): Promise<PresetResult> {
      return queue(async () => {
        try {
          const lib = await init();
          const preset = listPresets(lib).find((p) => p.id === id);
          if (!preset || !basename(path)) return { ok: false, message: '找不到该预设或目标文件无效。' };
          const target = extname(path).toLowerCase() === '.json' ? path : path + '.json';
          await writeFile(target, serializePreset(preset), { flag: 'wx' });
          return { ok: true, list: list(lib) };
        } catch (e) {
          return { ok: false, message: errorCode(e) === 'EEXIST' ? '目标文件已存在，不会覆盖。' : '无法写出预设。' };
        }
      });
    },
    async defaultStyle(): Promise<Style | undefined> {
      return queue(async () => {
        const lib = await init().catch(() => undefined);
        if (!lib?.defaultId) return;
        const preset = listPresets(lib).find((p) => p.id === lib.defaultId);
        return preset ? deepClone(preset.style) as Style : undefined;
      });
    },
  };
}
export type PresetService = ReturnType<typeof createPresetService>;
