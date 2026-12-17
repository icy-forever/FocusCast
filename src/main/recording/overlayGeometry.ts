import type { Rect } from '../../shared/capture';

/** Place the compact recorder in the indicated display's work area, in Electron DIP. */
export function recordingOverlayBounds(area: Rect): Rect {
  const width = Math.min(596, Math.max(1, Math.floor(area.width)));
  const height = Math.min(78, Math.max(1, Math.floor(area.height)));
  return { width, height, x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.max(0, Math.min(18, Math.floor(area.height - height))) };
}
