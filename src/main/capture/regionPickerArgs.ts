/**
 * Pure parts of the region picker: IPC argument parsers and the DIP → physical conversion.
 * No Electron import, so they are unit-tested in regionPickerArgs.test.ts.
 */
import { isAspectLock, type PickRegionRequest, type Rect } from '../../shared/capture';
import { MIN_REGION_SIZE_PHYSICAL } from '../../shared/regionPickerRoute';

/** Larger than any virtual desktop; rejects absurd values before any arithmetic. */
const MAX_COORDINATE = 100_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectSingleArg(args: readonly unknown[]): unknown {
  if (args.length !== 1) throw new TypeError(`Expected 1 argument, received ${args.length}`);
  return args[0];
}

function finiteInRange(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new TypeError(`${name} must be a finite number in [${min}, ${max}]`);
  }
  return value;
}

/** `capture:pickRegion` → `[{ displayId?, aspect }]`. */
export function parsePickRegionArgs(args: readonly unknown[]): [PickRegionRequest] {
  const raw = expectSingleArg(args);
  if (!isPlainObject(raw)) throw new TypeError('Expected a { displayId?, aspect } object');
  const aspect = raw['aspect'];
  if (!isAspectLock(aspect)) throw new TypeError('aspect must be one of 16:9, 9:16, 1:1, 4:3, free');
  const displayId = raw['displayId'];
  if (displayId === undefined) return [{ aspect }];
  if (typeof displayId !== 'number' || !Number.isSafeInteger(displayId)) {
    throw new TypeError('displayId must be an integer');
  }
  return [{ displayId, aspect }];
}

/** `capture:regionPicked` → `[rect]` in DIP relative to the picker's display. */
export function parseRegionPickedArgs(args: readonly unknown[]): [Rect] {
  const raw = expectSingleArg(args);
  if (!isPlainObject(raw)) throw new TypeError('Expected a { x, y, width, height } object');
  const rect = {
    x: finiteInRange(raw['x'], 'x', -MAX_COORDINATE, MAX_COORDINATE),
    y: finiteInRange(raw['y'], 'y', -MAX_COORDINATE, MAX_COORDINATE),
    width: finiteInRange(raw['width'], 'width', 0, MAX_COORDINATE),
    height: finiteInRange(raw['height'], 'height', 0, MAX_COORDINATE),
  };
  if (rect.width === 0 || rect.height === 0) throw new TypeError('width and height must be positive');
  return [rect];
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * Converts a picker rect (DIP, relative to the display's top-left) to physical virtual-desktop
 * pixels: scale by the display's factor, round to whole pixels, then clamp inside the display and
 * enforce the minimum size. This matches Chromium's per-display DIP → screen mapping
 * (`screen.dipToScreenRect`), without passing fractional values to Electron.
 */
export function relativeDipToPhysical(
  rect: Rect,
  displayPhysical: Rect,
  scaleFactor: number,
  minSize: number = MIN_REGION_SIZE_PHYSICAL,
): Rect {
  const width = clamp(
    Math.round(rect.width * scaleFactor),
    Math.min(minSize, displayPhysical.width),
    displayPhysical.width,
  );
  const height = clamp(
    Math.round(rect.height * scaleFactor),
    Math.min(minSize, displayPhysical.height),
    displayPhysical.height,
  );
  const x = clamp(Math.round(rect.x * scaleFactor), 0, displayPhysical.width - width);
  const y = clamp(Math.round(rect.y * scaleFactor), 0, displayPhysical.height - height);
  return { x: displayPhysical.x + x, y: displayPhysical.y + y, width, height };
}
