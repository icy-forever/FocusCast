/**
 * Render layer: WebGL2 compositor and overlay drawing, shared by the preview player and the
 * offscreen export renderer. Consumes per-frame draw state computed by `src/domain` and turns
 * it into pixels. Runs in a renderer process only.
 */
export { createCompositor, DEFAULT_PASSES, type CompositorOptions } from './compositor';
export type { Compositor, FrameContext, FrameSource, RenderQuality } from './types';
export type { GlEnv, Pass, PassFactory, PassFrame } from './passes/types';
export { CONTENT_HAIRLINE_ALPHA, PLACEHOLDER_COLOR } from './passes/content';
export { MISSING_IMAGE_COLOR } from './passes/background';
export { computeFrameGeometry, type FrameGeometry } from './math/geometry';
export {
  DEFAULT_WALLPAPER_ID,
  WALLPAPERS,
  getWallpaper,
  type WallpaperDef,
  type WallpaperInfo,
} from './wallpapers';
