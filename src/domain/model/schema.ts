/**
 * Zod schemas for `project.json`. These schemas are the single source of truth for the project
 * model: every model type below is inferred from them with `z.infer`.
 *
 * Conventions (design.md "坐标系与时间模型", Requirement 15.6):
 *   - Times are Source_Time in seconds.
 *   - Positions are normalized to the cropped Source_Frame: (0, 0) is the top-left corner and
 *     (1, 1) the bottom-right corner. A field that is normalized to the Canvas instead says so.
 *   - Sizes are fractions of a reference length named in the field's comment (usually the Canvas
 *     short edge), never pixels, so every export resolution gets the same layout. The only pixel
 *     values in the model are `sourceFrame.width` and `sourceFrame.height`.
 *   - Objects are strict: unknown keys are rejected rather than silently dropped, so a file from a
 *     newer or foreign writer fails with a precise path instead of losing data on the next save.
 */
import { z } from 'zod';
import { CURSOR_HOTSPOT, CURSOR_PRESS, CURSOR_SIZE } from './cursorSize';

/** Current `project.json` format version. Bump it together with a migration (task 4.2). */
export const CURRENT_FORMAT_VERSION = 2;

/** Minimum Zoom_Segment length in seconds (Requirements 6.8, 9.4). */
export const MIN_ZOOM_SEGMENT_SECONDS = 0.5;

/** Tolerance for floating-point comparisons in cross-field checks. */
const EPS = 1e-9;

type IssueSink = Pick<z.core.$RefinementCtx, 'addIssue'>;

function addIssue(ctx: IssueSink, path: PropertyKey[], message: string): void {
  ctx.addIssue({ code: 'custom', message, path });
}

// ---------------------------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------------------------

/** Finite number in [min, max]. zod 4 already rejects NaN and ±Infinity for every number. */
const between = (min: number, max: number) => z.number().min(min).max(max);
const unit = between(0, 1);
const seconds = z.number().min(0);
const nonEmpty = z.string().min(1, 'Must not be empty');

export const ColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'Expected a color in the form #RRGGBB or #RRGGBBAA');

/** Point normalized to the Source_Frame (or to the Canvas where a field says so). */
export const NormPointSchema = z.strictObject({ x: unit, y: unit });

/** Axis-aligned rectangle normalized like NormPoint; it must lie inside the unit square. */
export const NormRectSchema = z
  .strictObject({ x: unit, y: unit, w: z.number().gt(0).max(1), h: z.number().gt(0).max(1) })
  .superRefine((r, ctx) => {
    if (r.x + r.w > 1 + EPS) addIssue(ctx, ['w'], 'Rectangle extends past the right edge (x + w must be <= 1)');
    if (r.y + r.h > 1 + EPS) addIssue(ctx, ['h'], 'Rectangle extends past the bottom edge (y + h must be <= 1)');
  });

function checkTimeOrder(r: { start: number; end: number }, ctx: IssueSink, minLength = 0): void {
  if (r.end <= r.start) addIssue(ctx, ['end'], 'Must be greater than start');
  else if (r.end - r.start < minLength - EPS) addIssue(ctx, ['end'], `Must be at least ${minLength} s after start`);
}

/** Generic Source_Time interval, e.g. a keystroke-hiding range (Requirement 18.6). */
export const TimeRangeSchema = z
  .strictObject({ start: seconds, end: seconds })
  .superRefine((r, ctx) => checkTimeOrder(r, ctx));

// ---------------------------------------------------------------------------------------------
// Timeline items
// ---------------------------------------------------------------------------------------------

export const EasingSchema = z.enum(['linear', 'easeInOut', 'easeOut', 'spring']);

