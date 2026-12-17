/**
 * Region picker overlay (Requirements 1.2, 1.3).
 *
 * `capture:pickRegion` opens a frameless, transparent, always-on-top window over one display. It
 * loads the app's own entry document with the `#/region-picker` hash route and the same secure
 * webPreferences as the main window. The overlay reports the user's choice through
 * `capture:regionPicked` (DIP rect relative to the display) or `capture:regionCancelled`; this
 * service converts it to physical virtual-desktop pixels and resolves the pending request.
 *
 * Only one picker exists at a time. A second request while it is open focuses it and shares its
 * result. Closing the overlay any other way (Alt+F4, the requesting window going away) resolves
 * the request with null.
 */
import { BrowserWindow, screen, type Display, type WebContents, type WebPreferences } from 'electron';
import type { PickRegionRequest, Rect } from '../../shared/capture';
import { buildRegionPickerUrl } from '../../shared/regionPickerRoute';
import { appWindowBrand } from '../windowBranding';
import { relativeDipToPhysical } from './regionPickerArgs';
import { displayPhysicalBounds } from './sources';

export interface RegionPickerService {
  /** Opens the overlay and resolves with the chosen region in physical px, or null if cancelled. */
  pick(request: PickRegionRequest, requester: WebContents): Promise<Rect | null>;
  /** Called by the overlay with its selection (DIP, relative to the display). */
  confirm(sender: WebContents, rectDip: Rect): void;
  /** Called by the overlay when the user cancels. */
  cancel(sender: WebContents): void;
  /** True if `contents` belongs to the open overlay. */
  isPicker(contents: WebContents): boolean;
}

export interface RegionPickerOptions {
  /** App entry document; the overlay loads it with the picker hash route. */
  readonly entryUrl: string;
  /** Same secure preferences as the main window (fresh object per window). */
  readonly webPreferences: () => WebPreferences;
}

interface ActivePicker {
  readonly window: BrowserWindow;
  readonly contentsId: number;
  readonly display: Display;
  /** The display's bounds in physical virtual-desktop pixels, resolved when the picker opened. */
  readonly displayPhysical: Rect;
  readonly result: Promise<Rect | null>;
  settle(result: Rect | null): void;
}

function resolveDisplay(displayId: number | undefined): Display {
  if (displayId !== undefined) {
    const match = screen.getAllDisplays().find((d) => d.id === displayId);
    if (match) return match;
  }
  // No (or a disconnected) display: use the one under the pointer, i.e. where the user clicked.
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

export function createRegionPicker(options: RegionPickerOptions): RegionPickerService {
  let active: ActivePicker | undefined;

  function requireActive(sender: WebContents): ActivePicker {
    if (!active || active.contentsId !== sender.id) {
      throw new Error('Only the region picker window may report a region');
    }
    return active;
  }

  function open(request: PickRegionRequest, requester: WebContents): ActivePicker {
    const display = resolveDisplay(request.displayId);
    const displayPhysical = displayPhysicalBounds(display, screen);
    const win = new BrowserWindow({
      ...display.bounds,
      ...appWindowBrand('region'),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: options.webPreferences(),
    });
    win.setAlwaysOnTop(true, 'screen-saver');

    let resolveResult!: (result: Rect | null) => void;
    const result = new Promise<Rect | null>((resolve) => {
      resolveResult = resolve;
    });

    let settled = false;
    const onRequesterGone = (): void => picker.settle(null);
    const picker: ActivePicker = {
      window: win,
      contentsId: win.webContents.id,
      display,
      displayPhysical,
      result,
      settle(value) {
        if (settled) return;
        settled = true;
        if (active === picker) active = undefined;
        if (!requester.isDestroyed()) requester.removeListener('destroyed', onRequesterGone);
        resolveResult(value);
        if (!win.isDestroyed()) win.close();
      },
    };

    requester.once('destroyed', onRequesterGone);
    win.on('closed', () => picker.settle(null));
    win.once('ready-to-show', () => {
      // Re-apply the bounds: a window created on a monitor whose scale differs from the primary
      // one can come out mis-sized on Windows.
      win.setBounds(display.bounds);
      win.show();
      win.focus();
    });

    const url = buildRegionPickerUrl(options.entryUrl, {
      displayId: display.id,
      aspect: request.aspect,
      physicalSize: { width: displayPhysical.width, height: displayPhysical.height },
    });
    win.loadURL(url).catch((error: unknown) => {
      console.error('[capture] region picker failed to load', error);
      picker.settle(null);
    });
    return picker;
  }

  return {
    pick(request, requester) {
      if (active) {
        if (active.contentsId === requester.id) {
          return Promise.reject(new Error('The region picker cannot open another picker'));
        }
        if (!active.window.isDestroyed()) active.window.focus();
        return active.result;
      }
      active = open(request, requester);
      return active.result;
    },

    confirm(sender, rectDip) {
      const picker = requireActive(sender);
      const physical = relativeDipToPhysical(rectDip, picker.displayPhysical, picker.display.scaleFactor);
      picker.settle(physical);
    },

    cancel(sender) {
      requireActive(sender).settle(null);
    },

    isPicker(contents) {
      return active?.contentsId === contents.id;
    },
  };
}
