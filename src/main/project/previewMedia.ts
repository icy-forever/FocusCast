/**
 * Stream only named media from an open project. No renderer path, directory or input log is
 * exposed by the protocol. Chromium can read just the byte range needed for an accurate seek.
 */
import { open, realpath } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { parseEventLog } from '../input/eventLog';
import type { ScreenRunTiming } from '../../domain/screenTiming';
import { readTrackWaveform } from './waveform';
import { SCREEN_CAPTURE_MANIFEST } from '../capture/segments';
import { PREVIEW_MEDIA_ORIGIN, previewTrackUrl, type PreviewTrack, type ProjectPreviewResult } from '../../shared/preview';
import type { MediaKey } from '../../shared/project';

export type ResolveMedia = (projectId: string, key: MediaKey) => Promise<string | undefined>;

const TRACKS: readonly PreviewTrack[] = ['screen', 'audioSystem', 'audioMic', 'webcam'];
const MIME = new Map([
  ['.mp4', 'video/mp4'], ['.mov', 'video/quicktime'], ['.mkv', 'video/x-matroska'], ['.webm', 'video/webm'],
  ['.wav', 'audio/wav'], ['.m4a', 'audio/mp4'],
]);
const MAX_LOG_BYTES = 64 * 1024 * 1024;

async function readPreviewEvents(file: string) {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_LOG_BYTES) throw new Error('Input log too large');
    const data = Buffer.alloc(stat.size);
    const result = await handle.read({ buffer: data, length: data.length, position: 0 });
    return parseEventLog(data.toString('utf8', 0, result.bytesRead));
  } finally {
    await handle.close();
  }
}

async function previewTiming(screen: string): Promise<{ readonly runs: readonly ScreenRunTiming[]; readonly fps?: 30 | 60 } | undefined> {
  const dir = dirname(screen);
  const manifest = join(dir, SCREEN_CAPTURE_MANIFEST);
  // Only the recorder-owned sidecar alongside this admitted screen path, not arbitrary symlinks.
  if (await realpath(manifest) !== manifest) return;
  const handle = await open(manifest, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) return;
    const parsed = JSON.parse(await handle.readFile('utf8')) as { version?: unknown; runs?: unknown; fps?: unknown };
    if (parsed.version !== 1 || !screen.endsWith('screen.mp4') || !Array.isArray(parsed.runs) || parsed.runs.length === 0) return;
    const spans: ScreenRunTiming[] = [];
    for (const r of parsed.runs) {
      if (!r || typeof r.sourceTimeStart !== 'number' || typeof r.mediaStart !== 'number' ||
          typeof r.mediaDuration !== 'number') return;
      const preroll = typeof r.preroll === 'number' && r.preroll > 0 && r.preroll < r.mediaDuration ? r.preroll : 0;
      spans.push({ sourceTimeStart: r.sourceTimeStart, mediaStart: r.mediaStart + preroll, mediaDuration: r.mediaDuration - preroll });
    }
    return { runs: spans, ...(parsed.fps === 30 || parsed.fps === 60 ? { fps: parsed.fps } : {}) };
  } finally { await handle.close(); }
}

