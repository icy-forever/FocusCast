/**
 * Pure FFmpeg argument builders for screen recording (task 3.4; Requirements 1.4, 1.6, 1.8, 27.3).
 *
 * Every function returns an argv array for `spawn`/`execFile` without a shell, so paths and
 * filter strings need no shell quoting.
 *
 * Pipeline of one capture run:
 *
 *   source (d3d11 frames, no cursor)
 *     ├─ trim=end_frame=N, showinfo, nullsink      timestamps of the first N frames on stderr,
 *     │                                             used to align media time with the clock
 *     └─ hwdownload, format=bgra, fps=<fps>, crop to even size,
 *        scale (BT.709, limited range), format=nv12 → H.264 → fragmented-MP4 segments of 5 s
 *
 * Sources:
 * - monitor: `gfxcapture=hmonitor=…:capture_cursor=0:max_framerate=…` (optionally with crop_* for
 *   a region on a monitor ddagrab cannot reach).
 * - window: `gfxcapture=hwnd=…:capture_cursor=0:capture_border=0:resize_mode=scale`. WGC follows
 *   the window when it moves (Requirement 1.4); `resize_mode=scale` keeps the frame size fixed and
 *   scales the client area into it, so normalized cursor coordinates stay aligned after a resize.
 * - region: `ddagrab=output_idx=…:draw_mouse=0:framerate=…:offset_x=…:offset_y=…:video_size=WxH`
 *   with offsets relative to that output's desktop origin.
 *
 * Why the CPU path: gfxcapture delivers BGRA d3d11 textures. Converting them on the GPU
 * (`scale_d3d11=format=nv12`) failed on the development machine with "Could not create the
 * texture (80070057)", so frames are downloaded and converted by swscale. That costs CPU but works
 * with every encoder. The explicit `out_color_matrix=bt709` matters: swscale's default for
 * RGB→YUV is BT.601, which would shift colours against the BT.709 tags.
 *
 * The `fps` filter turns WGC's variable frame delivery (frames arrive only when the screen
 * changes) into a constant frame rate by duplicating the last frame.
 */
import { join } from 'node:path';
import type { Rect } from '../../domain/coords';

export type CaptureFps = 30 | 60;

/** H.264 encoders the recorder can use, in preference order. */
export type VideoEncoder = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'libx264';
export const VIDEO_ENCODER_PREFERENCE: readonly VideoEncoder[] = Object.freeze([
  'h264_nvenc',
  'h264_qsv',
  'h264_amf',
  'libx264',
]);

/** Number of leading frames whose timestamps are logged for clock alignment. */
export const DEFAULT_MARK_FRAMES = 30;
/** Segment length in seconds (Requirement 27.3: a crash loses at most 5 s). */
export const SEGMENT_SECONDS = 5;
export const SEGMENT_PREFIX = 'screen_';
export const SEGMENT_DIGITS = 5;

