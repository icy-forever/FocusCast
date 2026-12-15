/**
 * Picture layout (Requirements 15.3, 15.5, 15.6, 16.1, 16.2) and viewport geometry (7.6, 9.6).
 *
 * Coordinate spaces:
 *   - Normalized source space: [0, 1]² over the cropped Source_Frame (see model/schema.ts).
 *   - Source px: physical pixels of the cropped Source_Frame, origin at its top-left corner.
 *   - Canvas px: output pixels, origin at the Canvas top-left corner.
 *
 * The layout depends only on the output aspect ratio, the captured frame size, the crop and the
 * frame style. Timeline data (zoom segments, cuts, speed ranges, annotations, layout segments) is
 * never an input here, so switching the aspect ratio only re-lays out the picture and cannot
 * modify the timeline (Requirement 16.2).
 *
 * Every pixel quantity is a relative style value times the current Canvas short edge (or the
 * Content_Rect short edge for the corner radius). Layouts at two resolutions are therefore
 * proportional, up to the rounding of the Canvas long edge to an even integer (Requirement 15.6).
 */
import type { Viewport } from './camera/types';
import type { AspectRatio, Crop, DeepReadonly, FrameStyle, ProjectModel, Style } from './model';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Axis-aligned rectangle: top-left corner plus width and height. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Export resolution, equal to the Canvas SHORT edge (Requirement 25.2). */
export type ResolutionTier = 720 | 1080 | 1440 | 2160;

export const RESOLUTION_TIERS: readonly ResolutionTier[] = [720, 1080, 1440, 2160];

export type ZoomMode = Style['zoomMode'];

export interface LayoutInput {
  aspect: AspectRatio;
  /** Captured frame size in physical px, before crop (`ProjectModel.sourceFrame`). */
  sourceFrame: Size;
  /** Fractions of the captured frame removed from each edge (Requirement 15.5). */
  crop: Crop;
  frame: FrameStyle;
}

export interface Layout {
  /** Canvas size in px. Both edges are even integers; the short edge equals the requested one. */
  canvas: Size;
  /** Content_Rect in Canvas px (sub-pixel values allowed). Has the cropped source aspect ratio. */
  contentRect: Rect;
  /** Content_Rect corner radius in Canvas px. */
  cornerRadiusPx: number;
  /** Content_Rect drop shadow in Canvas px. */
  shadow: { blurPx: number; offsetXPx: number; offsetYPx: number; opacity: number };
  /** Cropped Source_Frame width / height. */
  sourceAspect: number;
  /** Cropped Source_Frame size in physical px (fractional when the crop doesn't land on a pixel). */
  sourceSize: Size;
}

/** Affine map q' = q * scale + (tx, ty); see `sceneTransform` for what q is in each mode. */
export interface SceneTransform {
  scale: number;
  tx: number;
  ty: number;
}

/** Width:height of each fixed output aspect ratio (Requirement 16.1). */
const FIXED_ASPECTS: Readonly<Record<Exclude<AspectRatio, 'original'>, readonly [number, number]>> = {
  '16:9': [16, 9],
  '9:16': [9, 16],
  '1:1': [1, 1],
  '4:3': [4, 3],
};

/** Picks the fields of a project that determine its layout. */
export function layoutInputFromProject(
  project: DeepReadonly<Pick<ProjectModel, 'style' | 'sourceFrame' | 'crop'>>,
): DeepReadonly<LayoutInput> {
  return {
    aspect: project.style.aspect,
    sourceFrame: project.sourceFrame,
    crop: project.crop,
    frame: project.style.frame,
  };
}

/** The cropped Source_Frame size in physical px. */
export function croppedSourceSize(sourceFrame: Readonly<Size>, crop: Readonly<Crop>): Size {
  return {
    width: sourceFrame.width * (1 - crop.left - crop.right),
    height: sourceFrame.height * (1 - crop.top - crop.bottom),
  };
}

function roundToEven(x: number): number {
  return 2 * Math.round(x / 2);
}

/**
 * Canvas size for an aspect ratio at a given short edge. 'original' uses the cropped source
 * aspect. The long edge is rounded to the nearest even integer because H.264 needs even sizes.
 *
 * @param shortEdge Canvas short edge in px; must be a positive even integer (every
 *   ResolutionTier is). Preview callers can use `2 * Math.floor(px / 2)`.
 * @throws RangeError for an invalid short edge or a non-positive source size.
 */