/** Zoom_Segment (Requirements 6, 8, 9). */
export const ZoomSegmentSchema = z
  .strictObject({
    id: nonEmpty,
    start: seconds,
    end: seconds,
    /** Zoom factor; the UI steps it by 0.1 (Requirement 9.5). */
    scale: between(1.1, 5),
    focusMode: z.enum(['follow', 'fixed']),
    /** Fixed focus point. Required when focusMode is 'fixed'; kept but ignored for 'follow'. */
    focus: NormPointSchema.optional(),
    /** Enter/exit transition lengths in Source_Time seconds; compressed at runtime when they do
     *  not fit the segment (Requirement 8.6), so their sum may exceed the segment length here. */
    enter: between(0.1, 2),
    exit: between(0.1, 2),
    easing: EasingSchema,
    origin: z.enum(['auto', 'manual']),
  })
  .superRefine((s, ctx) => {
    checkTimeOrder(s, ctx, MIN_ZOOM_SEGMENT_SECONDS);
    if (s.focusMode === 'fixed' && s.focus === undefined) {
      addIssue(ctx, ['focus'], "Required when focusMode is 'fixed'");
    }
  });

/** Cut_Range: removed from the output (Requirement 20.1). Cuts may overlap; Time_Mapper unions them. */
export const CutRangeSchema = z
  .strictObject({ id: nonEmpty, start: seconds, end: seconds })
  .superRefine((r, ctx) => checkTimeOrder(r, ctx));

/** Speed_Range (Requirement 20.3). Speed ranges never overlap each other. */
export const SpeedRangeSchema = z
  .strictObject({ id: nonEmpty, start: seconds, end: seconds, speed: between(0.25, 8) })
  .superRefine((r, ctx) => checkTimeOrder(r, ctx));

export const WebcamLayoutSchema = z.enum(['hidden', 'pip', 'fullscreen', 'split']);

/**
 * Layout_Segment (Requirement 17.2). Segments never overlap; time not covered by any segment uses
 * the default layout ('pip' when the project has a webcam track, Requirement 17.1).
 */
export const LayoutSegmentSchema = z
  .strictObject({ id: nonEmpty, start: seconds, end: seconds, layout: WebcamLayoutSchema })
  .superRefine((r, ctx) => checkTimeOrder(r, ctx));

/** Annotation line width as a fraction of the Canvas short edge (at zoom 1.0 when source-anchored). */
const lineWidth = between(0.001, 0.05);

/**
 * Annotations (Requirement 19). Every annotation carries `anchor`; only text may be anchored to the
 * Canvas (19.2), every other kind is always anchored to the Source_Frame (19.3).
 */
export const TextAnnotationSchema = z
  .strictObject({
    id: nonEmpty,
    start: seconds,
    end: seconds,
    kind: z.literal('text'),
    anchor: z.enum(['source', 'canvas']),
    /** Text box, normalized to the Source_Frame or to the Canvas depending on `anchor`. */
    rect: NormRectSchema,
    text: z.string(),
    /** Font size as a fraction of the Canvas short edge (at zoom 1.0 when source-anchored). */
    fontSize: between(0.005, 0.25),
    color: ColorSchema,
  })
  .superRefine((a, ctx) => checkTimeOrder(a, ctx));

const sourceAnchor = z.literal('source', 'Only text annotations can be anchored to the canvas');

export const ArrowAnnotationSchema = z
  .strictObject({
    id: nonEmpty,
    start: seconds,
    end: seconds,
    kind: z.literal('arrow'),
    anchor: sourceAnchor,
    from: NormPointSchema,
    to: NormPointSchema,
    color: ColorSchema,
    lineWidth,
  })
  .superRefine((a, ctx) => checkTimeOrder(a, ctx));

export const RectAnnotationSchema = z
  .strictObject({
    id: nonEmpty,
    start: seconds,
    end: seconds,
    kind: z.literal('rect'),
    anchor: sourceAnchor,
    rect: NormRectSchema,
    color: ColorSchema,
    lineWidth,
  })
  .superRefine((a, ctx) => checkTimeOrder(a, ctx));

