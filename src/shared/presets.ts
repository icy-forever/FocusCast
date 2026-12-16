import type { Preset } from '../domain/presets';
export interface PresetList { readonly presets: readonly Preset[]; readonly defaultId: string | null }
export type PresetResult = { readonly ok: true; readonly list: PresetList; readonly changed?: boolean }
  | { readonly ok: false; readonly message: string };