export function canvasSize(aspect: AspectRatio, croppedSourceSize: Readonly<Size>, shortEdge: number): Size {
  if (!Number.isInteger(shortEdge) || shortEdge <= 0 || shortEdge % 2 !== 0) {
    throw new RangeError(`Canvas short edge must be a positive even integer, got ${shortEdge}`);
  }
  let rw: number;
  let rh: number;
  if (aspect === 'original') {
    rw = croppedSourceSize.width;
    rh = croppedSourceSize.height;
    if (!(rw > 0 && rh > 0 && Number.isFinite(rw) && Number.isFinite(rh))) {
      throw new RangeError(`Source size must be positive, got ${rw}x${rh}`);
    }
  } else {
    [rw, rh] = FIXED_ASPECTS[aspect];
  }
  // Max() is a float guard: the nearest even integer to shortEdge * r (r >= 1) is never below an
  // even shortEdge.
  if (rw >= rh) return { width: Math.max(shortEdge, roundToEven((shortEdge * rw) / rh)), height: shortEdge };
  return { width: shortEdge, height: Math.max(shortEdge, roundToEven((shortEdge * rh) / rw)) };
}

/** Largest rect with the given aspect ratio inside the canvas minus `pad` on every side, centered. */
function fitCentered(aspect: number, canvas: Size, pad: number): Rect {
  const availW = canvas.width - 2 * pad;
  const availH = canvas.height - 2 * pad;
  let w: number;
  let h: number;
  if (availW / availH > aspect) {
    h = availH;
    w = h * aspect;
  } else {
    w = availW;
    h = w / aspect;
  }
  return { x: (canvas.width - w) / 2, y: (canvas.height - h) / 2, w, h };
}

/**
 * Canvas size and Content_Rect for an export or preview resolution (Requirements 15.3, 15.6).
 * Padding is `frame.padding × Canvas short edge` on every side; Content_Rect is the largest rect
 * with the cropped source aspect that fits inside the padded area, centered.
 *
 * @param shortEdge Canvas short edge in px (see `canvasSize`).
 */
export function computeLayout(input: DeepReadonly<LayoutInput>, shortEdge: number): Layout {
  const sourceSize = croppedSourceSize(input.sourceFrame, input.crop);
  const sourceAspect = sourceSize.width / sourceSize.height;
  const canvas = canvasSize(input.aspect, sourceSize, shortEdge);
  const canvasShort = Math.min(canvas.width, canvas.height);
  const contentRect = fitCentered(sourceAspect, canvas, input.frame.padding * canvasShort);
  const { shadow } = input.frame;
  return {
    canvas,
    contentRect,
    cornerRadiusPx: input.frame.cornerRadius * Math.min(contentRect.w, contentRect.h),
    shadow: {
      blurPx: shadow.blur * canvasShort,
      offsetXPx: shadow.offsetX * canvasShort,
      offsetYPx: shadow.offsetY * canvasShort,
      opacity: shadow.opacity,
    },
    sourceAspect,
    sourceSize,
  };
}

/** Clamps `value` to [lo, hi]; centers it when the range is empty (only from float error). */
function clampAxis(value: number, lo: number, hi: number): number {
  if (lo > hi) return (lo + hi) / 2;
  return Math.min(Math.max(value, lo), hi);
}

/**
 * Range of a whole-mode viewport center on one axis, in normalized source units. The visible scene
 * window [P − extent/(2s), P + extent/(2s)] must stay inside [0, extent], where P is the Canvas
 * position of the center: P = rectStart + c × rectSize.
 */
function wholeAxisRange(extent: number, rectStart: number, rectSize: number, scale: number): [number, number] {
  const halfWindow = extent / 2 / scale;
  return [(halfWindow - rectStart) / rectSize, (extent - halfWindow - rectStart) / rectSize];
}

/**
 * Keeps a viewport inside the zoomable area (Requirement 7.6). Scale below 1 (or non-finite) becomes
 * 1; a non-finite center becomes 0.5.
 *   - 'content': the visible source window [c − 0.5/s, c + 0.5/s] stays inside [0, 1]².
 *   - 'whole': the visible scene window [P − C/s, P + C/s] stays inside the Canvas, where P is the
 *     Canvas position of (cx, cy) and C the Canvas center. At s = 1 this forces P = C (identity).
 */