/** Blur/mosaic region. Always Source_Frame-anchored, no fades (Requirements 19.3, 19.4, 19.6). */
export const RedactAnnotationSchema = z
  .strictObject({
    id: nonEmpty,
    start: seconds,
    end: seconds,
    kind: z.literal('redact'),
    anchor: z.literal('source', 'Redact regions are always anchored to the source frame'),
    rect: NormRectSchema,
    style: z.enum(['gaussian', 'mosaic']),
    /** 0 = weakest, 1 = strongest blur or coarsest mosaic. */
    strength: unit,
  })
  .superRefine((a, ctx) => checkTimeOrder(a, ctx));

export const AnnotationSchema = z.discriminatedUnion('kind', [
  TextAnnotationSchema,
  ArrowAnnotationSchema,
  RectAnnotationSchema,
  RedactAnnotationSchema,
]);

// ---------------------------------------------------------------------------------------------
// Style (Requirement 24.1)
// ---------------------------------------------------------------------------------------------

export const AspectRatioSchema = z.enum(['16:9', '9:16', '1:1', '4:3', 'original']);

/** Background blur strength: 0 = sharp, 1 = maximum blur (Requirement 15.2). */
const backgroundBlur = unit;

export const GradientStopSchema = z.strictObject({ color: ColorSchema, pos: unit });

/** Background (Requirement 15.1). Image backgrounds cover the Canvas. */
export const BackgroundSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('solid'), color: ColorSchema }),
  z
    .strictObject({
      type: z.literal('gradient'),
      /** Degrees, CSS linear-gradient convention (0 points up, 90 points right). */
      angle: between(0, 360),
      /** 2 to 5 stops with non-decreasing positions. */
      stops: z.array(GradientStopSchema).min(2).max(5),
      blur: backgroundBlur,
    })
    .superRefine((g, ctx) => {
      let previous: number | undefined;
      g.stops.forEach((stop, i) => {
        if (previous !== undefined && stop.pos < previous - EPS) {
          addIssue(ctx, ['stops', i, 'pos'], 'Gradient stop positions must be in ascending order');
        }
        previous = stop.pos;
      });
    }),
  /** Built-in wallpaper, referenced by catalog id. */
  z.strictObject({ type: z.literal('wallpaper'), id: nonEmpty, blur: backgroundBlur }),
  /** User image; absolute path or relative to the project directory. */
  z.strictObject({ type: z.literal('image'), path: nonEmpty, blur: backgroundBlur }),
]);

/** Content_Rect drop shadow. Blur and offsets are fractions of the Canvas short edge. */
export const ShadowStyleSchema = z.strictObject({
  blur: between(0, 0.2),
  opacity: unit,
  offsetX: between(-0.2, 0.2),
  offsetY: between(-0.2, 0.2),
});

/** Content_Rect framing (Requirements 15.3, 15.4). */
export const FrameStyleSchema = z.strictObject({
  /** Fraction of the Canvas short edge. */
  padding: between(0, 0.25),
  /** Fraction of the Content_Rect short edge. */
  cornerRadius: between(0, 0.1),
  shadow: ShadowStyleSchema,
});

