import { BrowserWindow, dialog, nativeImage, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { backgroundAssetRef } from '../../shared/backgroundAssets';
import type { InvokeHandlerMap } from '../../shared/ipc';
import type { BackgroundAssets } from './backgroundAssets';

export const toBackgroundPng = (bytes: Buffer): Buffer | null => {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return null;
  const size = image.getSize();
  const max = Math.max(size.width, size.height);
  const scaled = max > 3072 ? image.resize({ width: Math.max(1, Math.round(size.width * (3072 / max))), quality: 'good' }) : image;
  return scaled.toPNG();
};

type Channels = 'project:chooseBackground' | 'project:backgroundBytes';
export function createBackgroundHandlers(assets: BackgroundAssets, owns: (event: IpcMainInvokeEvent) => boolean): Pick<InvokeHandlerMap<IpcMainInvokeEvent>, Channels> {
  const requireMain = (event: IpcMainInvokeEvent) => { if (!owns(event)) throw new Error('Only the editor can select background images'); };
  return {
    'project:chooseBackground': {
      parseArgs: (args) => z.tuple([z.uuid()]).parse(args),
      async handle(event, id) {
        requireMain(event);
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return { ok: false, reason: 'failed', message: '没有可用的工程窗口。' };
        const selected = await dialog.showOpenDialog(win, { title: '选择背景图片', properties: ['openFile'],
          filters: [{ name: 'PNG 或 JPEG', extensions: ['png','jpg','jpeg'] }] });
        if (selected.canceled || !selected.filePaths[0]) return { ok: false, reason: 'cancelled', message: '' };
        try { return { ok: true, ref: await assets.add(id, selected.filePaths[0]) }; }
        catch { return { ok: false, reason: 'failed', message: '无法导入图片。请选择本地不超过 16 MB 的有效 PNG/JPEG。' }; }
      },
    },
    'project:backgroundBytes': {
      parseArgs: (args) => z.tuple([z.uuid(), z.string().regex(backgroundAssetRef)]).parse(args),
      handle(event, id, ref) { requireMain(event); return assets.get(id, ref); },
    },
  };
}
