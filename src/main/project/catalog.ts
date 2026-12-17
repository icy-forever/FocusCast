/**
 * Only the application's project root and projects explicitly opened by the user are cataloged.
 * Native recovery actions operate on random IDs resolved here, never paths from a renderer.
 */
import { constants as fsConstants } from 'node:fs';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { migrateToCurrent } from '../../domain/migrations';
import { createDefaultProject } from '../../domain/model';
import { createTimeMapper } from '../../domain/timeMapper';
import { buildConcatArgs, buildConcatList } from '../capture/ffmpegArgs';
import { listSegmentFiles, SCREEN_CAPTURE_MANIFEST } from '../capture/segments';
import { readRecordingMarkers } from '../recording/markerJournal';
import { createEventLogHeader, serializeLogLine } from '../input/eventLog';
import type { HomeProject, InterruptedRecording, ProjectHomeState, RecoverResult } from '../../shared/projectHome';
import type { ProjectOpenResult } from '../../shared/project';
import { errorCode, writeFileAtomic } from './atomicWrite';
import { checkProjectRef, isPathInside, projectPaths, resolveProjectRef } from './layout';
import { nodeProjectFs, type ProjectStore } from './store';

const run = promisify(execFile);
const projectName = /^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d(?: |$)/;
const missing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes(errorCode(e) ?? '');
const MAX_META = 4 * 1024 * 1024;
const notNetworkPath = (path: string) => !/^(?:\\\\|\/\/)/.test(path);
interface Item { readonly id: string; readonly dir: string; readonly mtime: number }
interface Candidate extends Item { readonly segments: readonly string[]; readonly screen: boolean }
interface CatalogOptions {
  readonly root: string;
  readonly recentFile: string;
  readonly store: Pick<ProjectStore, 'allowDir' | 'open'>;
  readonly ffmpeg: () => Promise<string>;
  readonly recordingBusy: () => boolean;
  readonly trash: (folder: string) => Promise<void>;
  readonly onRecoveryError?: (error: unknown) => void;
  readonly execute?: (file: string, args: readonly string[], options: ExecFileOptions) =>
    Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;
}

async function isReal(path: string, kind: 'file' | 'directory'): Promise<boolean> {
  if (!notNetworkPath(path)) return false;
  try {
    const inode = await lstat(path);
    return !inode.isSymbolicLink() && (kind === 'file' ? inode.isFile() : inode.isDirectory())
      && notNetworkPath(await realpath(path));
  } catch { return false; }
}

async function boundedRead(path: string, max = MAX_META): Promise<Buffer> {
  if (!(await isReal(path, 'file')) || (await stat(path)).size > max) throw new Error('file is unavailable');
  return readFile(path);
}

async function noEntry(path: string): Promise<boolean> {
  try { await lstat(path); return false; } catch (e) { return missing(e); }
}