/** Cursor rendering (Requirements 10.4, 11, 12). */
export const CursorStyleSchema = z.strictObject({
  hidden: z.boolean(),
  // Keep all original ids. 'system' is a semantic fallback, not a captured native bitmap.
  style: z.enum(['system', 'macos', 'windows', 'dot', 'dart', 'ring']),
  /** Multiplier of the native cursor size in Source_Frame pixels; grows with the zoom (11.4). */
  size: between(CURSOR_SIZE.min, CURSOR_SIZE.max),
  /** 0 draws the raw recorded positions (11.2). */
  smoothing: between(0, 100),
  tilt: z.strictObject({ enabled: z.boolean(), maxDeg: between(0, 30) }),
  idleHide: z.strictObject({ enabled: z.boolean(), seconds: between(1, 10) }),
  motionBlur: z.boolean(),
  /** Absent values preserve legacy colors or use the selected skin's own palette. */
  fill: ColorSchema.optional(),
  stroke: ColorSchema.optional(),
  shadow: unit.optional(),
  /** A point on the glyph in unscaled pixels relative to its natural tip/center; not a log offset. */
  hotspot: z.strictObject({
    x: between(CURSOR_HOTSPOT.min, CURSOR_HOTSPOT.max), y: between(CURSOR_HOTSPOT.min, CURSOR_HOTSPOT.max),
  }).optional(),
  /** Fractional shrink under a held press; absent retains the original 15% shrink. */
  press: between(CURSOR_PRESS.min, CURSOR_PRESS.max).optional(),
});

/** Click effect (Requirement 13). */
export const ClickEffectStyleSchema = z.strictObject({
  style: z.enum(['ripple', 'solid', 'none']),
  leftColor: ColorSchema,
  rightColor: ColorSchema,
  /** Output_Time seconds (13.3). */
  duration: between(0.2, 1),
  sound: z.strictObject({ enabled: z.boolean(), id: z.enum(['soft', 'tap', 'mech']), volume: unit }),
});

/** Spotlight (Requirement 14). */
export const SpotlightStyleSchema = z.strictObject({
  enabled: z.boolean(),
  /** Fraction of the Viewport width. */
  radius: between(0.05, 0.4),
  /** Dimming opacity outside the spotlight. */
  opacity: between(0, 0.9),
  /** Edge softness: 0 = hard edge, 1 = softest. */
  feather: unit,
  scope: z.enum(['always', 'zoomOnly']),
});

/** Spring parameters for unit mass. */
export const SpringParamsSchema = z.strictObject({
  stiffness: between(1, 1000),
  damping: between(1, 200),
});

/** Camera follow (Requirements 7.4, 7.7, 16.3). */
export const CameraFollowSchema = z.strictObject({
  /** 'custom' uses `custom`; the presets are critically damped (see FOLLOW_SPEED_PRESETS). */
  speed: z.enum(['slow', 'medium', 'fast', 'custom']),
  custom: SpringParamsSchema,
  /** Dead_Zone as a fraction of the Viewport width and height. */
  deadZone: between(0, 0.9),
  /** Portrait fill: fill the Canvas height and follow horizontally outside zoom segments. */
  portraitFill: z.boolean(),
});

/** Auto zoom generation parameters (Requirement 6); times are seconds. */
export const AutoZoomParamsSchema = z.strictObject({
  enabled: z.boolean(),
  mergeGap: between(0.5, 10),
  preRoll: between(0, 5),
  postRoll: between(0, 10),
  defaultScale: between(1.1, 5),
  enter: between(0.1, 2),
  exit: between(0.1, 2),
  easing: EasingSchema,
});

/** Camera motion blur (Requirement 10). Intensity 0 behaves like disabled. */
export const MotionBlurStyleSchema = z.strictObject({ enabled: z.boolean(), intensity: unit });

/** Webcam overlay (Requirement 17.3, 17.6). */
export const WebcamStyleSchema = z
  .strictObject({
    position: z.enum(['topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'custom']),
    /** Center of the overlay, normalized to the Canvas. Required when position is 'custom'. */
    customPos: NormPointSchema.nullable(),
    /** Fraction of the Canvas short edge. */
    size: between(0.1, 0.4),
    shape: z.enum(['circle', 'roundedRect', 'square']),
    /** Border width is a fraction of the Canvas short edge. */
    border: z.strictObject({ width: between(0, 0.05), color: ColorSchema }),
    shadow: z.boolean(),
    mirror: z.boolean(),
    shrinkOnZoom: z.boolean(),
  })
  .superRefine((w, ctx) => {
    if (w.position === 'custom' && w.customPos === null) {
      addIssue(ctx, ['customPos'], "Required when position is 'custom'");
    }
  });

/** Keystroke overlay (Requirement 18). */
export const KeystrokeStyleSchema = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(['shortcuts', 'all']),
  position: z.enum(['bottomCenter', 'bottomLeft', 'bottomRight', 'topCenter']),
  theme: z.enum(['light', 'dark']),
  /** Multiplier of the default bubble size (which is itself relative to the Canvas short edge). */
  size: between(0.5, 2),
});

