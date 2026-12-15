/**
 * Camera viewport. (cx, cy) is the point in normalized SOURCE space that the camera centers on;
 * scale 1 = full view, scale s shows 1/s of the zoomable area per axis.
 *
 * Normalized source space is [0, 1]² over the cropped Source_Frame. What "the zoomable area" is
 * depends on the zoom mode (Requirement 15.7); `clampViewport` in `../layout.ts` keeps a viewport
 * inside it (Requirement 7.6):
 *   - 'content': only the picture inside Content_Rect zooms; the zoomable area is the Source_Frame.
 *   - 'whole': the whole scene (background, shadow, rounded Content_Rect) zooms; the zoomable area
 *     is the Canvas.
 */
export interface Viewport {
  cx: number;
  cy: number;
  scale: number;
}

/** Full view, centered. Frozen so a shared constant can't be mutated by accident. */
export const IDENTITY_VIEWPORT: Readonly<Viewport> = Object.freeze({ cx: 0.5, cy: 0.5, scale: 1 });