export interface Crop {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A fully resolved capture source: everything needed to build the ffmpeg source filter. */
export type CaptureTarget =
  | {
      readonly backend: 'gfxcapture';
      readonly mode: 'monitor';
      readonly hmonitor: string;
      /** Optional crop, used to record a region with gfxcapture. Physical px. */
      readonly crop?: Crop;
    }
  | { readonly backend: 'gfxcapture'; readonly mode: 'window'; readonly hwnd: string }
  | {
      readonly backend: 'ddagrab';
      readonly outputIdx: number;
      /** Relative to the output's desktop origin, physical px. */
      readonly offsetX: number;
      readonly offsetY: number;
      /** Even. */
      readonly width: number;
      readonly height: number;
    };

export interface SegmentOutput {
  /** Directory that receives the segment files (the project's `media/`). */
  readonly dir: string;
  /** Number of the first segment file of this run (`-segment_start_number`). */
  readonly startNumber: number;
  /** CSV segment list of this run. */
  readonly listPath: string;
}

export interface ScreenCaptureArgsSpec {
  readonly target: CaptureTarget;
  readonly fps: CaptureFps;
  readonly encoder: VideoEncoder;
  readonly output: SegmentOutput;
  /** Frames logged by showinfo for alignment; 0 disables the marker branch. */
  readonly markFrames?: number;
  /** Interval of `-progress` reports in seconds. */
  readonly statsPeriod?: number;
}

// ---------------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------------

/** Decimal handle string accepted by gfxcapture's uint64 options. */
function assertHandle(name: string, value: string): string {
  if (!/^[1-9]\d{0,19}$/.test(value)) throw new RangeError(`${name} must be a positive decimal handle, got "${value}"`);
  return value;
}

function assertInt(name: string, value: number, min: number): number {
  if (!Number.isInteger(value) || value < min) throw new RangeError(`${name} must be an integer >= ${min}, got ${value}`);
  return value;
}

/** Largest even integer <= value (minimum 2). H.264 with 4:2:0 chroma needs even sizes. */
export function floorEven(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------

/** The source filter for a target (no trailing processing). */
export function buildSourceFilter(target: CaptureTarget, fps: CaptureFps): string {
  switch (target.backend) {
    case 'gfxcapture': {
      const opts =
        target.mode === 'monitor'
          ? [`hmonitor=${assertHandle('hmonitor', target.hmonitor)}`]
          : [`hwnd=${assertHandle('hwnd', target.hwnd)}`];
      opts.push('capture_cursor=0', `max_framerate=${fps}`);
      if (target.mode === 'window') opts.push('capture_border=0', 'resize_mode=scale');
      if (target.mode === 'monitor' && target.crop) {
        const c = target.crop;
        opts.push(
          `crop_left=${assertInt('crop.left', c.left, 0)}`,
          `crop_top=${assertInt('crop.top', c.top, 0)}`,
          `crop_right=${assertInt('crop.right', c.right, 0)}`,
          `crop_bottom=${assertInt('crop.bottom', c.bottom, 0)}`,
        );
      }
      return `gfxcapture=${opts.join(':')}`;
    }
    case 'ddagrab': {
      const w = assertInt('width', target.width, 2);
      const h = assertInt('height', target.height, 2);
      if (w % 2 !== 0 || h % 2 !== 0) throw new RangeError(`ddagrab size must be even, got ${w}x${h}`);
      return [
        `ddagrab=output_idx=${assertInt('outputIdx', target.outputIdx, 0)}`,
        'draw_mouse=0',
        `framerate=${fps}`,
        `offset_x=${assertInt('offsetX', target.offsetX, 0)}`,
        `offset_y=${assertInt('offsetY', target.offsetY, 0)}`,
        `video_size=${w}x${h}`,
      ].join(':');
    }
  }
}

/** Full `-filter_complex` graph; the encoded stream is labelled `[v]`. */
export function buildFilterGraph(target: CaptureTarget, fps: CaptureFps, markFrames = DEFAULT_MARK_FRAMES): string {
  const source = buildSourceFilter(target, fps);
  const processing = [
    'hwdownload',
    'format=bgra',
    `fps=${fps}`,
    // Drop a trailing odd column/row (window client areas can be odd-sized).
    'crop=w=trunc(iw/2)*2:h=trunc(ih/2)*2:x=0:y=0',
    'scale=out_color_matrix=bt709:out_range=tv',
    'format=nv12',
  ].join(',');
  if (markFrames <= 0) return `${source},${processing}[v]`;
  // `trim` (not `select`) so the marker branch reaches EOF; an endless select+nullsink branch
  // stalled the whole graph in testing.
  const marks = assertInt('markFrames', markFrames, 1);
  return `${source},split=2[cap][mark];[mark]trim=end_frame=${marks},showinfo,nullsink;[cap]${processing}[v]`;
}

// ---------------------------------------------------------------------------------------------
// Encoders
// ---------------------------------------------------------------------------------------------

const COLOR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];

/**
 * Encoder options for the intermediate recording: high quality, a keyframe every second for fast
 * seeking in the editor and segment cuts, and no B-frames so packet order equals display order.
 */
export function buildEncoderArgs(encoder: VideoEncoder, fps: CaptureFps): string[] {
  const gop = String(fps);
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-g', gop, '-bf', '0', '-forced-idr', '1'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '20', '-g', gop, '-bf', '0', '-idr_interval', '0'];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', '-g', gop, '-bf', '0'];
    case 'libx264':
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-g', gop, '-keyint_min', gop, '-sc_threshold', '0', '-bf', '0'];
  }
}

/** A one-frame test encode that fails when the encoder's hardware/driver is missing. */
export function buildEncoderProbeArgs(encoder: VideoEncoder): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=black:s=256x256:r=30',
    '-frames:v', '1', '-vf', 'format=nv12',
    ...buildEncoderArgs(encoder, 30),
    '-f', 'null', '-',
  ];
}

// ---------------------------------------------------------------------------------------------
// Segments and the full command
// ---------------------------------------------------------------------------------------------

/** File name of segment `n`, e.g. `screen_00003.mp4`. */
export function segmentFileName(n: number): string {
  return `${SEGMENT_PREFIX}${String(assertInt('segment', n, 0)).padStart(SEGMENT_DIGITS, '0')}.mp4`;
}

/** The `-f segment` muxer pattern for a directory. */
export function segmentPattern(dir: string): string {
  return join(dir, `${SEGMENT_PREFIX}%0${SEGMENT_DIGITS}d.mp4`);
}

export function buildSegmentArgs(output: SegmentOutput): string[] {
  return [
    '-f', 'segment',
    '-segment_time', String(SEGMENT_SECONDS),
    '-segment_start_number', String(assertInt('startNumber', output.startNumber, 0)),
    '-reset_timestamps', '0',
    '-segment_format', 'mp4',
    // Fragmented MP4: the segment being written is playable up to the last fragment after a crash.
    '-segment_format_options', 'movflags=+frag_keyframe+empty_moov+default_base_moof',
    '-segment_list', output.listPath,
    '-segment_list_type', 'csv',
    segmentPattern(output.dir),
  ];
}

