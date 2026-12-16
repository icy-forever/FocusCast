/**
 * CaptureService screen recording (task 3.4; Requirements 1.4, 1.6, 1.7, 1.8, 27.3, 27.6).
 *
 * Records the screen without the system cursor with the bundled ffmpeg (see ffmpegArgs.ts for the
 * pipeline) into 5 s fragmented-MP4 segments under the project's `media/` directory, and on stop
 * concatenates them into `media/screen.mp4` and writes `media/screen_capture.json`
 * (segments.ts). Audio and webcam are recorded separately (task 3.5).
 *
 * Lifecycle: `start()` resolves once ffmpeg reports the first written frame (or rejects with a
 * ScreenCaptureError after `startTimeoutMs`, default 8 s). ffmpeg cannot pause, so `pause()` ends
 * the current ffmpeg process cleanly and `resume()` starts a new one that continues the segment
 * numbering; each process is a "run" with its own clock alignment. `stop()` sends `q` and kills
 * ffmpeg if it has not exited after `stopTimeoutMs` (5 s, the stop budget of Requirement 3.7);
 * concatenation runs after that and can be skipped with `{ concat: false }`.
 *
 * Clock alignment (Requirement 4.9): the marker branch of the filter graph logs the timestamps of
 * the first 30 captured frames with showinfo. gfxcapture's pts are QPC-based but start at 0 for
 * the first frame (verified: the absolute QPC value is not exposed), so the hr time of media time
 * 0 is estimated as min(arrival_hr - pts) over those lines; the error is the minimum
 * capture→stderr→Node latency (measured by the probe, see screenCapture.probe.test.ts).
 *
 * Static desktops: WGC only delivers a frame when the screen changes, but it always delivers an
 * initial frame right after the session starts, and the `fps` filter repeats the last frame, so
 * the stream does not stall on a still screen. If no frame arrives within the start timeout the
 * start fails with `start_timeout` instead of waiting forever.
 *
 * Failures never create anything beyond the files ffmpeg wrote into `media/`; deciding whether a
 * project is created is the RecordingController's job (task 3.7, Requirement 27.6).
 */
