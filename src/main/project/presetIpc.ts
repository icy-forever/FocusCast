import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import { PresetActionSchema } from '../../domain/presets';
import { BRAND, brandExportName } from '../../shared/brand';
import { noArgs, type InvokeHandlerMap } from '../../shared/ipc';
import type { PresetService } from './presets';

type Channels = 'preset:list' | 'preset:mutate' | 'preset:import' | 'preset:export';
export function createPresetHandlers(presets: PresetService, owns: (event: IpcMainInvokeEvent) => boolean): Pick<InvokeHandlerMap<IpcMainInvokeEvent>, Channels> {
  const filter = [{ name: BRAND.name + ' / FocusCast 预设', extensions: ['json'] }];
  const ensure = (event: IpcMainInvokeEvent) => { if (!owns(event)) throw new Error('Only the main window can read or change presets'); };
  return {
    'preset:list': { parseArgs: noArgs, handle: (event) => { ensure(event); return presets.list(); } },
    'preset:mutate': {
      parseArgs(args) { if (args.length !== 1) throw new Error('Invalid preset action'); return [PresetActionSchema.parse(args[0])]; },
      handle(event, change) { ensure(event); return presets.mutate(change); },
    },
    'preset:import': {
      parseArgs: noArgs,
      async handle(event) {
        ensure(event);
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return { ok: false, message: '无法打开选取预设文件窗口。' };
        const picked = await dialog.showOpenDialog(win, { title: '导入样式预设', properties: ['openFile'], filters: filter });
        return picked.canceled || !picked.filePaths[0] ? presets.list() : presets.importFrom(picked.filePaths[0]);
      },
    },
    'preset:export': {
      parseArgs(args) {
        if (args.length !== 1 || typeof args[0] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args[0])) throw new Error('Invalid preset id');
        return [args[0]];
      },
      async handle(event, id) {
        ensure(event);
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return { ok: false, message: '无法打开保存预设文件窗口。' };
        const picked = await dialog.showSaveDialog(win, { title: '导出样式预设', defaultPath: brandExportName('preset'), filters: filter });
        return picked.canceled || !picked.filePath ? presets.list() : presets.exportTo(id, picked.filePath);
      },
    },
  };
}