/**
 * Style: everything a Preset stores (Requirement 24.1). The output aspect ratio lives here and only
 * here; the project reads it from `style.aspect` (design.md's separate `canvas.aspect` was folded
 * in so that applying a preset also switches the aspect ratio, as 24.1 requires).
 */
export const StyleSchema = z.strictObject({
  aspect: AspectRatioSchema,
  /** 'whole' zooms background and frame with the screen (default); 'content' zooms only the screen. */
  zoomMode: z.enum(['whole', 'content']),
  background: BackgroundSchema,
  frame: FrameStyleSchema,
  cursor: CursorStyleSchema,
  clickEffect: ClickEffectStyleSchema,
  spotlight: SpotlightStyleSchema,
  cameraFollow: CameraFollowSchema,
  autoZoom: AutoZoomParamsSchema,
  motionBlur: MotionBlurStyleSchema,
  webcam: WebcamStyleSchema,
  keystroke: KeystrokeStyleSchema,
});

// ---------------------------------------------------------------------------------------------
// Project
// ---------------------------------------------------------------------------------------------

/** Media file references: absolute paths or paths relative to the project directory. */
export const ProjectMediaSchema = z.strictObject({
  screen: nonEmpty,
  audioSystem: nonEmpty.optional(),
  audioMic: nonEmpty.optional(),
  webcam: nonEmpty.optional(),
});

