/**
 * Lists the monitors and top-level windows the user can record (Requirement 1.1).
 *
 * `listSources` reads Electron's `desktopCapturer` and `screen` through injected dependencies, so
 * this module has no runtime Electron import. The id parsing, monitor naming and window filtering
 * are pure functions with unit tests (sources.test.ts).
 *
 * Coordinates: Electron reports display bounds in DIP. Capture (gfxcapture / ddagrab) and the
 * input hook work in physical virtual-desktop pixels, so monitor bounds are converted with
 * `screen.dipToScreenRect` before they leave the main process.
 */
import type {
  DesktopCapturerSource,
  Display,
  NativeImage,
  Rectangle,
  SourcesOptions,
} from 'electron';
import type { Rect, SourceInfo } from '../../shared/capture';

/** Requested thumbnail box. desktopCapturer keeps the source's aspect ratio inside it. */
export const THUMBNAIL_SIZE = Object.freeze({ width: 480, height: 300 });

/** JPEG keeps a listing of dozens of windows small over IPC; PNG would be 5-10× larger. */
const THUMBNAIL_JPEG_QUALITY = 82;

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

export type CapturerId =
  | { readonly kind: 'screen'; readonly screenId: string }
  | {
      readonly kind: 'window';
      /** HWND as a canonical decimal string (no leading zeros). */
      readonly hwnd: string;
      /** desktopCapturer marks windows of the calling process with a trailing `:1`. */
      readonly ownProcess: boolean;
    };

const SCREEN_ID = /^screen:(-?\d+):\d+$/;
const WINDOW_ID = /^window:(\d+):(\d+)$/;

/** Parses a desktopCapturer / `getMediaSourceId()` id. Returns null for any other format. */
export function parseCapturerId(id: string): CapturerId | null {
  const screen = SCREEN_ID.exec(id);
  if (screen?.[1] !== undefined) return { kind: 'screen', screenId: screen[1] };

  const window = WINDOW_ID.exec(id);
  const hwnd = window?.[1];
  if (hwnd !== undefined) {
    const canonical = BigInt(hwnd).toString();
    if (canonical === '0') return null;
    return { kind: 'window', hwnd: canonical, ownProcess: window?.[2] === '1' };
  }
  return null;
}

/** "显示器 1 · 2560×1440"; the size part is omitted when the bounds are unknown. */
export function formatMonitorName(number: number, physicalSize?: { width: number; height: number }): string {
  const base = `显示器 ${number}`;
  return physicalSize ? `${base} · ${physicalSize.width}×${physicalSize.height}` : base;
}

/** desktopCapturer source reduced to plain data. */
export interface RawCapturerSource {
  readonly id: string;
  readonly name: string;
  /** desktopCapturer `display_id`: Electron `Display.id` as a string, or '' if unknown. */
  readonly displayId: string;
  readonly thumbnailDataUrl: string;
  readonly thumbnailSize: { readonly width: number; readonly height: number };
  readonly iconDataUrl?: string;
}

/** Electron `Display` reduced to what the listing needs, bounds already in physical px. */
export interface DisplayDescriptor {
  readonly id: number;
  readonly boundsPhysical: Rect;
  readonly scaleFactor: number;
  readonly isPrimary: boolean;
}

/**
 * Builds the source list: monitors first (ordered like `screen.getAllDisplays()`, unmatched
 * screens last, numbered 1..n in that order), then windows in desktopCapturer order (front to
 * back).
 *
 * Monitors are matched to displays by `display_id`. When that is empty or unknown (it can be on
 * some Windows setups), the remaining screens take the remaining displays in order, but only if
 * both counts agree; otherwise they are listed without bounds.
 *
 * Windows are dropped when they belong to this app (`ownWindowHwnds` or the `:1` id suffix), have
 * no title, or have an empty thumbnail (zero-size or minimized windows).
 */
