/**
 * Hash route of the region picker overlay window. The main process builds the URL when it opens
 * the picker; the renderer parses it at startup to decide which page to render.
 *
 * The picker loads the app's own entry document with only the hash changed, so the navigation
 * guard and the IPC sender check (both ignore the hash) treat it like the main window.
 *
 * Uses only the WHATWG URL API, which Node and Chromium both provide.
 */
import { isAspectLock, type AspectLock, type Size } from './capture';

/** Hash path, e.g. `#/region-picker?displayId=2528732444&aspect=16%3A9`. */
export const REGION_PICKER_HASH_PATH = '/region-picker';

/** Smallest region the picker accepts, in physical pixels per side. */
export const MIN_REGION_SIZE_PHYSICAL = 64;

export interface RegionPickerRouteParams {
  readonly displayId: number;
  readonly aspect: AspectLock;
  /**
   * The display's exact size in physical pixels. The overlay only knows its size in whole DIP,
   * which at fractional scale factors can be one physical pixel off (see resolvePhysicalLength).
   */
  readonly physicalSize?: Size;
}

/** The entry URL with the picker route as its hash (any existing hash is replaced). */
export function buildRegionPickerUrl(entryUrl: string, params: RegionPickerRouteParams): string {
  const url = new URL(entryUrl);
  const query = new URLSearchParams({ displayId: String(params.displayId), aspect: params.aspect });
  if (params.physicalSize) {
    query.set('pw', String(params.physicalSize.width));
    query.set('ph', String(params.physicalSize.height));
  }
  url.hash = `${REGION_PICKER_HASH_PATH}?${query.toString()}`;
  return url.href;
}

function positiveInt(raw: string | null): number | undefined {
  const value = Number(raw);
  return raw !== null && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Parses `location.hash`. Returns null when the hash is not the picker route. Missing or invalid
 * parameters fall back to `free` and display id 0 rather than failing, because the picker can
 * still work without them.
 */
export function parseRegionPickerHash(hash: string): RegionPickerRouteParams | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  const queryStart = body.indexOf('?');
  const path = queryStart === -1 ? body : body.slice(0, queryStart);
  if (path !== REGION_PICKER_HASH_PATH) return null;

  const query = new URLSearchParams(queryStart === -1 ? '' : body.slice(queryStart + 1));
  const aspect = query.get('aspect');
  const displayId = Number(query.get('displayId'));
  const width = positiveInt(query.get('pw'));
  const height = positiveInt(query.get('ph'));
  return {
    displayId: Number.isSafeInteger(displayId) ? displayId : 0,
    aspect: isAspectLock(aspect) ? aspect : 'free',
    ...(width !== undefined && height !== undefined ? { physicalSize: { width, height } } : {}),
  };
}
