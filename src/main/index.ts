import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, protocol, screen, session, shell } from 'electron';
import { registerInvokeHandlers } from '../shared/ipc';
import { applyBrandAboutPanel, appWindowBrand } from './windowBranding';
import { PREVIEW_MEDIA_SCHEME } from '../shared/preview';
import {
  createCapabilitiesCache,
  probeCaptureCapabilities,
  resolveFfmpegPath,
} from './capture/capabilities';
import { createAvCapture } from './capture/avCapture';
import { runAvProbe } from './capture/avProbe';
import { createRegionPicker } from './capture/regionPicker';
import { listSources } from './capture/sources';
import { createInvokeHandlers } from './ipc/handlers';
import { createExportService } from './export/service';
import { createProjectCatalog } from './project/catalog';
import { createBackgroundAssets } from './project/backgroundAssets';
import { toBackgroundPng } from './project/backgroundAssetsIpc';
import { createPresetService } from './project/presets';
import { createProjectDialogs } from './project/dialogs';
import { createPreviewMediaHandler } from './project/previewMedia';
import { installNativeClose } from './project/flushOnQuit';
import { createProjectStore, defaultProjectsRoot } from './project/store';
import { createRecordingService } from './recording/service';
import { createRecordingShortcuts } from './recording/shortcuts';
import { installRecordingOverlay } from './recording/overlay';
import {
  installNetworkGuardForAllSessions,
  installWebContentsGuards,
  isTrustedIpcSender,
} from './security/guards';
import { createDiagnostics } from './security/diagnostics';
import { installMediaPermissionHandlers } from './security/mediaPermissions';
import { resolveDevServerOrigin } from './security/networkPolicy';
import { secureWebPreferences } from './security/webPreferences';

// electron-vite sets ELECTRON_RENDERER_URL when running `electron-vite dev`. It is ignored in
// packaged builds and must point at a loopback origin to be honoured.
const devServerOrigin = app.isPackaged
  ? undefined
  : resolveDevServerOrigin(process.env['ELECTRON_RENDERER_URL']);

const entryUrl =
  devServerOrigin ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href;

const PRELOAD_PATH = join(__dirname, '../preload/index.js');
const mainSenders = new Set<number>();

// Sandbox every renderer, including any created later by dependencies.
app.enableSandbox();
// The app is designed to work offline. Dev HMR still uses the explicitly allowed loopback origin.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
protocol.registerSchemesAsPrivileged([
  { scheme: PREVIEW_MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, corsEnabled: true } },
]);
installWebContentsGuards(entryUrl);

// FFmpeg filters and input hook self-check. Runs once; IPC callers share the cached result.
const getCaptureCapabilities = createCapabilitiesCache(() =>
  probeCaptureCapabilities({
    ffmpegPath: resolveFfmpegPath({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
    }),
    isPackaged: app.isPackaged,
  }),
);

function createMainWindow(watchClose: (win: BrowserWindow) => void): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    ...appWindowBrand(),
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences(PRELOAD_PATH),
  });

  const id = win.webContents.id;
  mainSenders.add(id);
  win.once('closed', () => mainSenders.delete(id));
  win.once('ready-to-show', () => win.show());
  watchClose(win);
  void win.loadURL(entryUrl);
  return win;
}