export function buildSourceList(
  raw: readonly RawCapturerSource[],
  displays: readonly DisplayDescriptor[],
  ownWindowHwnds: ReadonlySet<string>,
): SourceInfo[] {
  const screens: { source: RawCapturerSource; display?: DisplayDescriptor }[] = [];
  const windows: SourceInfo[] = [];
  const primaryScale = displays.find((d) => d.isPrimary)?.scaleFactor ?? displays[0]?.scaleFactor ?? 1;

  for (const source of raw) {
    const parsed = parseCapturerId(source.id);
    if (!parsed) continue;
    if (parsed.kind === 'screen') {
      screens.push({ source });
      continue;
    }
    if (parsed.ownProcess || ownWindowHwnds.has(parsed.hwnd)) continue;
    const name = source.name.trim();
    if (name === '') continue;
    if (!(source.thumbnailSize.width > 0 && source.thumbnailSize.height > 0)) continue;
    windows.push({
      id: source.id,
      kind: 'window',
      name,
      thumbnailDataUrl: source.thumbnailDataUrl,
      ...(source.iconDataUrl ? { iconDataUrl: source.iconDataUrl } : {}),
      hwnd: parsed.hwnd,
      scaleFactor: primaryScale,
    });
  }

  matchScreensToDisplays(screens, displays);

  const monitors = screens
    .map((entry, screenIndex) => {
      const displayIndex = entry.display ? displays.indexOf(entry.display) : -1;
      return { ...entry, order: displayIndex >= 0 ? displayIndex : displays.length + screenIndex };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ source, display }, position): SourceInfo => {
      const bounds = display?.boundsPhysical;
      return {
        id: source.id,
        kind: 'monitor',
        name: formatMonitorName(position + 1, bounds),
        thumbnailDataUrl: source.thumbnailDataUrl,
        scaleFactor: display?.scaleFactor ?? primaryScale,
        ...(display
          ? {
              displayId: display.id,
              boundsPhysical: { ...display.boundsPhysical },
              isPrimary: display.isPrimary,
            }
          : {}),
      };
    });

  return [...monitors, ...windows];
}

