/**
 * Startup self-check for the native capture dependencies (Requirements 1.7, 27.6).
 *
 * Runs the bundled `ffmpeg -filters` and `ffmpeg -version` once, checks which screen capture
 * filters are compiled in and whether the input hook module loads. CaptureService reads the
 * cached result through `selectCaptureBackend` to pick a capture method, and shows `error` to
 * the user instead of starting a recording that cannot work.
 *
 * FFmpeg location:
 * - Development: `<project>/resources/ffmpeg/ffmpeg.exe`, fetched by `npm run fetch:ffmpeg`.
 * - Packaged: `<process.resourcesPath>/ffmpeg/ffmpeg.exe`. The packager must copy
 *   `resources/ffmpeg/` there, e.g. electron-builder
 *   `extraResources: [{ from: "resources/ffmpeg", to: "ffmpeg" }]`.
 *
 * This module does not import Electron; the caller passes in `app.isPackaged`, `app.getAppPath()`
 * and `process.resourcesPath`, which keeps it unit-testable.
 */
import { execFile, type ExecFileException } from 'node:child_process';
import { join } from 'node:path';
import type { CaptureBackend, CaptureCapabilities, CaptureSourceKind } from '../../shared/capture';
import { probeUiohook, type UiohookProbeResult } from '../input/uiohookProbe';

export const FFMPEG_EXECUTABLE = 'ffmpeg.exe';

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
/** `ffmpeg -filters` prints about 40 KB; leave generous headroom. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------------------------

export interface FfmpegLocation {
  /** `app.isPackaged`. */
  readonly isPackaged: boolean;
  /** `app.getAppPath()`: the project root in development. */
  readonly appPath: string;
  /** `process.resourcesPath`: the app's resources directory when packaged. */
  readonly resourcesPath: string;
}

export function resolveFfmpegPath(location: FfmpegLocation): string {
  return location.isPackaged
    ? join(location.resourcesPath, 'ffmpeg', FFMPEG_EXECUTABLE)
    : join(location.appPath, 'resources', 'ffmpeg', FFMPEG_EXECUTABLE);
}

// ---------------------------------------------------------------------------------------------
// Output parsing (pure)
// ---------------------------------------------------------------------------------------------

/**
 * A filter row of `ffmpeg -filters`, e.g. ` .. gfxcapture        |->V       Capture ...`.
 * The flag column is 2 characters wide in FFmpeg 8+ (`TS`) and 3 in older releases (`TSC`).
 * The legend lines above the table never contain an `x->y` I/O column.
 */
const FILTER_ROW = /^\s+[A-Z.]{2,3}\s+(\S+)\s+[AVN|]+->[AVN|]+(?:\s|$)/;

/** Names of all filters listed in `ffmpeg -filters` output. */
export function parseFilterList(stdout: string): Set<string> {
  const names = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const name = FILTER_ROW.exec(line)?.[1];
    if (name !== undefined) names.add(name);
  }
  return names;
}

/** Version token from the first line of `ffmpeg -version`, or '' if it is not recognisable. */
export function parseFfmpegVersion(stdout: string): string {
  return /^ffmpeg version (\S+)/m.exec(stdout)?.[1] ?? '';
}

// ---------------------------------------------------------------------------------------------
// Backend selection (pure)
// ---------------------------------------------------------------------------------------------

/**
 * Picks the FFmpeg source filter for a capture source, or `null` when the source kind cannot be
 * recorded with this FFmpeg build.
 *
 * - monitor: gfxcapture (WGC), falling back to ddagrab (DXGI Desktop Duplication).
 * - window: gfxcapture only; ddagrab cannot follow a window.
 * - region: ddagrab, which crops with offset_x / offset_y / video_size.
 */
export function selectCaptureBackend(
  capabilities: Pick<CaptureCapabilities, 'gfxcapture' | 'ddagrab'>,
  sourceKind: CaptureSourceKind,
): CaptureBackend | null {
  switch (sourceKind) {
    case 'monitor':
      if (capabilities.gfxcapture) return 'gfxcapture';
      return capabilities.ddagrab ? 'ddagrab' : null;
    case 'window':
      return capabilities.gfxcapture ? 'gfxcapture' : null;
    case 'region':
      return capabilities.ddagrab ? 'ddagrab' : null;
  }
}