void app.whenReady().then(() => {
  applyBrandAboutPanel();
  const diagnostics = createDiagnostics(join(app.getPath('userData'), 'logs', 'focuscast.jsonl'));
  installNetworkGuardForAllSessions(session.defaultSession, { devServerOrigin, appSchemes: [PREVIEW_MEDIA_SCHEME] },
    () => diagnostics.report('network_request_blocked'));
  installMediaPermissionHandlers(session.defaultSession, entryUrl);
  // Hidden recorder window for system audio, microphone and webcam (task 3.5).
  const avCapture = createAvCapture({
    entryUrl,
    webPreferences: () => secureWebPreferences(PRELOAD_PATH),
    session: session.defaultSession,
    getScreenSource: async () =>
      (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }))[0],
  });
  // The region picker overlay loads the same entry document (hash route only), so
  // isTrustedIpcSender accepts it; its own channels additionally check the sender.
  const regionPicker = createRegionPicker({
    entryUrl,
    webPreferences: () => secureWebPreferences(PRELOAD_PATH),
  });
  const listCaptureSources = () =>
    listSources({
      getSources: (options) => desktopCapturer.getSources(options),
      screen,
      ownMediaSourceIds: () => BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()),
    });
  const projectsRoot = defaultProjectsRoot(app.getPath('videos'));
  const projectStore = createProjectStore({
    root: projectsRoot,
    onSaveError: (_projectId, error) => diagnostics.report('project_save_failed', error),
  });
  protocol.handle(PREVIEW_MEDIA_SCHEME, createPreviewMediaHandler((id, key) => projectStore.resolveMedia(id, key)));
  const presets = createPresetService(join(app.getPath('userData'), 'style-presets.json'));
  const backgroundAssets = createBackgroundAssets({ directory: projectStore.getDir, reencode: toBackgroundPng });
  const projectDialogs = createProjectDialogs(projectsRoot);
  let toolbar: ReturnType<typeof installRecordingOverlay> | undefined;
  const recording = createRecordingService({
    root: projectsRoot, store: projectStore, av: avCapture, getCaptureCapabilities, listCaptureSources,
    defaultStyle: presets.defaultStyle,
    ownOverlay: { hit: (point) => toolbar?.hit(point) ?? false, dragging: () => toolbar?.dragging ?? false },
    report: diagnostics.report,
  });
  const catalog = createProjectCatalog({ root: projectsRoot, recentFile: join(app.getPath('userData'), 'recent-projects.json'),
    store: projectStore, ffmpeg: async () => (await getCaptureCapabilities()).ffmpegPath,
    recordingBusy: () => !['idle', 'saved', 'error'].includes(recording.status().phase),
    trash: (folder) => shell.trashItem(folder),
    onRecoveryError: (error) => diagnostics.report('capture_recovery_failed', error),
  });
  const shortcuts = createRecordingShortcuts(process.platform === 'win32'
    ? { register: (key, handler) => globalShortcut.register(key, handler), unregister: (key) => globalShortcut.unregister(key) }
    : { register: () => false, unregister: () => undefined },
  recording, join(app.getPath('userData'), 'recording-shortcuts.json'));
  if (process.platform === 'win32') void shortcuts.init();
  toolbar = process.platform === 'win32' ? installRecordingOverlay({
    appearance: appWindowBrand('recording'),
    entry: entryUrl, webPreferences: secureWebPreferences(PRELOAD_PATH), controls: recording,
  }) : undefined;
  const exporter = createExportService({
    entryUrl, webPrefs: () => secureWebPreferences(PRELOAD_PATH),
    project: async (id) => {
      const result = await projectStore.flush(id);
      if (!result.ok) throw new Error('工程尚未写入磁盘。请重试保存后导出。');
      return projectStore.snapshot(id);
    },
    resolveMedia: (id, key) => projectStore.resolveMedia(id, key),
    ffmpegPath: async () => (await getCaptureCapabilities()).ffmpegPath,
    background: backgroundAssets.get,
    onExportError: (error) => diagnostics.report('export_failed', error),
  });
  let primary: BrowserWindow | undefined;
  const guard = installNativeClose({
    app, ipc: ipcMain, quitWhenClosing: process.platform !== 'darwin',
    trusted: (event) => isTrustedIpcSender(event, entryUrl),
    window: () => primary,
    block: () => {
      const active = recording.status();
      if (active.canRetrySave) return 'recording-save';
      if (!['idle', 'saved', 'error'].includes(active.phase)) return 'recording';
      if (['preparing', 'rendering', 'encoding'].includes(exporter.status().phase)) return 'export';
    },
    flush: () => projectStore.flushAll(),
    async decide(reason, parent) {
      const unsaved = reason === 'unsaved';
      const details = {
        unsaved: '已保留编辑。确认工程目录可写后再试；只有主动放弃才会关闭未保存的修改。',
        'recording-save': '这段录制还有可重试保存的数据。请先保存或在录制页确认放弃。',
        recording: '请先停止并保存录制，或取消录制，再退出。',
        export: '请等待导出完成，或在导出面板取消。',
        busy: '请等待当前保存或编辑操作结束，再关闭窗口。',
      };
      const message = unsaved ? '修改尚未保存' : 'Dotcue 暂时无法关闭';
      const buttons = unsaved ? ['返回编辑', '重试保存并关闭', '放弃修改并关闭'] : ['返回'];
      const options = { type: 'warning' as const, message, detail: details[reason], buttons, defaultId: 0, cancelId: 0, noLink: true };
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return unsaved && answer.response === 1 ? 'retry' : unsaved && answer.response === 2 ? 'discard' : 'return';
    },
    async cleanup() {
      shortcuts.dispose();
      toolbar?.dispose();
      await Promise.all([exporter.shutdown(), recording.shutdown()]);
      await diagnostics.flush();
    },
    onError(error) { diagnostics.report('app_quit_flush_failed', error); void diagnostics.flush(); },
  });
  registerInvokeHandlers(
    ipcMain,
    createInvokeHandlers({
      getCaptureCapabilities,
      listCaptureSources,
      regionPicker,
      projectStore,
      projectDialogs,
      av: { avCapture, openExternal: (uri) => shell.openExternal(uri) },
      recording, shortcuts, exporter, presets, catalog, backgroundAssets,
      canControlExport: (event) => mainSenders.has(event.sender.id),
      dragRecordingOverlay: (sender, phase) => toolbar?.drag(sender, phase) ?? false,
      canControlRecording: (event, action) => (mainSenders.has(event.sender.id) && (action !== 'start' || !guard.checking)) ||
        (action !== 'start' && toolbar?.owns(event.sender.id) === true),
    }),
    (event) => isTrustedIpcSender(event, entryUrl),
  );

  // Dev-only audio/webcam probe recording (task 3.5): FOCUSCAST_AV_PROBE=<output folder>.
  const avProbeDir = app.isPackaged ? undefined : process.env['FOCUSCAST_AV_PROBE'];
  if (avProbeDir) {
    void runAvProbe(avCapture, avProbeDir).finally(() => app.quit());
    return;
  }

  void getCaptureCapabilities().then((capabilities) => {
    console.info('[capture] self-check', capabilities);
  });

  primary = createMainWindow(guard.watch);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) primary = createMainWindow(guard.watch);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