/** Captured screen size in physical pixels, before crop. */
export const SourceFrameSizeSchema = z.strictObject({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

/** Each edge is below 0.5, so opposite edges always leave a non-empty frame. */
const cropEdge = z.number().min(0).lt(0.5);

/** Crop as fractions of the captured frame per edge (Requirement 15.5). */
export const CropSchema = z.strictObject({ top: cropEdge, bottom: cropEdge, left: cropEdge, right: cropEdge });

/** Per-track mix (Requirement 21.8): volume 1 = 100%, up to 2 = 200%. */
export const AudioMixSchema = z.strictObject({
  systemVolume: between(0, 2),
  micVolume: between(0, 2),
  systemMuted: z.boolean(),
  micMuted: z.boolean(),
});

/** Intentional recorder flag; seconds on the original source clock, never on the edited timeline. */
export const MAX_MANUAL_MARKERS = 10_000;
export const ManualMarkerSchema = z.strictObject({
  id: nonEmpty.max(80),
  t: seconds,
  label: nonEmpty.max(80),
});

const ProjectObjectSchema = z.strictObject({
  formatVersion: z.literal(CURRENT_FORMAT_VERSION),
  media: ProjectMediaSchema,
  /**
   * Captured frame size before crop. The Source_Frame used for camera math and composition is this
   * size minus `crop`; all normalized positions in the model refer to that cropped Source_Frame.
   */
  sourceFrame: SourceFrameSizeSchema,
  crop: CropSchema,
  /** Total Source_Time length in seconds. Every timeline item must end within it. */
  duration: z.number().positive(),
  /** Input_Event_Log file (events.jsonl), absolute or relative to the project directory. */
  inputLogRef: nonEmpty,
  /** Sorted by start and non-overlapping (Requirement 6.5). */
  zoomSegments: z.array(ZoomSegmentSchema),
  cutRanges: z.array(CutRangeSchema),
  /** Non-destructive clip boundaries, strictly increasing in Source_Time. */
  videoSplits: z.array(seconds).max(10_000),
  /** Older projects omit this field. Equal times are allowed; IDs distinguish adjacent flags. */
  manualMarkers: z.array(ManualMarkerSchema).max(MAX_MANUAL_MARKERS).optional(),
  /** Non-overlapping, in any order (Requirement 20.4). */
  speedRanges: z.array(SpeedRangeSchema),
  annotations: z.array(AnnotationSchema),
  /** Non-overlapping, in any order. */
  layoutSegments: z.array(LayoutSegmentSchema),
  keystrokeHideRanges: z.array(TimeRangeSchema),
  audio: AudioMixSchema,
  /** Also holds the output aspect ratio (`style.aspect`). */
  style: StyleSchema,
});

type ProjectShape = z.infer<typeof ProjectObjectSchema>;
type TimedItem = { readonly start: number; readonly end: number };
type IdentifiedItem = TimedItem & { readonly id: string };

const TIMED_COLLECTIONS = [
  'zoomSegments',
  'cutRanges',
  'speedRanges',
  'annotations',
  'layoutSegments',
  'keystrokeHideRanges',
] as const;

const ID_COLLECTIONS = ['zoomSegments', 'cutRanges', 'speedRanges', 'annotations', 'layoutSegments'] as const;

/** Cross-item invariants that single-item schemas cannot express. */
function checkProjectInvariants(p: ProjectShape, ctx: IssueSink): void {
  for (const key of TIMED_COLLECTIONS) {
    const items: readonly TimedItem[] = p[key];
    items.forEach((item, i) => {
      if (item.end > p.duration + EPS) {
        addIssue(ctx, [key, i, 'end'], `Must not exceed the project duration (${p.duration} s)`);
      }
    });
  }

  p.videoSplits.forEach((split, i) => {
    if (split <= 0 || split >= p.duration) addIssue(ctx, ['videoSplits', i], 'Split must lie strictly within project duration');
    if (i > 0 && split <= p.videoSplits[i - 1]! + EPS) addIssue(ctx, ['videoSplits', i], 'Splits must be unique and strictly sorted');
  });

  // Ids are unique across all tracks so selection and history can refer to items by id alone.
  const seen = new Map<string, string>();
  for (const key of ID_COLLECTIONS) {
    const items: readonly IdentifiedItem[] = p[key];
    items.forEach((item, i) => {
      const owner = seen.get(item.id);
      if (owner !== undefined) addIssue(ctx, [key, i, 'id'], `Duplicate id "${item.id}" (already used by ${owner})`);
      else seen.set(item.id, `${key}[${i}]`);
    });
  }

  (p.manualMarkers ?? []).forEach((item, i, markers) => {
    if (item.t > p.duration + EPS) {
      addIssue(ctx, ['manualMarkers', i, 't'], 'Marker must not exceed the project duration');
    }
    if (i > 0 && item.t < markers[i - 1]!.t) {
      addIssue(ctx, ['manualMarkers', i, 't'], 'Markers must be sorted by source time');
    }
    const owner = seen.get(item.id);
    if (owner !== undefined) addIssue(ctx, ['manualMarkers', i, 'id'], 'Duplicate id "' + item.id + '" (already used by ' + owner + ')');
    else seen.set(item.id, 'manualMarkers[' + i + ']');
  });

  checkSortedNonOverlapping(p.zoomSegments, 'zoomSegments', ctx);
  checkNonOverlapping(p.speedRanges, 'speedRanges', ctx);
  checkNonOverlapping(p.layoutSegments, 'layoutSegments', ctx);
}

function checkSortedNonOverlapping(items: readonly TimedItem[], key: string, ctx: IssueSink): void {
  items.forEach((item, i) => {
    const previous = i > 0 ? items[i - 1] : undefined;
    if (previous === undefined) return;
    if (item.start < previous.start - EPS) {
      addIssue(ctx, [key, i, 'start'], `Must be sorted by start time (starts before ${key}[${i - 1}])`);
    } else if (item.start < previous.end - EPS) {
      addIssue(ctx, [key, i, 'start'], `Overlaps ${key}[${i - 1}]`);
    }
  });
}

function checkNonOverlapping(items: readonly TimedItem[], key: string, ctx: IssueSink): void {
  const byStart = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.start - b.item.start || a.index - b.index);
  // The already-visited item that reaches furthest; any later start before its end overlaps it.
  let reach: { end: number; index: number } | undefined;
  for (const { item, index } of byStart) {
    if (reach !== undefined && item.start < reach.end - EPS) {
      addIssue(ctx, [key, index, 'start'], `Overlaps ${key}[${reach.index}]`);
    }
    if (reach === undefined || item.end > reach.end) reach = { end: item.end, index };
  }
}

/** Full project schema, including cross-item invariants. Prefer `parseProject` over using it directly. */
export const ProjectSchema = ProjectObjectSchema.superRefine((p, ctx) => checkProjectInvariants(p, ctx));

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

export type Color = z.infer<typeof ColorSchema>;
export type NormPoint = z.infer<typeof NormPointSchema>;
export type NormRect = z.infer<typeof NormRectSchema>;
export type TimeRange = z.infer<typeof TimeRangeSchema>;
export type Easing = z.infer<typeof EasingSchema>;
export type ZoomSegment = z.infer<typeof ZoomSegmentSchema>;
export type FocusMode = ZoomSegment['focusMode'];
export type ZoomOrigin = ZoomSegment['origin'];
export type CutRange = z.infer<typeof CutRangeSchema>;
export type SpeedRange = z.infer<typeof SpeedRangeSchema>;
export type WebcamLayout = z.infer<typeof WebcamLayoutSchema>;
export type LayoutSegment = z.infer<typeof LayoutSegmentSchema>;
export type TextAnnotation = z.infer<typeof TextAnnotationSchema>;
export type ArrowAnnotation = z.infer<typeof ArrowAnnotationSchema>;
export type RectAnnotation = z.infer<typeof RectAnnotationSchema>;
export type RedactAnnotation = z.infer<typeof RedactAnnotationSchema>;
export type Annotation = z.infer<typeof AnnotationSchema>;
export type AspectRatio = z.infer<typeof AspectRatioSchema>;
export type GradientStop = z.infer<typeof GradientStopSchema>;
export type Background = z.infer<typeof BackgroundSchema>;
export type ShadowStyle = z.infer<typeof ShadowStyleSchema>;
export type FrameStyle = z.infer<typeof FrameStyleSchema>;
export type CursorStyle = z.infer<typeof CursorStyleSchema>;
export type ClickEffectStyle = z.infer<typeof ClickEffectStyleSchema>;
export type SpotlightStyle = z.infer<typeof SpotlightStyleSchema>;
export type SpringParams = z.infer<typeof SpringParamsSchema>;
export type CameraFollow = z.infer<typeof CameraFollowSchema>;
export type FollowSpeed = CameraFollow['speed'];
export type AutoZoomParams = z.infer<typeof AutoZoomParamsSchema>;
export type MotionBlurStyle = z.infer<typeof MotionBlurStyleSchema>;
export type WebcamStyle = z.infer<typeof WebcamStyleSchema>;
export type KeystrokeStyle = z.infer<typeof KeystrokeStyleSchema>;
export type Style = z.infer<typeof StyleSchema>;
export type ProjectMedia = z.infer<typeof ProjectMediaSchema>;
export type SourceFrameSize = z.infer<typeof SourceFrameSizeSchema>;
export type Crop = z.infer<typeof CropSchema>;
export type AudioMix = z.infer<typeof AudioMixSchema>;
export type ManualMarker = z.infer<typeof ManualMarkerSchema>;
export type ProjectModel = z.infer<typeof ProjectSchema>;
