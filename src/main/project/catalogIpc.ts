import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';
import { noArgs, type InvokeHandlerMap } from '../../shared/ipc';
import type { ProjectCatalog } from './catalog';

function handleId(args: readonly unknown[]): [string] {
  if (args.length !== 1 || typeof args[0] !== 'string' || !/^[0-9a-f-]{36}$/.test(args[0])) throw new Error('Invalid project card');
  return [args[0]];
}
type Channels = 'home:projects' | 'home:open' | 'home:thumb' | 'home:recover' | 'home:trashRecording';
export function createCatalogHandlers(catalog: ProjectCatalog, owns: (event: IpcMainInvokeEvent) => boolean): Pick<InvokeHandlerMap<IpcMainInvokeEvent>, Channels> {
  const check = (event: IpcMainInvokeEvent) => { if (!owns(event)) throw new Error('Only the main window can access recent projects'); };
  return {
    'home:projects': { parseArgs: noArgs, handle(event) { check(event); return catalog.list(); } },
    'home:open': { parseArgs: handleId, handle(event, id) { check(event); return catalog.open(id); } },
    'home:thumb': { parseArgs: handleId, handle(event, id) { check(event); return catalog.thumbnail(id); } },
    'home:recover': { parseArgs: handleId, handle(event, id) { check(event); return catalog.recover(id); } },
    'home:trashRecording': {
      parseArgs: handleId,
      async handle(event, id) {
        check(event);
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return false;
        const result = await dialog.showMessageBox(win, { type: 'warning', title: '确认移入回收站',
          message: '把这段未完成录制移入回收站？',
          detail: '如果还想恢复画面，请先取消。此操作不会动任何已保存的工程。',
          buttons: ['取消','移入回收站'], defaultId: 0, cancelId: 0, noLink: true });
        return result.response === 1 && catalog.discard(id);
      },
    },
  };
}
