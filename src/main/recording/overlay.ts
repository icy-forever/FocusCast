import { BrowserWindow, screen, type WebPreferences, type BrowserWindowConstructorOptions } from 'electron';
import { BRAND } from '../../shared/brand';
import type { Rect } from '../../shared/capture';
import { setExcludeFromCapture, type DisplayAffinityResult } from '../native/displayAffinity';
import type { RecordingController } from './controller';
import { recordingOverlayBounds } from './overlayGeometry';

interface Options {
  readonly entry: string;
  readonly webPreferences: WebPreferences;
  readonly controls: RecordingController;
  readonly appearance?: Pick<BrowserWindowConstructorOptions, 'title' | 'icon' | 'backgroundColor'>;
  /** Platform ports, replaceable only in the standalone synthetic Electron fixture. */
  readonly exclude?: (win: BrowserWindow) => DisplayAffinityResult;
  readonly workArea?: () => Rect;
}

/** Exclusion must be confirmed before showing. Main-window controls and global stop still work. */
export function installRecordingOverlay(opts: Options) {
  let window: BrowserWindow | undefined;
  let shownSession: number | undefined;
  function close(): void {
    if (window && !window.isDestroyed()) window.destroy();
    window = undefined;
  }
  const timer = setInterval(() => {
    const status = opts.controls.status();
    const next = ['countdown', 'preparing', 'recording', 'paused'].includes(status.phase) ? status.sessionId ?? 0 : undefined;
    if (next === shownSession) return;
    shownSession = next;
    close();
    if (next === undefined) return;
    try {
      const area = opts.workArea?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const own = new BrowserWindow({
        ...recordingOverlayBounds(area), title: BRAND.name + ' | 录制控制台', backgroundColor: BRAND.windowBackground,
        ...opts.appearance, frame: false, show: false, skipTaskbar: true, resizable: false, alwaysOnTop: true,
        focusable: false, webPreferences: opts.webPreferences,
      });
      window = own;
      // A blacked-out rectangle would still blemish the user's source.
      if ((opts.exclude ?? setExcludeFromCapture)(own) !== 'excluded') { close(); return; }
      own.once('ready-to-show', () => { if (!own.isDestroyed()) own.showInactive(); });
      void own.loadURL(opts.entry + '#/recording-controls').catch(() => { if (window === own) close(); });
    } catch { close(); } // Never allow an overlay/native error to interrupt capture.
  }, 160);
  timer.unref();
  return {
    owns(senderId: number): boolean { return !!window && !window.isDestroyed() && window.webContents.id === senderId; },
    dispose(): void { clearInterval(timer); close(); },
  };
}
