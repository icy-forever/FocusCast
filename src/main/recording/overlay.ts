import { BrowserWindow, screen, type WebPreferences, type BrowserWindowConstructorOptions, type Point } from 'electron';
import { BRAND } from '../../shared/brand';
import type { Rect } from '../../shared/capture';
import type { OverlayDragPhase } from '../../shared/recording';
import { hwndFromNativeHandle, setExcludeFromCapture, type DisplayAffinityResult } from '../native/displayAffinity';
import { windowOwnsPhysicalPoint } from '../native/win32';
import type { RecordingController } from './controller';
import { moveOverlayBounds, recordingOverlayBounds, recoverOverlayBounds } from './overlayGeometry';

interface Options {
  readonly entry: string;
  readonly webPreferences: WebPreferences;
  readonly controls: RecordingController;
  readonly appearance?: Pick<BrowserWindowConstructorOptions, 'title' | 'icon' | 'backgroundColor'>;
  /** Platform ports, replaceable only in the standalone synthetic Electron fixture. */
  readonly exclude?: (win: BrowserWindow) => DisplayAffinityResult;
  readonly workArea?: (at: Point) => Rect;
  readonly cursor?: () => Point;
  readonly hit?: (win: BrowserWindow, raw: Point) => boolean;
}

/** Exclusion must be confirmed before showing. Main-window controls and global stop still work. */
export function installRecordingOverlay(opts: Options) {
  let window: BrowserWindow | undefined;
  let shownSession: number | undefined;
  let nativeHandle: string | null = null;
  let dragStart: { origin: Rect; mouse: Point } | undefined;
  const pointer = opts.cursor ?? (() => screen.getCursorScreenPoint());
  const workArea = opts.workArea ?? ((at: Point) => screen.getDisplayNearestPoint(at).workArea);
  const live = (phase: string) => phase === 'recording' || phase === 'paused';
  const visible = () => !!window && !window.isDestroyed() && window.isVisible();
  function close(): void {
    dragStart = undefined;
    nativeHandle = null;
    if (window && !window.isDestroyed()) window.destroy();
    window = undefined;
  }
  function recoverPosition(): void {
    if (!visible() || dragStart || !window) return;
    try {
      const r = window.getBounds();
      const area = workArea({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
      window.setBounds(recoverOverlayBounds(r, area));
    } catch { /* An invalid/disconnected display must not interrupt capture. */ }
  }
  screen.on('display-removed', recoverPosition);
  screen.on('display-metrics-changed', recoverPosition);
  const timer = setInterval(() => {
    const status = opts.controls.status();
    const next = ['countdown', 'preparing', 'recording', 'paused'].includes(status.phase) ? status.sessionId ?? 0 : undefined;
    if (next === shownSession) return;
    shownSession = next;
    close();
    if (next === undefined) return;
    try {
      const area = workArea(pointer());
      const own = new BrowserWindow({
        ...recordingOverlayBounds(area), title: BRAND.name + ' | 录制控制台', backgroundColor: BRAND.windowBackground,
        ...opts.appearance, frame: false, show: false, skipTaskbar: true, resizable: false, alwaysOnTop: true,
        focusable: false, webPreferences: opts.webPreferences,
      });
      window = own;
      // A blacked-out rectangle would still blemish the user's source.
      if ((opts.exclude ?? setExcludeFromCapture)(own) !== 'excluded') { close(); return; }
      nativeHandle = hwndFromNativeHandle(own.getNativeWindowHandle());
      own.once('ready-to-show', () => { if (!own.isDestroyed()) own.showInactive(); });
      void own.loadURL(opts.entry + '#/recording-controls').catch(() => { if (window === own) close(); });
    } catch { close(); } // Never allow an overlay/native error to interrupt capture.
  }, 160);
  timer.unref();
  const owns = (sender: number) => !!window && !window.isDestroyed() && window.webContents.id === sender;
  return {
    owns,
    get dragging(): boolean { return dragStart !== undefined && visible(); },
    /** Raw hook/safety-net coordinates are physical px. Never store a static mask. */
    hit(raw: Point): boolean {
      if (!visible() || !window) return false;
      return opts.hit ? opts.hit(window, raw) : !!nativeHandle && windowOwnsPhysicalPoint(nativeHandle, raw);
    },
    /** Pointer renderer can signal a gesture only for the owned window, never provide coordinates. */
    drag(sender: number, phase: OverlayDragPhase): boolean {
      if (!owns(sender) || !window || !visible() || !live(opts.controls.status().phase)) return false;
      try {
        const mouse = pointer();
        if (phase === 'begin') dragStart ??= { origin: window.getBounds(), mouse };
        else if (dragStart) {
          const bounds = moveOverlayBounds(dragStart.origin, dragStart.mouse, mouse);
          if (phase === 'end') {
            dragStart = undefined;
            window.setBounds(recoverOverlayBounds(bounds, workArea(mouse)));
          } else window.setPosition(bounds.x,bounds.y);
        }
      } catch { dragStart = undefined; }
      return true;
    },
    dispose(): void {
      clearInterval(timer);
      screen.removeListener('display-removed', recoverPosition);
      screen.removeListener('display-metrics-changed', recoverPosition);
      close();
    },
  };
}
