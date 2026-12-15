/**
 * Parsers for the output of a running ffmpeg capture (task 3.4). Pure; unit-tested.
 *
 * - stdout carries `-progress pipe:1` key=value blocks ending with `progress=continue|end`.
 * - stderr carries the showinfo lines of the marker branch and any warnings/errors.
 */

/** Splits a byte stream into lines; keeps the incomplete tail for the next chunk. */
export function createLineSplitter(onLine: (line: string) => void): (chunk: string) => void {
  let tail = '';
  return (chunk) => {
    const parts = (tail + chunk).split(/\r?\n|\r/);
    tail = parts.pop() ?? '';
    for (const line of parts) if (line !== '') onLine(line);
  };
}

export interface ProgressReport {
  /** Frames written so far. */
  readonly frame: number;
  readonly fps: number;
  /** Output time of the last written frame in microseconds. */
  readonly outTimeUs: number;
  readonly dupFrames: number;
  readonly dropFrames: number;
  readonly speed: string;
  /** True for the final block (`progress=end`). */
  readonly end: boolean;
}

/** Accumulates `-progress` key=value lines and emits one report per block. */
export function createProgressParser(onReport: (report: ProgressReport) => void): (line: string) => void {
  let block: Record<string, string> = {};
  return (line) => {
    const eq = line.indexOf('=');
    if (eq <= 0) return;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key !== 'progress') {
      block[key] = value;
      return;
    }
    const num = (k: string) => {
      const n = Number(block[k]);
      return Number.isFinite(n) ? n : 0;
    };
    onReport({
      frame: num('frame'),
      fps: num('fps'),
      outTimeUs: num('out_time_us') || num('out_time_ms'),
      dupFrames: num('dup_frames'),
      dropFrames: num('drop_frames'),
      speed: block['speed'] ?? '',
      end: value === 'end',
    });
    block = {};
  };
}

export interface ShowinfoFrame {
  readonly n: number;
  readonly ptsTime: number;
}

const SHOWINFO = /\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:\s*(-?[\d.]+(?:e[-+]?\d+)?)/;

/** A showinfo frame line (`n:   3 pts: 374973 pts_time:0.0374973 …`), or null. */
export function parseShowinfoLine(line: string): ShowinfoFrame | null {
  if (!line.includes('showinfo')) return null;
  const m = SHOWINFO.exec(line);
  if (!m) return null;
  const ptsTime = Number(m[3]);
  return Number.isFinite(ptsTime) ? { n: Number(m[1]), ptsTime } : null;
}

export interface AlignmentSample {
  readonly ptsTime: number;
  /** hr timestamp (ns) at which the line was received. */
  readonly arrivalHr: bigint;
}

export interface Alignment {
  /** Estimated hr timestamp (ns) of the frame with media time 0. */
  readonly firstFrameHr: bigint;
  /** Samples used. */
  readonly samples: number;
  /** Spread (max - min) of the per-sample estimates in ms: a measure of the log latency jitter. */
  readonly jitterMs: number;
}

/**
 * Estimates when the first frame was captured, in hr ns. Each sample gives an upper bound
 * `arrival - (pts - pts0)` (the line arrives after the frame was captured); the minimum is the
 * tightest. The remaining error is the smallest capture→stderr→Node latency, a few ms.
 */
export function estimateFirstFrameHr(samples: readonly AlignmentSample[]): Alignment | null {
  if (samples.length === 0) return null;
  const pts0 = Math.min(...samples.map((s) => s.ptsTime));
  let best: bigint | null = null;
  let worst: bigint | null = null;
  for (const s of samples) {
    const estimate = s.arrivalHr - BigInt(Math.round((s.ptsTime - pts0) * 1e9));
    if (best === null || estimate < best) best = estimate;
    if (worst === null || estimate > worst) worst = estimate;
  }
  return {
    firstFrameHr: best as bigint,
    samples: samples.length,
    jitterMs: Number((worst as bigint) - (best as bigint)) / 1e6,
  };
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type CaptureErrorCode =
  | 'ffmpeg_missing'
  | 'encoder_failed'
  | 'filter_missing'
  | 'access_denied'
  | 'source_unavailable'
  | 'window_minimized'
  | 'region_invalid'
  | 'disk_full'
  | 'start_timeout'
  | 'busy'
  | 'unknown';

const USER_MESSAGES: Record<CaptureErrorCode, string> = {
  ffmpeg_missing: '找不到录制组件 FFmpeg',
  encoder_failed: '视频编码器无法启动',
  filter_missing: '当前 FFmpeg 不支持所需的屏幕采集方式',
  access_denied: '系统拒绝了屏幕采集（权限不足或受保护的内容）',
  source_unavailable: '录制来源不可用（窗口已关闭或显示器已断开）',
  window_minimized: '要录制的窗口已最小化，请先还原窗口',
  region_invalid: '录制区域无效',
  disk_full: '磁盘空间不足',
  start_timeout: '屏幕采集启动超时，没有收到画面',
  busy: '已有录制正在进行',
  unknown: '屏幕采集无法启动',
};

export function captureErrorMessage(code: CaptureErrorCode, detail?: string): string {
  const base = USER_MESSAGES[code];
  return detail ? `${base}：${detail}` : base;
}

/** Classifies ffmpeg stderr from a failed run. */
export function classifyFfmpegError(stderrLines: readonly string[]): { code: CaptureErrorCode; detail: string } {
  const text = stderrLines.join('\n');
  const detail = pickErrorLine(stderrLines);
  if (/No such filter|Filter not found/i.test(text)) return { code: 'filter_missing', detail };
  if (/No space left|ENOSPC|disk full/i.test(text)) return { code: 'disk_full', detail };
  if (/E_ACCESSDENIED|Access is denied|0x80070005|Permission denied/i.test(text)) return { code: 'access_denied', detail };
  // Source errors first: a failed source also makes ffmpeg report "Could not open encoder before EOF".
  if (/Failed to setup graphics capture|Failed to enumerate DXGI output|DXGI_ERROR|DuplicateOutput|Failed to start WGC/i.test(text)) {
    return { code: 'source_unavailable', detail };
  }
  if (
    /Could not open encoder|Error while opening encoder|InitializeEncoder failed|No capable devices found|No NVENC capable devices|OpenEncodeSession|Failed to create.*hardware device|amfrt64\.dll|MFX session|Error initializing the encoder/i.test(
      text,
    )
  ) {
    return { code: 'encoder_failed', detail };
  }
  return { code: 'unknown', detail };
}

function pickErrorLine(lines: readonly string[]): string {
  const interesting = lines.filter((l) => /error|fail|invalid|could not|cannot|denied/i.test(l) && !l.includes('showinfo'));
  const line = interesting[0] ?? lines.filter((l) => !l.includes('showinfo')).at(-1) ?? '';
  return line.replace(/^\[[^\]]*@\s*[0-9a-fx]+\]\s*/i, '').trim().slice(0, 300);
}

/** True when stderr shows the encoder failed to initialise (worth one retry with libx264). */
export function isEncoderFailure(stderrLines: readonly string[]): boolean {
  return classifyFfmpegError(stderrLines).code === 'encoder_failed';
}
