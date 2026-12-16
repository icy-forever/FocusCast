import { BrowserWindow, screen, type WebPreferences } from 'electron';
import { setExcludeFromCapture } from '../native/displayAffinity';
import type { RecordingController } from './controller';

interface Options {
  readonly entry: string;
  readonly webPreferences: WebPreferences;
  readonly controls: RecordingController;
}

/** Keep the recording controls outside the captured scene. If that guarantee fails, don't show them. */
export function installRecordingOverlay(opts: Options) {
  let window: BrowserWindow | undefined;
  let active = false;
  function close(): void {
    if (window && !window.isDestroyed()) window.destroy();
    window = undefined;
  }
  const timer = setInterval(() => {
    const show = ['countdown', 'preparing', 'recording', 'paused'].includes(opts.controls.status().phase);
    if (show === active) return;
    active = show;
    if (!show) { close(); return; }
    const width = 480;
    const height = 148;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    window = new BrowserWindow({
      width, height, x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + 18), frame: false, show: false, skipTaskbar: true,
      resizable: false, alwaysOnTop: true, webPreferences: opts.webPreferences,
    });
    const own = window;
    // A blacked-out window is also undesirable over the user's selected area.
    if (setExcludeFromCapture(own) !== 'excluded') { close(); return; }
    own.once('ready-to-show', () => { if (!own.isDestroyed()) own.showInactive(); });
    void own.loadURL(`${opts.entry}#/recording-controls`).catch(() => { if (window === own) close(); });
  }, 160);
  timer.unref();
  return {
    owns(senderId: number): boolean { return !!window && !window.isDestroyed() && window.webContents.id === senderId; },
    dispose(): void { clearInterval(timer); close(); },
  };
}
