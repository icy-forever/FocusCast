/**
 * Test-only adapter compiled separately by recorder.smoke.test.ts, never bundled into the app.
 * Use Electron + the production controller, strict IPC, real project store and native toolbar.
 * Only media acquisition/native exclusion/global keys and the raw monotonic clock are simulated.
 */
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { createInputHookService, type HookHandlers } from '../src/main/input/hook';
import { createEventLogHeader, serializeLogLine } from '../src/main/input/eventLog';
import { createProjectStore, defaultProjectsRoot } from '../src/main/project/store';
import { createRecordingClock } from '../src/main/recording/clock';
import { createRecordingController } from '../src/main/recording/controller';
import { createRecordingHandlers } from '../src/main/recording/ipcHandlers';
import { installRecordingOverlay } from '../src/main/recording/overlay';
import { appendRecordingMarker } from '../src/main/recording/markerJournal';
import { createRecordingShortcuts } from '../src/main/recording/shortcuts';
import { secureWebPreferences } from '../src/main/security/webPreferences';
import type { Rect } from '../src/shared/capture';
import type { RecordingRequest } from '../src/shared/recording';

export function createAdapter(base: string, entry: string, preload: string, main: BrowserWindow) {
  const store = createProjectStore({ root: defaultProjectsRoot(join(base, 'videos')) });
  const captureRect: Rect = { x: -106, y: 0, width: 640, height: 360 };
  const bindings = new Map<string, () => void>();
  let raw = 0n;
  const useOverlayInput = process.env['FC_AUDIT_OVERLAY'] === '1';
  let eventHooks: HookHandlers | undefined;
  let mouse = {x:480,y:100};
  let overlayPort: ReturnType<typeof installRecordingOverlay> | undefined;
  let started = 0;
  let stopped = 0;
  let avPrepare = 0;
  let allowedOverlay = false;
  let attempted = 0;
  let preparedTmp: string | undefined;
  let folder: string | undefined;
  let settings: RecordingRequest | undefined;
  const controller = createRecordingController({
    clock: () => createRecordingClock(() => raw),
    store: {
      create: async (opts) => { const p = await store.create(opts); preparedTmp = p.paths.tmpFile; folder = p.dir; return p; },
      finalize: store.finalize, discard: store.discard,
    },
    resolve: async (request) => {
      settings = request;
      const source = request.source.kind === 'window' ? { kind: 'window', hwnd: '111' } as const
        : { kind: 'region', rect: captureRect } as const;
      return { source, title: '合成录制验收' };
    },
    freeSpace: async () => 8_000_000_000,
    screen: async (clock) => {
      let mediaDir = '';
      let fps: 30 | 60 = 60;
      return {
        start: async (request) => {
          started++;
          mediaDir = request.mediaDir;
          fps = request.fps;
          return { backend: 'gfxcapture', encoder: 'libx264', width: 640, height: 360, startupMs: 0,
            captureRect, firstFrameHrNs: clock.hrNow() };
        },
        pause: async () => undefined,
        resume: async () => clock.hrNow(),
        state: () => 'recording',
        stop: async (options) => {
          stopped++;
          const screenPath = join(mediaDir, 'screen.mp4');
          if (options?.concat !== false) await copyFile(join(base, 'synthetic.mp4'), screenPath);
          return { screenPath, segmentPaths: [], manifestPath: join(mediaDir, 'screen_capture.json'),
            manifest: { version: 1, sourceKind: settings?.source.kind ?? 'window', backend: 'gfxcapture', fps,
              width: 640, height: 360, encoder: 'libx264', captureRect, runs: [], screen: 'screen.mp4', endedReason: 'stopped' } };
        },
      };
    },
    input: (call) => useOverlayInput ? createInputHookService({...call,ownOverlay:{
      hit:p=>overlayPort?.hit(p)===true,dragging:()=>overlayPort?.dragging===true,
    }},{
      loadBackend:async ()=>({start(handlers){eventHooks=handlers;return ()=>{eventHooks=undefined;};}}),
      getCursorShape:()=> 'arrow', getCursorPos:()=> null, getWindowCaptureRect:()=>null,
    }) : ({
      start: () => writeFile(call.outPath, serializeLogLine(createEventLogHeader(call.capture, 1, call.recordKeyboard)) + '\n', { flag: 'wx' }),
      stop: async () => ({ eventCount: 0, polledMoveCount: 0 }),
    }),
    av: {
      prepare: async (request) => {
        avPrepare++;
        return { tracks: [], warnings: [], failures: request.mic.enabled ? [{ key: 'audioMic', reason: 'permission' }] : [] };
      },
      start() {}, pause() {}, resume() {}, dispose() {},
      stop: async () => ({ formatVersion: 1, durationSec: 0, warnings: [], tracks: [] }),
    },
    readLog: (file) => readFile(file, 'utf8'),
    writeLog: (file, contents) => writeFile(file, contents, { flag: 'wx' }),
    journalMarker: ({ dir }, marker) => appendRecordingMarker(dir, marker),
  });
  const overlay = overlayPort = installRecordingOverlay({
    entry, webPreferences: { ...secureWebPreferences(preload), ...(process.platform === 'linux' ? { offscreen: true } : {}) }, controls: controller,
    workArea: () => ({ x: 0, y: 0, width: 960, height: 600 }),
    cursor: () => mouse,
    hit: (win,p) => {
      const r=win.getBounds();
      return p.x>=r.x && p.x<r.x+r.width && p.y>=r.y && p.y<r.y+r.height;
    },
    exclude: () => { attempted++; return allowedOverlay ? 'excluded' : 'blacked-out'; },
  });
  const shortcuts = createRecordingShortcuts({
    register: (key, callback) => { bindings.set(key, callback); return true; },
    unregister: (key) => { bindings.delete(key); },
  }, controller);
  void shortcuts.init();
  const handlers = createRecordingHandlers<IpcMainInvokeEvent>(controller, shortcuts, (event, action) =>
    event.sender.id === main.webContents.id || (action !== 'start' && overlay.owns(event.sender.id)));
  return {
    handlers, overlay,
    setMouse(x: number,y: number){mouse={x,y};},
    input(kind:'mousedown'|'mousemove'|'mouseup', x:number,y:number){eventHooks?.[kind]({x,y,button:1});},
    advance: (ms: number) => { raw += BigInt(ms) * 1_000_000n; },
    allowToolbar: () => { allowedOverlay = true; },
    trigger: (key: string) => bindings.get(key)?.(),
    metrics: () => ({ started, stopped, avPrepare, attempted, settings, folder }),
    blockWrites: async () => { if (preparedTmp) await mkdir(preparedTmp); },
    fixWrites: async () => { if (preparedTmp) await rm(preparedTmp, { recursive: true, force: true }); },
    close: async () => { overlay.dispose(); shortcuts.dispose(); await controller.shutdown(); },
  };
}