/** Complete argv (without the executable) for one capture run. */
export function buildScreenCaptureArgs(spec: ScreenCaptureArgsSpec): string[] {
  const markFrames = spec.markFrames ?? DEFAULT_MARK_FRAMES;
  return [
    '-hide_banner',
    '-nostats',
    // showinfo logs at info level; everything else ffmpeg prints at info is a few header lines.
    '-loglevel', markFrames > 0 ? 'info' : 'warning',
    '-progress', 'pipe:1',
    '-stats_period', String(spec.statsPeriod ?? 0.1),
    '-y',
    '-filter_complex', buildFilterGraph(spec.target, spec.fps, markFrames),
    '-map', '[v]',
    ...buildEncoderArgs(spec.encoder, spec.fps),
    ...COLOR_TAGS,
    ...buildSegmentArgs(spec.output),
  ];
}

/** `ffconcat` list for the concat demuxer; names are relative to the list file's directory. */
export function buildConcatList(fileNames: readonly string[]): string {
  const lines = ['ffconcat version 1.0'];
  for (const name of fileNames) {
    if (/[\r\n]/.test(name)) throw new RangeError(`invalid segment name ${JSON.stringify(name)}`);
    lines.push(`file '${name.replace(/'/g, "'\\''")}'`);
  }
  return `${lines.join('\n')}\n`;
}

/** Lossless concatenation of the segment list into one MP4 (moov at the front for fast open). */
export function buildConcatArgs(listPath: string, outPath: string): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-map', '0:v', '-c', 'copy', '-movflags', '+faststart',
    outPath,
  ];
}

// ---------------------------------------------------------------------------------------------
// Region → capture target
// ---------------------------------------------------------------------------------------------

/** A monitor as needed for region resolution (DXGI output order; see displayAffinity.ts). */
export interface OutputInfo {
  readonly adapterIndex: number;
  readonly outputIndex: number;
  /** Physical virtual-desktop px. */
  readonly rect: Rect;
  readonly hmonitor: string;
}

export interface ResolvedRegion {
  readonly target: CaptureTarget;
  /** The recorded area after rounding to even size, physical virtual-desktop px. */
  readonly captureRect: Rect;
}

export type RegionResolution =
  | ({ readonly ok: true } & ResolvedRegion)
  | { readonly ok: false; readonly reason: 'empty' | 'outside' | 'spans_monitors' | 'unsupported' };

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Maps a region in physical virtual-desktop px to a capture target. The region is rounded to
 * whole pixels and its size down to even numbers. It must lie inside one monitor.
 *
 * ddagrab only sees the outputs of DXGI adapter 0 (the device FFmpeg creates by default). A region
 * on a monitor of another adapter (e.g. the dGPU outputs of a hybrid laptop), or when ddagrab is
 * missing, is recorded with gfxcapture on that monitor plus crop_* instead.
 */
export function resolveRegionTarget(
  region: Rect,
  outputs: readonly OutputInfo[],
  available: { readonly ddagrab: boolean; readonly gfxcapture: boolean },
): RegionResolution {
  const x = Math.round(region.x);
  const y = Math.round(region.y);
  const width = Math.floor(Math.round(region.width) / 2) * 2;
  const height = Math.floor(Math.round(region.height) / 2) * 2;
  if (width < 2 || height < 2) return { ok: false, reason: 'empty' };
  const rect: Rect = { x, y, width, height };
  const output = outputs.find((o) => contains(o.rect, rect));
  if (!output) {
    const touched = outputs.filter((o) => intersects(o.rect, rect)).length;
    return { ok: false, reason: touched >= 2 ? 'spans_monitors' : 'outside' };
  }
  const offsetX = x - output.rect.x;
  const offsetY = y - output.rect.y;
  if (available.ddagrab && output.adapterIndex === 0) {
    return {
      ok: true,
      target: { backend: 'ddagrab', outputIdx: output.outputIndex, offsetX, offsetY, width, height },
      captureRect: rect,
    };
  }
  if (available.gfxcapture) {
    return {
      ok: true,
      target: {
        backend: 'gfxcapture',
        mode: 'monitor',
        hmonitor: output.hmonitor,
        crop: {
          left: offsetX,
          top: offsetY,
          right: output.rect.width - offsetX - width,
          bottom: output.rect.height - offsetY - height,
        },
      },
      captureRect: rect,
    };
  }
  return { ok: false, reason: 'unsupported' };
}

/** The output whose bounds equal (±1 px, Electron rounding) the given monitor bounds. */
export function findOutputByBounds(bounds: Rect, outputs: readonly OutputInfo[]): OutputInfo | null {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  return (
    outputs.find(
      (o) => near(o.rect.x, bounds.x) && near(o.rect.y, bounds.y) && near(o.rect.width, bounds.width) && near(o.rect.height, bounds.height),
    ) ?? null
  );
}