export function clampViewport(v: Readonly<Viewport>, layout: DeepReadonly<Layout>, mode: ZoomMode): Viewport {
  const scale = Number.isFinite(v.scale) ? Math.max(1, v.scale) : 1;
  const cx = Number.isFinite(v.cx) ? v.cx : 0.5;
  const cy = Number.isFinite(v.cy) ? v.cy : 0.5;
  if (mode === 'content') {
    const half = 0.5 / scale;
    return { cx: clampAxis(cx, half, 1 - half), cy: clampAxis(cy, half, 1 - half), scale };
  }
  const { canvas, contentRect: r } = layout;
  const [xLo, xHi] = wholeAxisRange(canvas.width, r.x, r.w, scale);
  const [yLo, yHi] = wholeAxisRange(canvas.height, r.y, r.h, scale);
  return { cx: clampAxis(cx, xLo, xHi), cy: clampAxis(cy, yLo, yHi), scale };
}

/**
 * Canvas px where the viewport center lands: the Canvas center in 'whole' mode, the Content_Rect
 * center in 'content' mode.
 */
function viewAnchor(layout: DeepReadonly<Layout>, mode: ZoomMode): Point {
  if (mode === 'whole') return { x: layout.canvas.width / 2, y: layout.canvas.height / 2 };
  const r = layout.contentRect;
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/**
 * Canvas px of a normalized source point seen through the camera. The viewport is used as given;
 * clamp it first with `clampViewport` (the camera engine does).
 *
 * Both modes: q' = A + (p − c) × (Content_Rect size) × s, where A is the Canvas center ('whole') or
 * the Content_Rect center ('content'). In 'content' mode the result is only drawn inside Content_Rect.
 */
export function sourceToCanvas(
  p: Readonly<Point>,
  v: Readonly<Viewport>,
  layout: DeepReadonly<Layout>,
  mode: ZoomMode,
): Point {
  const a = viewAnchor(layout, mode);
  const r = layout.contentRect;
  return { x: a.x + (p.x - v.cx) * r.w * v.scale, y: a.y + (p.y - v.cy) * r.h * v.scale };
}

/** Inverse of `sourceToCanvas`, e.g. for clicking a focus point on the preview (Requirement 9.6). */
export function canvasToSource(
  q: Readonly<Point>,
  v: Readonly<Viewport>,
  layout: DeepReadonly<Layout>,
  mode: ZoomMode,
): Point {
  const a = viewAnchor(layout, mode);
  const r = layout.contentRect;
  return { x: v.cx + (q.x - a.x) / (r.w * v.scale), y: v.cy + (q.y - a.y) / (r.h * v.scale) };
}

/**
 * The region of normalized source space the viewport shows, e.g. for the viewport frame overlay
 * (Requirement 9.6). 'content': the window inside Content_Rect. 'whole': the whole Canvas mapped
 * back to source space, which extends past [0, 1]² wherever background or padding is visible.
 */
export function visibleSourceRect(v: Readonly<Viewport>, layout: DeepReadonly<Layout>, mode: ZoomMode): Rect {
  if (mode === 'content') {
    const half = 0.5 / v.scale;
    return { x: v.cx - half, y: v.cy - half, w: 2 * half, h: 2 * half };
  }
  const r = layout.contentRect;
  const topLeft = canvasToSource({ x: 0, y: 0 }, v, layout, mode);
  return {
    x: topLeft.x,
    y: topLeft.y,
    w: layout.canvas.width / (r.w * v.scale),
    h: layout.canvas.height / (r.h * v.scale),
  };
}

/**
 * Affine transform for the compositor, q' = q × scale + (tx, ty):
 *   - 'whole': q is a point of the unzoomed scene in Canvas px (background, shadow, Content_Rect and
 *     the picture inside it); scale = s and t = C − P × s, i.e. q' = (q − P) × s + C, where P is
 *     the unzoomed Canvas position of (cx, cy) and C the Canvas center.
 *   - 'content': q is a point in source px; the result is in Canvas px and is drawn clipped to
 *     Content_Rect, while background and frame stay unscaled.
 * Consistent with `sourceToCanvas` in both modes.
 */
export function sceneTransform(v: Readonly<Viewport>, layout: DeepReadonly<Layout>, mode: ZoomMode): SceneTransform {
  const r = layout.contentRect;
  const s = v.scale;
  if (mode === 'whole') {
    const px = r.x + v.cx * r.w;
    const py = r.y + v.cy * r.h;
    return { scale: s, tx: layout.canvas.width / 2 - px * s, ty: layout.canvas.height / 2 - py * s };
  }
  // Content_Rect has the source aspect ratio, so r.w / sourceWidth = r.h / sourceHeight (uniform).
  return {
    scale: (r.w * s) / layout.sourceSize.width,
    tx: r.x + r.w / 2 - v.cx * r.w * s,
    ty: r.y + r.h / 2 - v.cy * r.h * s,
  };
}