import { spawn as nodeSpawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { open, readdir, rm, stat, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Rect } from '../../domain/coords';
import type { CaptureCapabilities } from '../../shared/capture';
import {
  buildConcatArgs,
  buildConcatList,
  buildEncoderProbeArgs,
  buildScreenCaptureArgs,
  findOutputByBounds,
  floorEven,
  resolveRegionTarget,
  segmentFileName,
  VIDEO_ENCODER_PREFERENCE,
  type CaptureFps,
  type CaptureTarget,
  type OutputInfo,
  type VideoEncoder,
} from './ffmpegArgs';
import {
  captureErrorMessage,
  classifyFfmpegError,
  createLineSplitter,
  createProgressParser,
  estimateFirstFrameHr,
  parseShowinfoLine,
  type AlignmentSample,
  type CaptureErrorCode,
  type ProgressReport,
} from './screenCaptureParse';
import {
  listSegmentFiles,
  SCREEN_CAPTURE_MANIFEST,
  SCREEN_MANIFEST_VERSION,
  segmentNumber,
  type CaptureRun,
  type RunEndReason,
  type ScreenCaptureManifest,
} from './segments';

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** What to record. Monitors come from SourceInfo.boundsPhysical, windows from SourceInfo.hwnd. */
export type ScreenSource =
  | { readonly kind: 'monitor'; readonly boundsPhysical: Rect; readonly hmonitor?: string }
  | { readonly kind: 'window'; readonly hwnd: string }
  | { readonly kind: 'region'; readonly rect: Rect };

export interface ScreenCaptureStartOptions {
  readonly source: ScreenSource;
  /** Requirement 1.6; default 60. */
  readonly fps?: CaptureFps;
  /** The project's media directory (ProjectStore paths). Must exist. */
  readonly mediaDir: string;
}

export interface StartResult {
  readonly backend: CaptureTarget['backend'];
  readonly encoder: VideoEncoder;
  /** Encoder that failed to open and was replaced by libx264, if any. */
  readonly encoderFallbackFrom?: VideoEncoder;
  readonly width: number;
  readonly height: number;
  readonly captureRect: Rect | null;
  /** Estimated raw clock timestamp of the first frame (ns), null if no alignment line arrived. */
  readonly firstFrameHrNs: bigint | null;
  /** Spawn → first frame written, ms. */
  readonly startupMs: number;
}

export interface ScreenCaptureResult {
  readonly manifest: ScreenCaptureManifest;
  readonly manifestPath: string;
  /** Absolute path of media/screen.mp4, or null when concatenation was skipped or failed. */
  readonly screenPath: string | null;
  /** Absolute segment paths still on disk (all of them when concat was skipped or failed). */
  readonly segmentPaths: readonly string[];
}

export type ScreenCaptureState = 'idle' | 'starting' | 'recording' | 'pausing' | 'paused' | 'stopping' | 'ended' | 'stopped';

export class ScreenCaptureError extends Error {
  constructor(
    readonly code: CaptureErrorCode,
    readonly detail = '',
  ) {
    super(captureErrorMessage(code, detail || undefined));
    this.name = 'ScreenCaptureError';
  }
}

export interface ScreenCaptureDeps {
  readonly ffmpegPath: string;
  /** The run boundary lets playback skip frames buffered before A/V capture begins. */
  readonly clock: { hrNow(): bigint; toSourceTime(hrNs: bigint): number | null; now?(): number; runStartHr?(index: number): bigint | null };
  /** Startup self-check result (which source filters exist). */
  readonly capabilities: Pick<CaptureCapabilities, 'gfxcapture' | 'ddagrab'>;
  /** Encoder to use; typically `createEncoderSelector(ffmpegPath)()`. */
  readonly encoder: VideoEncoder;
  /** Native helpers, injectable for tests. */
  readonly native: CaptureNative;
  /** Called when the source ends by itself (window closed, monitor gone, ffmpeg crashed). */
  readonly onSourceEnded?: (reason: 'source_closed' | 'error', message: string) => void;
  readonly startTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  readonly spawn?: SpawnLike;
}

export interface CaptureNative {
  enumerateOutputs(): readonly OutputInfo[] | null;
  getWindowCaptureRect(hwnd: string): Rect | null;
  isWindow(hwnd: string): boolean | null;
  isIconic(hwnd: string): boolean | null;
}

export type SpawnLike = (command: string, args: readonly string[]) => ChildProcessWithoutNullStreams;

export interface ScreenCapture {
  start(options: ScreenCaptureStartOptions): Promise<StartResult>;
  pause(): Promise<void>;
  resume(): Promise<bigint | null>;
  stop(options?: { readonly concat?: boolean; readonly keepSegments?: boolean }): Promise<ScreenCaptureResult>;
  state(): ScreenCaptureState;
}

// ---------------------------------------------------------------------------------------------
// Source resolution
// ---------------------------------------------------------------------------------------------

export interface ResolvedSource {
  readonly target: CaptureTarget;
  readonly width: number;
  readonly height: number;
  readonly captureRect: Rect | null;
}

/** Turns a user-facing source into a capture target, or throws a ScreenCaptureError. */
export function resolveScreenSource(
  source: ScreenSource,
  capabilities: Pick<CaptureCapabilities, 'gfxcapture' | 'ddagrab'>,
  native: CaptureNative,
): ResolvedSource {
  switch (source.kind) {
    case 'monitor': {
      const r = source.boundsPhysical;
      const size = { width: floorEven(r.width), height: floorEven(r.height) };
      const outputs = native.enumerateOutputs() ?? [];
      const output = findOutputByBounds(r, outputs);
      const hmonitor = source.hmonitor ?? output?.hmonitor;
      if (capabilities.gfxcapture && hmonitor) {
        return { target: { backend: 'gfxcapture', mode: 'monitor', hmonitor }, ...size, captureRect: r };
      }
      if (capabilities.ddagrab && output && output.adapterIndex === 0) {
        return {
          target: { backend: 'ddagrab', outputIdx: output.outputIndex, offsetX: 0, offsetY: 0, ...size },
          ...size,
          captureRect: r,
        };
      }
      if (!capabilities.gfxcapture && !capabilities.ddagrab) throw new ScreenCaptureError('filter_missing');
      throw new ScreenCaptureError('source_unavailable', '找不到该显示器');
    }
    case 'window': {
      if (!capabilities.gfxcapture) throw new ScreenCaptureError('filter_missing', '窗口录制需要 gfxcapture');
      if (native.isWindow(source.hwnd) === false) throw new ScreenCaptureError('source_unavailable', '窗口已关闭');
      if (native.isIconic(source.hwnd) === true) throw new ScreenCaptureError('window_minimized');
      const rect = native.getWindowCaptureRect(source.hwnd);
      if (!rect) throw new ScreenCaptureError('source_unavailable', '无法获取窗口大小');
      return {
        target: { backend: 'gfxcapture', mode: 'window', hwnd: source.hwnd },
        width: floorEven(rect.width),
        height: floorEven(rect.height),
        captureRect: rect,
      };
    }
    case 'region': {
      const outputs = native.enumerateOutputs();
      if (!outputs || outputs.length === 0) throw new ScreenCaptureError('source_unavailable', '无法枚举显示器');
      const resolved = resolveRegionTarget(source.rect, outputs, capabilities);
      if (!resolved.ok) {
        const detail = {
          empty: '区域太小',
          outside: '区域不在任何显示器内',
          spans_monitors: '区域跨越了多个显示器，请把区域放在同一个显示器内',
          unsupported: '当前 FFmpeg 不支持区域录制',
        }[resolved.reason];
        throw new ScreenCaptureError('region_invalid', detail);
      }
      return { target: resolved.target, width: resolved.captureRect.width, height: resolved.captureRect.height, captureRect: resolved.captureRect };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Encoder selection
// ---------------------------------------------------------------------------------------------

/**
 * Picks the first encoder in `preference` that can actually encode one frame on this machine
 * (the filter list says nothing about the GPU or driver). libx264 is the last resort and is
 * returned without a test. Memoized: the probe runs once per selector.
 */
export function createEncoderSelector(
  ffmpegPath: string,
  preference: readonly VideoEncoder[] = VIDEO_ENCODER_PREFERENCE,
  timeoutMs = 10_000,
): () => Promise<VideoEncoder> {
  let pending: Promise<VideoEncoder> | undefined;
  const test = (encoder: VideoEncoder) =>
    new Promise<boolean>((resolve) => {
      execFile(ffmpegPath, buildEncoderProbeArgs(encoder), { timeout: timeoutMs, windowsHide: true }, (error) => resolve(!error));
    });
  return () =>
    (pending ??= (async () => {
      for (const encoder of preference) {
        if (encoder === 'libx264') return encoder;
        if (await test(encoder)) return encoder;
      }
      return 'libx264';
    })());
}

// ---------------------------------------------------------------------------------------------
// One ffmpeg run
// ---------------------------------------------------------------------------------------------

interface RunExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly spawnError?: Error;
}

interface Run {
  readonly index: number;
  readonly startNumber: number;
  readonly child: ChildProcessWithoutNullStreams;
  readonly spawnHr: bigint;
  readonly sourceTimeFloor: number | null;
  readonly samples: AlignmentSample[];
  readonly stderrTail: string[];
  lastProgress: ProgressReport | null;
  firstFrameAtHr: bigint | null;
  stopping: boolean;
  readonly exited: Promise<RunExit>;
}

const STDERR_TAIL_LINES = 60;
const MARK_FRAMES = 30;

const defaultSpawn: SpawnLike = (command, args) =>
  nodeSpawn(command, [...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

// ---------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------

export function createScreenCapture(deps: ScreenCaptureDeps): ScreenCapture {
  const spawn = deps.spawn ?? defaultSpawn;
  const startTimeoutMs = deps.startTimeoutMs ?? 8000;
  const stopTimeoutMs = deps.stopTimeoutMs ?? 5000;

  let state: ScreenCaptureState = 'idle';
  let fps: CaptureFps = 60;
  let mediaDir = '';
  let resolved: ResolvedSource | null = null;
  let sourceKind: ScreenSource['kind'] = 'monitor';
  let encoder: VideoEncoder = deps.encoder;
  let current: Run | null = null;
  let nextSegment = 0;
  let endedReason: ScreenCaptureManifest['endedReason'] = 'recording';
  const runs: CaptureRun[] = [];
  /** Serializes pause/resume/stop. */
  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };

  function spawnRun(index: number, startNumber: number, useEncoder: VideoEncoder): Run {
    if (!resolved) throw new Error('no source');
    const args = buildScreenCaptureArgs({
      target: resolved.target,
      fps,
      encoder: useEncoder,
      markFrames: MARK_FRAMES,
      output: { dir: mediaDir, startNumber, listPath: join(mediaDir, `screen_segments_${index}.csv`) },
    });
    const spawnHr = deps.clock.hrNow();
    const child = spawn(deps.ffmpegPath, args);
    const samples: AlignmentSample[] = [];
    const stderrTail: string[] = [];
    let resolveExit!: (exit: RunExit) => void;
    const exited = new Promise<RunExit>((resolve) => (resolveExit = resolve));
    const run: Run = { index, startNumber, child, spawnHr, sourceTimeFloor: deps.clock.now?.() ?? null,
      samples, stderrTail, lastProgress: null, firstFrameAtHr: null, stopping: false, exited };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const progress = createProgressParser((report) => {
      run.lastProgress = report;
      if (report.frame > 0 && run.firstFrameAtHr === null) run.firstFrameAtHr = deps.clock.hrNow();
    });
    child.stdout.on('data', createLineSplitter(progress));
    let arrival = 0n;
    const onStderrLine = createLineSplitter((line) => {
      const frame = parseShowinfoLine(line);
      if (frame) {
        samples.push({ ptsTime: frame.ptsTime, arrivalHr: arrival });
        return;
      }
      if (/^\s*(color_range|side data|\s)/.test(line)) return;
      stderrTail.push(line);
      if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift();
    });
    child.stderr.on('data', (chunk: string) => {
      arrival = deps.clock.hrNow();
      onStderrLine(chunk);
    });
    child.stdin.on('error', () => undefined); // EPIPE when ffmpeg already exited
    child.once('error', (error) => resolveExit({ code: null, signal: null, spawnError: error }));
    child.once('close', (code, signal) => resolveExit({ code, signal }));
    exited.then((exit) => onRunExit(run, exit)).catch(() => undefined);
    return run;
  }

  /** Waits for the first written frame; rejects (and kills ffmpeg) on failure or timeout. */
  async function waitForFirstFrame(run: Run): Promise<void> {
    const started = new Promise<void>((resolve) => {
      const check = () => {
        if (run.firstFrameAtHr !== null) {
          resolve();
          return true;
        }
        return false;
      };
      if (check()) return;
      run.child.stdout.on('data', () => void check());
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), startTimeoutMs)));
    const outcome = await Promise.race([started.then(() => 'ok' as const), run.exited, timeout]);
    clearTimeout(timer);
    if (outcome === 'ok') return;
    if (outcome === 'timeout') {
      run.stopping = true;
      run.child.kill();
      await run.exited;
      throw new ScreenCaptureError('start_timeout', `${Math.round(startTimeoutMs / 1000)} 秒内没有收到画面`);
    }
    if (outcome.spawnError) {
      const code = (outcome.spawnError as NodeJS.ErrnoException).code === 'ENOENT' ? 'ffmpeg_missing' : 'unknown';
      throw new ScreenCaptureError(code, outcome.spawnError.message);
    }
    const { code, detail } = classifyFfmpegError(run.stderrTail);
    throw new ScreenCaptureError(code, detail || `ffmpeg 退出码 ${String(outcome.code)}`);
  }

  async function startRun(index: number): Promise<{ run: Run; fallbackFrom?: VideoEncoder }> {
    const attempt = async (useEncoder: VideoEncoder) => {
      const run = spawnRun(index, nextSegment, useEncoder);
      try {
        await waitForFirstFrame(run);
        return run;
      } catch (error) {
        await removeRunFiles(run.startNumber, index);
        throw error;
      }
    };
    try {
      return { run: await attempt(encoder) };
    } catch (error) {
      if (!(error instanceof ScreenCaptureError) || error.code !== 'encoder_failed' || encoder === 'libx264') throw error;
      const failed = encoder;
      encoder = 'libx264';
      return { run: await attempt('libx264'), fallbackFrom: failed };
    }
  }

  async function removeRunFiles(startNumber: number, index: number): Promise<void> {
    const names = await readdir(mediaDir).catch(() => [] as string[]);
    await Promise.all(
      names
        .filter((n) => (segmentNumber(n) ?? -1) >= startNumber || n === `screen_segments_${index}.csv`)
        .map((n) => rm(join(mediaDir, n), { force: true })),
    );
  }

  /** Graceful stop: `q` on stdin, then kill after the timeout. */
  async function endRun(run: Run): Promise<RunExit> {
    run.stopping = true;
    try {
      run.child.stdin.write('q');
      run.child.stdin.end();
    } catch {
      // already gone
    }
    let timer: NodeJS.Timeout | undefined;
    const exit = await Promise.race([
      run.exited,
      new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), stopTimeoutMs))),
    ]);
    clearTimeout(timer);
    if (exit) return exit;
    run.child.kill();
    return run.exited;
  }

  async function finalizeRun(run: Run, reason: RunEndReason, exit: RunExit): Promise<void> {
    const names = await readdir(mediaDir).catch(() => [] as string[]);
    const candidates = listSegmentFiles(names).filter((n) => (segmentNumber(n) ?? -1) >= run.startNumber);
    const segments: string[] = [];
    for (const name of candidates) {
      if (await hasMediaFragment(join(mediaDir, name))) segments.push(name);
      else await rm(join(mediaDir, name), { force: true }); // an empty segment opened just before 'q'
    }
    const frames = run.lastProgress?.frame ?? 0;
    const alignment = estimateFirstFrameHr(run.samples);
    const firstFrameHr = alignment?.firstFrameHr ?? run.firstFrameAtHr;
    const previous = runs.at(-1);
    const mediaStart = previous ? previous.mediaStart + previous.mediaDuration : 0;
    const error = reason === 'error' ? classifyFfmpegError(run.stderrTail).detail || `exit ${String(exit.code)}` : undefined;
    const start = deps.clock.runStartHr?.(run.index);
    const lead = start != null && firstFrameHr !== null ? Number(start - firstFrameHr) / 1e9 : 0;
    // Retain at least one frame, even if the user stops immediately after startup.
    const preroll = Math.max(0, Math.min(Math.round(lead * fps), frames - 1)) / fps;
    runs.push({
      runIndex: run.index,
      segments,
      firstSegment: segmentNumber(segments[0] ?? '') ?? run.startNumber,
      lastSegment: segmentNumber(segments.at(-1) ?? '') ?? run.startNumber - 1,
      frames,
      mediaStart,
      mediaDuration: frames / fps,
      ...(preroll > 0 ? { preroll } : {}),
      firstFrameHrNs: firstFrameHr === null ? null : firstFrameHr.toString(),
      sourceTimeStart: (firstFrameHr === null ? null : deps.clock.toSourceTime(firstFrameHr)) ?? run.sourceTimeFloor,
      alignmentJitterMs: alignment?.jitterMs ?? null,
      startupMs: run.firstFrameAtHr === null ? 0 : Number(run.firstFrameAtHr - run.spawnHr) / 1e6,
      endedReason: reason,
      ...(error ? { error } : {}),
    });
    const last = segments.at(-1);
    nextSegment = Math.max(nextSegment, (last ? (segmentNumber(last) ?? run.startNumber) : run.startNumber - 1) + 1);
  }

  /** ffmpeg exited without being asked to: the source went away or ffmpeg failed. */
  function onRunExit(run: Run, exit: RunExit): void {
    if (run.stopping || current !== run || run.firstFrameAtHr === null) return;
    const reason: 'source_closed' | 'error' = exit.code === 0 ? 'source_closed' : 'error';
    current = null;
    state = 'ended';
    endedReason = reason;
    void serialize(async () => {
      await finalizeRun(run, reason, exit);
      await writeManifest(null).catch(() => undefined);
    }).then(() => {
      const message =
        reason === 'source_closed'
          ? captureErrorMessage('source_unavailable', '录制来源已结束，已保留录到的内容')
          : captureErrorMessage('unknown', runs.at(-1)?.error);
      deps.onSourceEnded?.(reason, message);
    });
  }

  function manifest(screen: string | null, concatError?: string): ScreenCaptureManifest {
    if (!resolved) throw new Error('no source');
    const t = resolved.target;
    return {
      version: SCREEN_MANIFEST_VERSION,
      backend: t.backend,
      sourceKind,
      encoder,
      fps,
      width: resolved.width,
      height: resolved.height,
      captureRect: resolved.captureRect,
      ...(t.backend === 'gfxcapture' && t.mode === 'window' ? { hwnd: t.hwnd } : {}),
      ...(t.backend === 'gfxcapture' && t.mode === 'monitor' ? { hmonitor: t.hmonitor } : {}),
      runs: [...runs],
      screen,
      ...(concatError ? { concatError } : {}),
      endedReason,
    };
  }

  async function writeManifest(screen: string | null, concatError?: string): Promise<ScreenCaptureManifest> {
    const value = manifest(screen, concatError);
    const path = join(mediaDir, SCREEN_CAPTURE_MANIFEST);
    await writeFile(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(`${path}.tmp`, path);
    return value;
  }

  async function concatSegments(): Promise<{ screen: string | null; error?: string }> {
    const files = runs.flatMap((r) => r.segments);
    if (files.length === 0) return { screen: null, error: '没有录到任何画面' };
    const listPath = join(mediaDir, 'screen_concat.txt');
    const outName = 'screen.mp4';
    const outPath = join(mediaDir, outName);
    await writeFile(listPath, buildConcatList(files), 'utf8');
    const error = await new Promise<string | null>((resolve) => {
      execFile(deps.ffmpegPath, buildConcatArgs(listPath, outPath), { windowsHide: true, timeout: 10 * 60_000 }, (err, _out, stderr) =>
        resolve(err ? (String(stderr).trim().split(/\r?\n/).at(-1) ?? err.message) : null),
      );
    });
    await rm(listPath, { force: true });
    if (error !== null) {
      await rm(outPath, { force: true });
      return { screen: null, error };
    }
    return { screen: outName };
  }

  return {
    state: () => state,

    async start(options) {
      if (state !== 'idle') throw new ScreenCaptureError('busy');
      state = 'starting';
      try {
        fps = options.fps ?? 60;
        mediaDir = options.mediaDir;
        sourceKind = options.source.kind;
        resolved = resolveScreenSource(options.source, deps.capabilities, deps.native);
        const { run, fallbackFrom } = await startRun(0);
        current = run;
        state = 'recording';
        const alignment = estimateFirstFrameHr(run.samples);
        return {
          backend: resolved.target.backend,
          encoder,
          ...(fallbackFrom ? { encoderFallbackFrom: fallbackFrom } : {}),
          width: resolved.width,
          height: resolved.height,
          captureRect: resolved.captureRect,
          firstFrameHrNs: alignment?.firstFrameHr ?? run.firstFrameAtHr,
          startupMs: Number((run.firstFrameAtHr ?? run.spawnHr) - run.spawnHr) / 1e6,
        };
      } catch (error) {
        state = 'idle';
        resolved = null;
        throw error;
      }
    },

    pause: () =>
      serialize(async () => {
        if (state !== 'recording' || !current) return;
        state = 'pausing';
        const run = current;
        current = null;
        const exit = await endRun(run);
        await finalizeRun(run, 'paused', exit);
        state = 'paused';
      }),

    resume: () =>
      serialize(async () => {
        if (state !== 'paused') return null;
        state = 'starting';
        try {
          const { run } = await startRun(runs.length);
          current = run;
          state = 'recording';
          return estimateFirstFrameHr(run.samples)?.firstFrameHr ?? run.firstFrameAtHr;
        } catch (error) {
          state = 'paused';
          throw error;
        }
      }),

    stop: (options = {}) =>
      serialize(async () => {
        if (state === 'idle' || state === 'stopped' || !resolved) throw new Error('screen capture is not running');
        const wasEnded = state === 'ended';
        state = 'stopping';
        if (current) {
          const run = current;
          current = null;
          const exit = await endRun(run);
          await finalizeRun(run, 'stopped', exit);
        }
        if (!wasEnded) endedReason = 'stopped';
        let result: ScreenCaptureManifest = await writeManifest(null);
        let screenPath: string | null = null;
        if (options.concat !== false) {
          const concat = await concatSegments();
          result = await writeManifest(concat.screen, concat.error);
          if (concat.screen) {
            screenPath = join(mediaDir, concat.screen);
            if (options.keepSegments !== true) {
              const files = runs.flatMap((r) => r.segments);
              await Promise.all(files.map((f) => rm(join(mediaDir, f), { force: true })));
              await Promise.all(runs.map((r) => rm(join(mediaDir, `screen_segments_${r.runIndex}.csv`), { force: true })));
            }
          }
        }
        state = 'stopped';
        const remaining = listSegmentFiles(await readdir(mediaDir).catch(() => [] as string[]));
        return {
          manifest: result,
          manifestPath: join(mediaDir, SCREEN_CAPTURE_MANIFEST),
          screenPath,
          segmentPaths: remaining.map((f) => join(mediaDir, f)),
        };
      }),
  };
}

/** True when an MP4 file has at least one top-level `moof` (i.e. contains video samples). */
export async function hasMediaFragment(path: string): Promise<boolean> {
  const size = (await stat(path).catch(() => null))?.size ?? 0;
  if (size < 16) return false;
  const handle = await open(path, 'r');
  try {
    const header = Buffer.alloc(16);
    let offset = 0;
    while (offset + 8 <= size) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) return false;
      let boxSize = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (boxSize === 1 && bytesRead >= 16) boxSize = Number(header.readBigUInt64BE(8));
      else if (boxSize === 0) boxSize = size - offset;
      if (type === 'moof' || (type === 'mdat' && boxSize > 8)) return true;
      if (boxSize < 8) return false;
      offset += boxSize;
    }
    return false;
  } finally {
    await handle.close();
  }
}

export { segmentFileName };