// ---------------------------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------------------------

export interface ProbeOptions {
  readonly ffmpegPath: string;
  /** Adds a development hint to the "not found" message when false. */
  readonly isPackaged: boolean;
  readonly timeoutMs?: number;
  /** Replaceable for tests; defaults to loading uiohook-napi. */
  readonly probeInputHook?: () => Promise<UiohookProbeResult>;
}

class FfmpegProbeError extends Error {}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? '';
}

function describeExecFailure(
  error: ExecFileException,
  stderr: string,
  options: ProbeOptions,
  timeoutMs: number,
): string {
  if (error.code === 'ENOENT') {
    const hint = options.isPackaged ? '' : '（开发环境请先运行 npm run fetch:ffmpeg）';
    return `找不到 FFmpeg：${options.ffmpegPath}${hint}`;
  }
  if (error.killed) {
    return `FFmpeg 自检超时（${Math.round(timeoutMs / 1000)} 秒）`;
  }
  const detail = firstLine(stderr) || error.message;
  return typeof error.code === 'number'
    ? `FFmpeg 自检失败（退出码 ${error.code}）：${detail}`
    : `FFmpeg 自检失败：${detail}`;
}

function runFfmpeg(args: readonly string[], options: ProbeOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    // execFile without a shell: the path and arguments are passed verbatim.
    execFile(
      options.ffmpegPath,
      ['-hide_banner', ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          reject(new FfmpegProbeError(describeExecFailure(error, stderr, options, timeoutMs)));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

type FfmpegProbeResult = Pick<
  CaptureCapabilities,
  'ffmpegVersion' | 'gfxcapture' | 'ddagrab' | 'error'
>;

async function probeFfmpeg(options: ProbeOptions): Promise<FfmpegProbeResult> {
  try {
    const [versionOut, filtersOut] = await Promise.all([
      runFfmpeg(['-version'], options),
      runFfmpeg(['-filters'], options),
    ]);
    const filters = parseFilterList(filtersOut);
    const result = {
      ffmpegVersion: parseFfmpegVersion(versionOut),
      gfxcapture: filters.has('gfxcapture'),
      ddagrab: filters.has('ddagrab'),
    };
    if (!result.gfxcapture && !result.ddagrab) {
      return { ...result, error: '当前 FFmpeg 不包含 gfxcapture 或 ddagrab 采集滤镜，无法录制屏幕' };
    }
    return result;
  } catch (error) {
    const message =
      error instanceof FfmpegProbeError ? error.message : `FFmpeg 自检失败：${String(error)}`;
    return { ffmpegVersion: '', gfxcapture: false, ddagrab: false, error: message };
  }
}

/** Runs the self-check. Never rejects: failures are reported through `error` / `uiohookError`. */
export async function probeCaptureCapabilities(
  options: ProbeOptions,
): Promise<CaptureCapabilities> {
  const probeInputHook = options.probeInputHook ?? probeUiohook;
  const [ffmpeg, hook] = await Promise.all([
    probeFfmpeg(options),
    probeInputHook().catch(
      (error: unknown): UiohookProbeResult => ({ loaded: false, error: String(error) }),
    ),
  ]);

  return {
    ffmpegPath: options.ffmpegPath,
    ffmpegVersion: ffmpeg.ffmpegVersion,
    gfxcapture: ffmpeg.gfxcapture,
    ddagrab: ffmpeg.ddagrab,
    uiohook: hook.loaded,
    ...(ffmpeg.error === undefined ? {} : { error: ffmpeg.error }),
    ...(hook.loaded || hook.error === undefined ? {} : { uiohookError: hook.error }),
  };
}

/** Memoizes a probe so it runs at most once per process; later calls share the first result. */
export function createCapabilitiesCache(
  probe: () => Promise<CaptureCapabilities>,
): () => Promise<CaptureCapabilities> {
  let pending: Promise<CaptureCapabilities> | undefined;
  return () => (pending ??= probe());
}
