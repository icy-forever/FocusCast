import type { Rect } from '../../shared/capture';

/** Place the compact recorder in the indicated display's work area, in Electron DIP. */
export function recordingOverlayBounds(area: Rect): Rect {
  const width = Math.min(596, Math.max(1, Math.floor(area.width)));
  const height = Math.min(78, Math.max(1, Math.floor(area.height)));
  return { width, height, x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.max(0, Math.min(18, Math.floor(area.height - height))) };
}

/** Keep the held part under the mouse as it crosses displays. Clamp only on drop or topology change. */
export function moveOverlayBounds(origin: Rect, from: { x: number; y: number }, to: { x: number; y: number }): Rect {
  return { ...origin, x: Math.round(origin.x + to.x - from.x), y: Math.round(origin.y + to.y - from.y) };
}

export function recoverOverlayBounds(bounds: Rect, area: Rect): Rect {
  const width = Math.min(bounds.width, Math.max(1, Math.floor(area.width)));
  const height = Math.min(bounds.height, Math.max(1, Math.floor(area.height)));
  return {
    width, height,
    x: Math.round(Math.max(area.x, Math.min(bounds.x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(bounds.y, area.y + area.height - height))),
  };
}