export function createProjectCatalog(opts: CatalogOptions) {
  const execute = opts.execute ?? run;
  let refs: readonly string[] | undefined;
  let scanGeneration = 0;
  let destLock = false;
  let recentLog: Promise<unknown> = Promise.resolve();
  const seen = new Map<string, string>();
  const recent = new Map<string, Item>();
  const candidates = new Map<string, Candidate>();
  const thumbnails = new Map<string, Promise<string | null>>();
  let thumbnailQueue: Promise<unknown> = Promise.resolve();
  const key = (dir: string) => process.platform === 'win32' ? dir.toLowerCase() : dir;
  function item(dir: string, mtime: number): Item {
    const normalized = key(dir);
    let id = seen.get(normalized);
    if (!id) { id = randomUUID(); seen.set(normalized, id); }
    return { id, dir, mtime };
  }

  async function loadRefs(): Promise<readonly string[]> {
    if (refs) return refs;
    try {
      const raw = JSON.parse((await boundedRead(opts.recentFile, 64 * 1024)).toString('utf8')) as unknown;
      refs = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && notNetworkPath(x) && resolve(x) === x).slice(0, 40) : [];
    } catch { refs = []; }
    return refs;
  }
  function remember(dir: string): Promise<void> {
    const op = recentLog.then(async () => {
      if (!notNetworkPath(dir) || !(await isReal(dir, 'directory'))) return;
      const old = await loadRefs();
      const next = [dir, ...old.filter((x) => key(x) !== key(dir))].slice(0, 40);
      await mkdir(dirname(opts.recentFile), { recursive: true });
      await writeFileAtomic(nodeProjectFs, opts.recentFile, JSON.stringify(next));
      refs = next;
    });
    recentLog = op.catch(() => undefined);
    return op.catch(() => undefined);
  }

  async function inspect(dir: string, permitRecovery: boolean): Promise<{ meta?: HomeProject; place?: Item; candidate?: Candidate }> {
    try {
      if (!(await isReal(dir, 'directory'))) return {};
      const paths = projectPaths(dir);
      const time = (await stat(dir)).mtimeMs;
      if (!(await noEntry(paths.projectFile))) {
        const project = migrateToCurrent(JSON.parse((await boundedRead(paths.projectFile)).toString('utf8')) as unknown);
        if (!project.ok) return {};
        const p = project.project;
        const modifiedAt = (await stat(paths.projectFile)).mtimeMs;
        const place = item(dir, modifiedAt);
        return { place, meta: { id: place.id, name: basename(dir), modifiedAt,
          duration: createTimeMapper(p.duration, p.cutRanges, p.speedRanges).totalOutput() } };
      }
      if (!permitRecovery || !projectName.test(basename(dir)) || !(await isReal(paths.mediaDir, 'directory'))) return {};
      const segments = listSegmentFiles(await readdir(paths.mediaDir)).slice(0, 18_000);
      const completed = await isReal(paths.screen, 'file');
      if (segments.length === 0 && !completed) return {};
      return { candidate: { ...item(dir, time), segments, screen: completed } };
    } catch { return {}; }
  }

  async function list(): Promise<ProjectHomeState> {
    const generation = ++scanGeneration;
    const root = notNetworkPath(opts.root) ? await realpath(opts.root).catch(() => undefined) : undefined;
    if (root && !notNetworkPath(root)) return { recent: [], recover: [] };
    const dirs = new Map<string, { dir: string; permit: boolean }>();
    if (root) {
      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      const managed = entries.filter((v) => v.isDirectory() && projectName.test(v.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 300);
      for (const entry of managed) {
        const dir = join(root, entry.name);
        dirs.set(key(dir), { dir, permit: !opts.recordingBusy() && !destLock });
      }
    }
    for (const dir of await loadRefs()) if (!dirs.has(key(dir))) dirs.set(key(dir), { dir, permit: false });
    const metadata: HomeProject[] = [];
    const places: Item[] = [];
    const recovery: Candidate[] = [];
    const values = [...dirs.values()];
    for (let i = 0; i < values.length; i += 12) {
      for (const found of await Promise.all(values.slice(i, i + 12).map((v) => inspect(v.dir, v.permit)))) {
        if (found.meta && found.place) { metadata.push(found.meta); places.push(found.place); }
        if (found.candidate) recovery.push(found.candidate);
      }
    }
    metadata.sort((a, b) => b.modifiedAt - a.modifiedAt);
    recovery.sort((a, b) => b.mtime - a.mtime);
    if (generation === scanGeneration) {
      recent.clear(); candidates.clear();
      for (const meta of metadata.slice(0, 20)) recent.set(meta.id, places.find((p) => p.id === meta.id)!);
      for (const candidate of recovery.slice(0, 20)) candidates.set(candidate.id, candidate);
    }
    return { recent: metadata.slice(0, 20), recover: recovery.slice(0, 20).map((v): InterruptedRecording => ({
      id: v.id, name: basename(v.dir), modifiedAt: v.mtime, segments: v.segments.length,
    })) };
  }

  async function validatedRecovery(id: string): Promise<Candidate | undefined> {
    const old = candidates.get(id);
    if (!old || opts.recordingBusy()) return;
    const root = await realpath(opts.root).catch(() => undefined);
    if (!root || key(dirname(old.dir)) !== key(root) || !(await isReal(old.dir, 'directory'))) return;
    const current = await inspect(old.dir, true);
    return current.candidate?.id === id ? current.candidate : undefined;
  }

  const mediaProbe = async (ffmpeg: string, name: string): Promise<{ w: number; h: number; duration: number }> => {
    const probe = join(dirname(ffmpeg), `ffprobe${extname(ffmpeg).toLowerCase() === '.exe' ? '.exe' : ''}`);
    const { stdout } = await execute(probe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'mp4',
      '-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration:format=duration', '-of', 'json', name],
      { windowsHide: true, timeout: 8000, maxBuffer: 256 * 1024 });
    const data = JSON.parse(String(stdout)) as { streams?: Array<{ width?: number; height?: number; duration?: string }>; format?: { duration?: string } };
    const v = data.streams?.[0];
    const d = Number(v?.duration ?? data.format?.duration);
    if (!v?.width || !v.height || v.width > 16384 || v.height > 16384 || !Number.isFinite(d) || d <= 0) throw new Error('no decodable video');
    return { w: v.width, h: v.height, duration: d };
  };

  async function concatValidated(dir: string, files: readonly string[], ffmpeg: string, work: string): Promise<string> {
    const names: string[] = [];
    for (const name of files) {
      const source = join(dir, name);
      if (!(await isReal(source, 'file')) || (await stat(source)).size === 0) continue;
      // Exclude corrupt endings and avoid ever feeding an arbitrary symlink or user supplied concat path to FFmpeg.
      if (name === files.at(-1) && !(await mediaProbe(ffmpeg, source).then(() => true, () => false))) continue;
      const target = join(work, name);
      await link(source, target).catch(async (e) => {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(errorCode(e) ?? '')) await copyFile(source, target);
        else throw e;
      });
      names.push(name);
    }
    if (!names.length) throw new Error('no complete segments');
    const list = join(work, 'screen_concat.txt');
    const out = join(work, 'recovered.mp4');
    await writeFile(list, buildConcatList(names), { flag: 'wx' });
    const args = buildConcatArgs(list, out);
    args[args.indexOf('-safe') + 1] = '1';
    args.splice(0, 0, '-protocol_whitelist', 'file,pipe');
    await execute(ffmpeg, args, { windowsHide: true, timeout: 10 * 60_000, maxBuffer: 512 * 1024 });
    return out;
  }

  // A reassembled, incomplete recording has no reliable mapping from the recorder clock to
  // remuxed frame timing. Only attach flags when the untouched screen.mp4 has a complete timing
  // manifest and the marker lands in a decoded run, not merely within some accumulated duration.
  async function recoverableMarkerSpans(dir: string, decodedDuration: number): Promise<readonly { start: number; end: number }[]> {
    try {
      const manifest = JSON.parse((await boundedRead(join(dir, SCREEN_CAPTURE_MANIFEST), 1024 * 1024)).toString('utf8')) as {
        version?: unknown; screen?: unknown; fps?: unknown; runs?: unknown;
      };
      if (manifest.version !== 1 || manifest.screen !== 'screen.mp4' ||
          (manifest.fps !== 30 && manifest.fps !== 60) || !Array.isArray(manifest.runs)) return [];
      let previousMediaEnd = 0;
      let previousSourceStart = -1;
      const result: Array<{ start: number; end: number }> = [];
      const tolerance = 2 / manifest.fps;
      for (const run of manifest.runs) {
        if (!run || typeof run !== 'object') return [];
        const { sourceTimeStart: source, mediaStart: media, mediaDuration: length, preroll: pre = 0 } = run as Record<string, unknown>;
        if (typeof source !== 'number' || !Number.isFinite(source) || source < 0 || source < previousSourceStart ||
            typeof media !== 'number' || !Number.isFinite(media) || media < 0 || Math.abs(media - previousMediaEnd) > tolerance ||
            typeof length !== 'number' || !Number.isFinite(length) || length <= 0 ||
            typeof pre !== 'number' || !Number.isFinite(pre) || pre < 0 || pre >= length) return [];
        result.push({ start: source, end: source + length - pre });
        previousSourceStart = source;
        previousMediaEnd = media + length;
      }
      return Math.abs(previousMediaEnd - decodedDuration) <= tolerance ? result : [];
    } catch { return []; }
  }

  async function recover(id: string): Promise<RecoverResult> {
    if (destLock) return { ok: false, message: '已有另一个恢复操作在进行。' };
    destLock = true;
    let scratch: string | undefined;
    let attached: string | undefined;
    let generatedEvents: string | undefined;
    let copiedProject = false;
    try {
      const c = await validatedRecovery(id);
      if (!c) return { ok: false, message: '找不到可恢复的录制。请刷新列表。' };
      const paths = projectPaths(c.dir);
      const ffmpeg = await opts.ffmpeg();
      const finished = c.screen ? await mediaProbe(ffmpeg, paths.screen).catch(() => undefined) : undefined;
      let mediaRef = 'media/screen.mp4';
      let info = finished;
      if (!info) {
        scratch = await mkdtemp(join(paths.mediaDir, '.recover-'));
        const output = await concatValidated(paths.mediaDir, c.segments, ffmpeg, scratch);
        info = await mediaProbe(ffmpeg, output);
        if (!(await validatedRecovery(id))) throw new Error('candidate changed');
        // Do not replace a damaged original. Use a second file and leave the source segments intact.
        attached = join(paths.mediaDir, `screen-recovered-${randomUUID()}.mp4`);
        await link(output, attached).catch(async (e) => {
          if (['EPERM', 'ENOTSUP', 'EXDEV'].includes(errorCode(e) ?? '')) await copyFile(output, attached!, fsConstants.COPYFILE_EXCL);
          else throw e;
        });
        mediaRef = `media/${basename(attached)}`;
      }
      // Existing events and optional tracks stay on disk. Their timing cannot be recovered from
      // crashed muxers reliably, so publish a clearly screen-only project with a fresh empty log.
      const eventRef = `events-recovered-${randomUUID()}.jsonl`;
      generatedEvents = join(c.dir, eventRef);
      const capture = createEventLogHeader({ kind: 'monitor', rect: { x: 0, y: 0, width: info.w, height: info.h } }, 1, false);
      await writeFile(generatedEvents, serializeLogLine(capture) + '\n', { flag: 'wx' });
      const project = createDefaultProject({ duration: info.duration, media: { screen: mediaRef },
        inputLogRef: eventRef, sourceFrame: { width: info.w, height: info.h } });
      const journal = await readRecordingMarkers(c.dir).catch(() => []);
      const markerSpans = finished && journal.length ? await recoverableMarkerSpans(paths.mediaDir, finished.duration) : [];
      const markers = journal.filter(({ t }) => t <= project.duration && markerSpans.some(({ start, end }) => t >= start - .001 && t <= end + .001));
      if (markers.length) project.manualMarkers = markers;
      const markerNotice = markers.length < journal.length
        ? '有人工标记无法与恢复的画面可靠对齐；未加入时间轴，原始标记记录仍在工程目录。'
        : markers.length > 0 ? '已恢复可与画面对齐的人工标记。' : undefined;
      const tempProject = join(scratch ?? (scratch = await mkdtemp(join(paths.mediaDir, '.recover-'))), 'project.json');
      await writeFile(tempProject, JSON.stringify(project, null, 2) + '\n', { flag: 'wx' });
      // Atomic publish by link without overwrite; never mutate a concurrent or corrupt project.json.
      await link(tempProject, paths.projectFile).catch(async (e) => {
        if (!['EPERM', 'ENOTSUP', 'EXDEV'].includes(errorCode(e) ?? '')) throw e;
        await copyFile(tempProject, paths.projectFile, fsConstants.COPYFILE_EXCL);
      });
      copiedProject = true;
      const opened = await opts.store.open(c.dir);
      if (!opened.ok) return { ok: false, message: '画面已恢复，工程尚未打开。可从首页选择该目录。' };
      await remember(c.dir);
      candidates.delete(id);
      return { ok: true, opened, ...(markerNotice ? { markerNotice } : {}) };
    } catch (error) {
      opts.onRecoveryError?.(error);
      return { ok: false, message: '无法完整恢复这段录制。原始分段没有被删除或覆盖。' };
    } finally {
      if (!copiedProject) await Promise.all([attached, generatedEvents].flatMap((f) => f ? [rm(f, { force: true }).catch(() => undefined)] : []));
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      destLock = false;
    }
  }

  return {
    list, recover, remember,
    async open(id: string): Promise<ProjectOpenResult> {
      const p = recent.get(id);
      if (!p || !(await isReal(p.dir, 'directory'))) return { ok: false, reason: 'not_allowed', errors: [{ path: '', message: '此工程不在最近项目列表中。' }] };
      await opts.store.allowDir(p.dir);
      const result = await opts.store.open(p.dir);
      if (result.ok) await remember(p.dir);
      return result;
    },
    async discard(id: string): Promise<boolean> {
      if (destLock) return false;
      destLock = true;
      try {
        const current = await validatedRecovery(id);
        if (!current) return false;
        await opts.trash(current.dir);
        candidates.delete(id);
        return true;
      } catch { return false; }
      finally { destLock = false; }
    },
    async thumbnail(id: string): Promise<string | null> {
      const p = recent.get(id);
      if (!p) return null;
      const token = `${id}:${p.mtime}`;
      const cached = thumbnails.get(token);
      if (cached) return cached;
      // Rendering recent-card thumbnails is bounded to one decoder at a time.
      const render = thumbnailQueue.then(async () => {
        try {
          const paths = projectPaths(p.dir);
          let data = await boundedRead(paths.thumbnail, 256 * 1024).catch(() => undefined);
          if (!data || !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
            const project = migrateToCurrent(JSON.parse((await boundedRead(paths.projectFile)).toString('utf8')) as unknown);
            if (!project.ok || checkProjectRef(project.project.media.screen)) return null;
            const screen = resolveProjectRef(p.dir, project.project.media.screen);
            if (!(await isReal(screen, 'file')) || !isPathInside(await realpath(p.dir), await realpath(screen))) return null;
            const ffmpeg = await opts.ffmpeg();
            const result = await execute(ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe',
              '-f', 'mp4', '-i', screen, '-frames:v', '1', '-vf', 'scale=216:-2', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
              { encoding: 'buffer', windowsHide: true, timeout: 8000, maxBuffer: 256 * 1024 });
            data = Buffer.from(result.stdout);
            if (!data.length) return null;
          }
          return `data:image/png;base64,${data.toString('base64')}`;
        } catch { return null; }
      });
      thumbnailQueue = render.catch(() => undefined);
      thumbnails.set(token, render);
      if (thumbnails.size > 30) { const k = thumbnails.keys().next().value; if (k) thumbnails.delete(k); }
      return render;
    },
  };
}
export type ProjectCatalog = ReturnType<typeof createProjectCatalog>;
