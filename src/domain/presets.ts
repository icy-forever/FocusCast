/** Requirements 24.1–24.7: preset data and edits are independent of IO and renderer state. */
import { z } from 'zod';
import { createDefaultStyle, deepEqual, StyleSchema, type ProjectModel, type Style } from './model';
import { deepClone, deepFreeze, type DeepReadonly } from './util/clone';

const PresetId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const Name = z.string().trim().min(1).max(80);
export const PresetSchema = z.strictObject({ id: PresetId, name: Name, builtin: z.boolean(), style: StyleSchema });
export type Preset = z.infer<typeof PresetSchema>;

export const PresetActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('save'), name: Name, style: StyleSchema }),
  z.strictObject({ type: z.literal('rename'), id: PresetId, name: Name }),
  z.strictObject({ type: z.literal('delete'), id: PresetId }),
  z.strictObject({ type: z.literal('default'), id: PresetId.nullable() }),
]);
export type PresetAction = z.infer<typeof PresetActionSchema>;

export const PresetLibrarySchema = z.strictObject({
  version: z.literal(1),
  custom: z.array(PresetSchema.extend({ builtin: z.literal(false) })).max(100),
  defaultId: PresetId.nullable(),
}).superRefine((library, error) => {
  const ids = new Set<string>(BUILTIN_PRESETS.map((p) => p.id));
  library.custom.forEach((p, index) => {
    if (ids.has(p.id)) error.addIssue({ code: 'custom', path: ['custom', index], message: 'Repeated preset id' });
    ids.add(p.id);
  });
  if (library.defaultId !== null && !ids.has(library.defaultId))
    error.addIssue({ code: 'custom', path: ['defaultId'], message: 'Default preset is missing' });
});
export type PresetLibrary = z.infer<typeof PresetLibrarySchema>;
export type PresetMutation = PresetAction | { readonly type: 'import'; readonly preset: Preset };
export type PresetChange = { readonly ok: true; readonly library: PresetLibrary } | { readonly ok: false; readonly message: string };

const gradient = (a: string, b: string, angle = 140): Style['background'] => ({
  type: 'gradient', angle, stops: [{ color: a, pos: 0 }, { color: b, pos: 1 }], blur: 0,
});
const solid = (color: string): Style['background'] => ({ type: 'solid', color });
function builtIn(id: string, name: string, patch: Partial<Style>): DeepReadonly<Preset> {
  return deepFreeze(PresetSchema.parse({ id: `builtin_${id}`, name, builtin: true, style: { ...createDefaultStyle(), ...patch } }));
}
const source = createDefaultStyle();
export const BUILTIN_PRESETS: readonly DeepReadonly<Preset>[] = Object.freeze([
  builtIn('lavender', '暮色渐变', {}),
  builtIn('midnight', '深夜演示', { background: solid('#131925'), zoomMode: 'content', cursor: { ...source.cursor, style: 'windows' } }),
  builtIn('paper', '淡纸白', { background: solid('#e9e7e1'), frame: { ...source.frame, padding: .1 } }),
  builtIn('studio', '工作室', { background: gradient('#0d2931', '#567c79', 150), frame: { ...source.frame, cornerRadius: .025 } }),
  builtIn('portrait', '竖屏讲解', { aspect: '9:16', background: gradient('#110b28', '#a94d76'), webcam: { ...source.webcam, position: 'bottomLeft' } }),
  builtIn('classic', '简洁 4:3', { aspect: '4:3', background: solid('#e2e8ee'), motionBlur: { enabled: false, intensity: 0 } }),
]);
export const emptyPresetLibrary = (): PresetLibrary => ({ version: 1, custom: [], defaultId: null });

export function listPresets(library: DeepReadonly<PresetLibrary>): readonly DeepReadonly<Preset>[] {
  return [...BUILTIN_PRESETS, ...library.custom];
}

export function serializePreset(preset: DeepReadonly<Preset>): string {
  return JSON.stringify(PresetSchema.parse(preset), null, 2) + '\n';
}
export function parsePreset(raw: string): { readonly ok: true; readonly preset: Preset } | { readonly ok: false; readonly message: string } {
  try {
    const data = PresetSchema.safeParse(JSON.parse(raw) as unknown);
    if (data.success) return { ok: true, preset: data.data };
    const path = data.error.issues[0]?.path.map(String).join('.');
    return { ok: false, message: path ? `这不是一个有效 FocusCast 预设。请检查字段：${path}。` : '这不是一个有效 FocusCast 预设。' };
  } catch {
    return { ok: false, message: '这个文件不是有效的 JSON。' };
  }
}

export function applyPreset(project: ProjectModel, preset: DeepReadonly<Preset>): ProjectModel {
  return { ...project, style: deepClone(preset.style) as Style };
}

const fail = (message: string): PresetChange => ({ ok: false, message });
export function changePresetLibrary(library: PresetLibrary, action: PresetMutation, makeId: () => string): PresetChange {
  const all = listPresets(library);
  const patch = (details: Partial<PresetLibrary>): PresetChange => ({ ok: true, library: { ...library, ...details } });
  switch (action.type) {
    case 'save': {
      if (library.custom.length >= 100) return fail('已保存 100 个预设，请先删掉不再使用的预设。');
      const id = makeId();
      if (all.some((p) => p.id === id)) return fail('预设标识已存在。');
      const p = PresetSchema.safeParse({ id, name: action.name, builtin: false, style: action.style });
      if (!p.success) return fail('名称或样式无效，请检查后重试。');
      return patch({ custom: [...library.custom, { ...p.data, builtin: false }] });
    }
    case 'rename': case 'delete': {
      const item = all.find((p) => p.id === action.id);
      if (!item || item.builtin) return fail('内置预设只读；只能修改自己保存的预设。');
      if (action.type === 'delete') return patch({ custom: library.custom.filter((p) => p.id !== item.id),
        defaultId: library.defaultId === item.id ? null : library.defaultId });
      const name = Name.safeParse(action.name);
      if (!name.success) return fail('请输入 1–80 字的预设名。');
      return patch({ custom: library.custom.map((p) => p.id === item.id ? { ...p, name: name.data } : p) });
    }
    case 'default':
      return action.id === null || all.some((p) => p.id === action.id)
        ? patch({ defaultId: action.id }) : fail('这个预设不存在。');
    case 'import': {
      const existing = all.find((p) => p.id === action.preset.id);
      if (existing) return deepEqual(existing, action.preset) ? patch({}) : fail('已有同一标识的预设，不会覆盖。');
      if (action.preset.builtin) return fail('不能新增或覆盖内置预设。');
      if (library.custom.length >= 100) return fail('已保存 100 个预设，请先删掉不再使用的预设。');
      return patch({ custom: [...library.custom, { ...action.preset, builtin: false }] });
    }
  }
}
