/**
 * Per-frame geometry shared by every pass: where the backdrop, the rounded Content_Rect and the
 * screen picture land in the output for a viewport and zoom mode (Requirement 15.7).
 *
 * 'whole': background, shadow and the rounded frame are one scene that is zoomed together. The
 *   backdrop is drawn through the domain scene transform; the picture is sampled straight from the
 *   source texture with the combined transform, so the screen is resampled only once.
 * 'content': backdrop and frame stay put; only the picture inside the rounded Content_Rect zooms.
 *
 * Both modes satisfy the domain mapping `sourceToCanvas`: a normalized Source_Frame point n lands
 * at A + (n − c) · (Content_Rect size) · s, with A the Canvas center ('whole') or the Content_Rect
 * center ('content').
 */
import type { Viewport } from '../../domain/camera/types';
import { sceneTransform, type Layout, type Rect, type SceneTransform, type Size, type ZoomMode } from '../../domain/layout';
import type { Crop, DeepReadonly } from '../../domain/model';
import { cropUvRect } from './fit';

/** Per-axis affine map: x' = x · sx + ox, y' = y · sy + oy. */
export interface AxisMap {
  sx: number;
  sy: number;
  ox: number;
  oy: number;
}

export interface FrameGeometry {
  mode: ZoomMode;
  output: Size;
  /** Scene px → output px for background and shadow. Identity in 'content' mode. */
  backdrop: SceneTransform;
  /** Rounded clip of the picture, output px. */
  contentClip: Rect;
  /** Corner radius of `contentClip`, output px. */
  contentRadius: number;
  /** Normalized Source_Frame position → output px. */
  sourceToOutput: AxisMap;
  /** Output px → normalized Source_Frame position (inverse of `sourceToOutput`). */
  outputToSource: AxisMap;
}

export const IDENTITY_SCENE_TRANSFORM: Readonly<SceneTransform> = Object.freeze({ scale: 1, tx: 0, ty: 0 });

export function invertAxisMap(m: Readonly<AxisMap>): AxisMap {
  return { sx: 1 / m.sx, sy: 1 / m.sy, ox: -m.ox / m.sx, oy: -m.oy / m.sy };
}

/** `viewport` is expected to be clamped already (`clampViewport`). */
export function computeFrameGeometry(
  layout: DeepReadonly<Layout>,
  viewport: Readonly<Viewport>,
  mode: ZoomMode,
): FrameGeometry {
  const r = layout.contentRect;
  const s = viewport.scale;
  const anchorX = mode === 'whole' ? layout.canvas.width / 2 : r.x + r.w / 2;
  const anchorY = mode === 'whole' ? layout.canvas.height / 2 : r.y + r.h / 2;
  const wPx = r.w * s;
  const hPx = r.h * s;
  const sourceToOutput: AxisMap = {
    sx: wPx,
    sy: hPx,
    ox: anchorX - viewport.cx * wPx,
    oy: anchorY - viewport.cy * hPx,
  };
  const whole = mode === 'whole';
  return {
    mode,
    output: { width: layout.canvas.width, height: layout.canvas.height },
    backdrop: whole ? sceneTransform(viewport, layout, 'whole') : { ...IDENTITY_SCENE_TRANSFORM },
    contentClip: whole ? { x: sourceToOutput.ox, y: sourceToOutput.oy, w: wPx, h: hPx } : { x: r.x, y: r.y, w: r.w, h: r.h },
    contentRadius: whole ? layout.cornerRadiusPx * s : layout.cornerRadiusPx,
    sourceToOutput,
    outputToSource: invertAxisMap(sourceToOutput),
  };
}

/** Output px → texture UV of the captured frame, through the crop (the texture holds the uncropped frame). */
export function outputToTextureUv(geometry: Readonly<FrameGeometry>, crop: Readonly<Crop>): AxisMap {
  const c = cropUvRect(crop);
  const du = c.u1 - c.u0;
  const dv = c.v1 - c.v0;
  const m = geometry.outputToSource;
  return { sx: m.sx * du, sy: m.sy * dv, ox: c.u0 + m.ox * du, oy: c.v0 + m.oy * dv };
}

/**
 * Output px per texel of a `texture`-sized captured frame (the smaller of the two axes, so a
 * slightly anisotropic proxy never under-filters).
 */
export function outputPxPerTexel(geometry: Readonly<FrameGeometry>, crop: Readonly<Crop>, texture: Readonly<Size>): number {
  const c = cropUvRect(crop);
  const x = geometry.sourceToOutput.sx / (texture.width * (c.u1 - c.u0));
  const y = geometry.sourceToOutput.sy / (texture.height * (c.v1 - c.v0));
  return Math.min(x, y);
}
