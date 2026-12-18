/**
 * User-visible identity for this review build. Do not derive the package name, Windows
 * app ID, profile/data directory, project layout, protocol or IPC channels from it.
 */
export const BRAND = Object.freeze({
  name: 'Dotcue · 落点',
  shortName: 'Dotcue',
  companionName: '落点',
  windowBackground: '#131412',
  studioLabel: '录制工作台',
  editorLabel: '剪辑工作台',
});

const windowLabels = {
  recording: '录制控制台',
  region: '选择录制区域',
  capture: '采集服务',
  export: '导出',
} as const;
export type BrandedWindow = 'main' | keyof typeof windowLabels;

export function brandWindowTitle(kind: BrandedWindow = 'main'): string {
  return kind === 'main' ? BRAND.name : BRAND.name + ' | ' + windowLabels[kind];
}

/** Proposed names only. Existing files, dialogs' user choices and work paths stay unchanged. */
export function brandExportName(format: 'mp4' | 'gif' | 'preset'): string {
  return format === 'preset' ? BRAND.shortName + '-preset.json' : BRAND.shortName + '.' + format;
}