export async function loadProjectPreview(projectId: string, resolve: ResolveMedia, includeKeys = false,
  getFfmpeg?: () => Promise<string>): Promise<ProjectPreviewResult> {
  try {
    const [screen, audioSystem, audioMic, webcam, log] = await Promise.all([
      ...TRACKS.map((key) => resolve(projectId, key)),
      resolve(projectId, 'inputLog'),
    ]);
    if (!screen) return { ok: false, message: '工程没有可用的本地屏幕视频。' };
    const [parsed, screenTiming, systemWaveform, micWaveform] = await Promise.all([
      log ? readPreviewEvents(log).catch(() => undefined) : undefined,
      previewTiming(screen).catch(() => undefined),
      audioSystem ? readTrackWaveform(audioSystem, getFfmpeg).catch(() => undefined) : undefined,
      audioMic ? readTrackWaveform(audioMic, getFfmpeg).catch(() => undefined) : undefined,
    ]);
    const notice = parsed === undefined
      ? '无法读取输入记录；仍可预览视频和固定镜头。'
      : parsed.errors.length || parsed.truncated ? '输入记录不完整，已跳过无法读取的事件。' : undefined;
    return { ok: true, source: {
      screen: previewTrackUrl(projectId, 'screen'),
      ...(audioSystem && { audioSystem: previewTrackUrl(projectId, 'audioSystem') }),
      ...(audioMic && { audioMic: previewTrackUrl(projectId, 'audioMic') }),
      ...(webcam && { webcam: previewTrackUrl(projectId, 'webcam') }),
      // Keep explicit recorded shortcut codes separate from the pointer/camera stream.
      events: parsed?.events.filter((e) => e.type !== 'key' && e.type !== 'windowRect') ?? [],
      ...(includeKeys && parsed?.header?.keyboard && { keys: parsed.events.filter((e) => e.type === 'key') }),
      ...(screenTiming ? { screenTiming: screenTiming.runs, ...(screenTiming.fps ? { fps: screenTiming.fps } : {}) } : {}),
      ...(systemWaveform ? { systemWaveform } : {}),
      ...(micWaveform ? { micWaveform } : {}),
      ...(notice && { notice }),
    } };
  } catch {
    return { ok: false, message: '无法读取工程预览所需的媒体。' };
  }
}

function parseMediaUrl(raw: string): { projectId: string; track: PreviewTrack } | undefined {
  if (!raw.startsWith(PREVIEW_MEDIA_ORIGIN + '/')) return;
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(screen|audioSystem|audioMic|webcam)$/i
    .exec(raw.slice(PREVIEW_MEDIA_ORIGIN.length + 1));
  if (!match || !TRACKS.some((key) => key === match[2])) return;
  return { projectId: match[1]!, track: match[2] as PreviewTrack };
}

/** Only single HTTP byte ranges are needed by the decoder. */
function rangeOf(header: string, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || size === 0) return;
  if (match[1] === '') {
    const length = Number(match[2]);
    return length > 0 && Number.isSafeInteger(length)
      ? { start: Math.max(0, size - length), end: size - 1 } : undefined;
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (Number.isSafeInteger(start) && start < size && start <= end) return { start, end };
}

export function createPreviewMediaHandler(resolve: ResolveMedia) {
  return async (req: Request): Promise<Response> => {
    const file = parseMediaUrl(req.url);
    if (!file) return new Response(null, { status: 404 });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    try {
      const real = await resolve(file.projectId, file.track);
      const mime = real && MIME.get(extname(real).toLowerCase());
      if (!real || !mime) return new Response(null, { status: 404 });
      const handle = await open(real, 'r');
      let streaming = false;
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) return new Response(null, { status: 404 });
        const headers = new Headers({
          'Accept-Ranges': 'bytes', 'Content-Type': mime, 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          // Media is local and named by an open project capability. Cross-origin media decoding
          // from the packaged file: or Vite origin must remain origin-clean for WebGL upload.
          'Access-Control-Allow-Origin': '*',
        });
        const requested = req.headers.get('range');
        const range = requested !== null ? rangeOf(requested, stat.size) : undefined;
        if (requested !== null && range === undefined) {
          headers.set('Content-Range', `bytes */${stat.size}`);
          return new Response(null, { status: 416, headers });
        }
        const length = range ? range.end - range.start + 1 : stat.size;
        headers.set('Content-Length', String(length));
        if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${stat.size}`);
        const status = range ? 206 : 200;
        if (req.method === 'HEAD' || length === 0) return new Response(null, { status, headers });
        const stream = handle.createReadStream({ ...range, autoClose: true, signal: req.signal });
        streaming = true;
        return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
      } finally {
        if (!streaming) await handle.close();
      }
    } catch {
      return new Response(null, { status: 404 });
    }
  };
}
