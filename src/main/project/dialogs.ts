/**
 * Native open dialogs for projects, shown by the main process so the renderer never supplies
 * a file path (least privilege).
 */
import { BrowserWindow, dialog, type IpcMainInvokeEvent, type OpenDialogOptions } from 'electron';
import type { MediaKey } from '../../shared/project';
import type { ProjectDialogs } from './ipcHandlers';
import { RELINK_TARGETS } from './media';

const FILTER_NAMES: Readonly<Record<MediaKey, string>> = Object.freeze({
  screen: '屏幕视频',
  audioSystem: '系统声音',
  audioMic: '麦克风音频',
  webcam: '摄像头视频',
  inputLog: '输入事件日志',
});

const TITLES: Readonly<Record<MediaKey, string>> = Object.freeze({
  screen: '重新指定屏幕视频',
  audioSystem: '重新指定系统声音',
  audioMic: '重新指定麦克风音频',
  webcam: '重新指定摄像头视频',
  inputLog: '重新指定输入事件日志',
});

async function showOpen(event: IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string | undefined> {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

export function createProjectDialogs(projectsRoot: string): ProjectDialogs<IpcMainInvokeEvent> {
  return {
    pickProjectFolder: (event) =>
      showOpen(event, {
        title: '打开工程',
        buttonLabel: '打开',
        defaultPath: projectsRoot,
        properties: ['openDirectory'],
      }),

    pickMediaFile: (event, key, defaultDir) =>
      showOpen(event, {
        title: TITLES[key],
        buttonLabel: '选择',
        defaultPath: defaultDir,
        properties: ['openFile'],
        filters: [
          {
            name: FILTER_NAMES[key],
            // Electron wants extensions without the dot.
            extensions: RELINK_TARGETS[key].extensions.map((ext) => ext.slice(1)),
          },
        ],
      }),
  };
}