function matchScreensToDisplays(
  screens: { source: RawCapturerSource; display?: DisplayDescriptor }[],
  displays: readonly DisplayDescriptor[],
): void {
  const used = new Set<DisplayDescriptor>();
  for (const entry of screens) {
    const display = displays.find((d) => !used.has(d) && String(d.id) === entry.source.displayId);
    if (display) {
      entry.display = display;
      used.add(display);
    }
  }
  const unmatched = screens.filter((entry) => !entry.display);
  const free = displays.filter((d) => !used.has(d));
  if (unmatched.length > 0 && unmatched.length === free.length) {
    unmatched.forEach((entry, i) => {
      entry.display = free[i];
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Electron adapter
// ---------------------------------------------------------------------------------------------

/** The parts of Electron's `screen` module used here. */
export interface ScreenLike {
  getAllDisplays(): Display[];
  getPrimaryDisplay(): Display;
  /** Windows only in Electron; a scale-factor fallback is used where it is missing. */
  dipToScreenRect?: (window: null, rect: Rectangle) => Rectangle;
  /** Windows only in Electron; used to correct the rounding of `dipToScreenRect`. */
  screenToDipRect?: (window: null, rect: Rectangle) => Rectangle;
}

export interface SourceListingDeps {
  /** `desktopCapturer.getSources`. */
  readonly getSources: (options: SourcesOptions) => Promise<DesktopCapturerSource[]>;
  readonly screen: ScreenLike;
  /** `getMediaSourceId()` of every window this app owns, to keep them out of the list. */
  readonly ownMediaSourceIds: () => readonly string[];
}

/**
 * Recovers a display's physical length (width or height) from its DIP length.
 *
 * Electron only exposes display sizes in whole DIP, which loses information at fractional scale
 * factors: a 2560 px wide monitor at 150% is 1706.67 DIP, reported as 1707, and
 * `dipToScreenRect` turns that back into 2561. This tries the physical lengths next to
 * `approxPhysical`, keeps those that `toDip` (Electron's own physical → DIP conversion) maps back
 * to `dipLength`, and prefers an even one, since monitor resolutions are even in practice.
 * Falls back to `approxPhysical` when no candidate matches.
 */
export function resolvePhysicalLength(
  dipLength: number,
  approxPhysical: number,
  toDip: (physical: number) => number,
): number {
  const candidates = [approxPhysical - 1, approxPhysical, approxPhysical + 1].filter(
    (length) => length > 0 && toDip(length) === dipLength,
  );
  return candidates.find((length) => length % 2 === 0) ?? candidates[0] ?? approxPhysical;
}

/** A display's bounds in physical virtual-desktop pixels. */
export function displayPhysicalBounds(display: Display, screen: ScreenLike): Rect {
  const { bounds, scaleFactor } = display;
  if (!screen.dipToScreenRect) {
    return {
      x: Math.round(bounds.x * scaleFactor),
      y: Math.round(bounds.y * scaleFactor),
      width: Math.round(bounds.width * scaleFactor),
      height: Math.round(bounds.height * scaleFactor),
    };
  }
  // The origin of a display's own DIP rect converts exactly; only the size can be off by one.
  const approx = screen.dipToScreenRect(null, bounds);
  const toDip = screen.screenToDipRect?.bind(screen);
  if (!toDip) return { x: approx.x, y: approx.y, width: approx.width, height: approx.height };

  const width = resolvePhysicalLength(
    bounds.width,
    approx.width,
    (w) => toDip(null, { x: approx.x, y: approx.y, width: w, height: approx.height }).width,
  );
  const height = resolvePhysicalLength(
    bounds.height,
    approx.height,
    (h) => toDip(null, { x: approx.x, y: approx.y, width, height: h }).height,
  );
  return { x: approx.x, y: approx.y, width, height };
}

function imageDataUrl(image: NativeImage | null | undefined, format: 'jpeg' | 'png'): string {
  if (!image || image.isEmpty()) return '';
  if (format === 'png') return image.toDataURL();
  return `data:image/jpeg;base64,${image.toJPEG(THUMBNAIL_JPEG_QUALITY).toString('base64')}`;
}

function toRawSource(source: DesktopCapturerSource): RawCapturerSource {
  // `appIcon` is typed as NativeImage but is null for screens and for windows without an icon.
  const icon = imageDataUrl(source.appIcon as NativeImage | null, 'png');
  return {
    id: source.id,
    name: source.name,
    displayId: source.display_id,
    thumbnailDataUrl: imageDataUrl(source.thumbnail, 'jpeg'),
    thumbnailSize: source.thumbnail.isEmpty() ? { width: 0, height: 0 } : source.thumbnail.getSize(),
    ...(icon ? { iconDataUrl: icon } : {}),
  };
}

/** Enumerates monitors and visible top-level windows with thumbnails (`capture:listSources`). */
export async function listSources(deps: SourceListingDeps): Promise<SourceInfo[]> {
  const sources = await deps.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { ...THUMBNAIL_SIZE },
    fetchWindowIcons: true,
  });

  const primaryId = deps.screen.getPrimaryDisplay().id;
  const displays = deps.screen.getAllDisplays().map(
    (display): DisplayDescriptor => ({
      id: display.id,
      boundsPhysical: displayPhysicalBounds(display, deps.screen),
      scaleFactor: display.scaleFactor,
      isPrimary: display.id === primaryId,
    }),
  );

  const ownWindowHwnds = new Set<string>();
  for (const mediaId of deps.ownMediaSourceIds()) {
    const parsed = parseCapturerId(mediaId);
    if (parsed?.kind === 'window') ownWindowHwnds.add(parsed.hwnd);
  }

  return buildSourceList(sources.map(toRawSource), displays, ownWindowHwnds);
}
