/**
 * Offline export pipeline. Only the job's isolated renderer may stream compositor frames; the
 * main process owns the native save dialog and the FFmpeg process. One frame at a time, with
 * write backpressure and no partially named output if the job is cancelled.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, copyFile, link, mkdtemp, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { BrowserWindow, dialog, shell, type WebContents, type WebPreferences } from 'electron';
import { brandExportName } from '../../shared/brand';
import type { BackgroundImage } from '../../shared/backgroundAssets';
import type { ProjectModel } from '../../domain/model';
import { EXPORT_WORKER_HASH, type ExportOptions, type ExportPayload, type ExportStatus } from '../../shared/export';
import { buildEncoderProbeArgs, VIDEO_ENCODER_PREFERENCE, type VideoEncoder } from '../capture/ffmpegArgs';
import { loadProjectPreview, type ResolveMedia } from '../project/previewMedia';
import { synthesizeClickTrack } from './clickTrack';
import { estimateExportBytes, gifArgs, makeRawArgs, mixFilter, planExport, type AudioInput, type ExportPlan } from './ffmpeg';

interface ExportDeps {
  readonly entryUrl: string;
  readonly webPrefs: () => WebPreferences;
  /** Persist the last accepted snapshot before showing native file selection. */
  readonly project: (id: string) => Promise<ProjectModel | undefined>;
  readonly resolveMedia: ResolveMedia;
  readonly ffmpegPath: () => Promise<string>;
  readonly background: (projectId: string, ref: string) => Promise<BackgroundImage | null>;
  readonly onExportError?: (error: unknown) => void;
}

interface Process {
  readonly child: ChildProcess;
  readonly exit: Promise<void>;
}

interface Job {
  readonly abort: AbortController;
  readonly options: ExportOptions;
  plan: ExportPlan;
  temp?: string;
  worker?: BrowserWindow;
  encoder?: Process;
  payload?: ExportPayload;
  count: number;
  started: number;
  writing: boolean;
  renderComplete?: () => void;
  renderFailed?: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
  run?: Promise<void>;
}

function makeProcess(binary: string, args: readonly string[], signal: AbortSignal, acceptsInput: boolean): Process {
  signal.throwIfAborted();
  const child = spawn(binary, args, {
    windowsHide: true, stdio: [acceptsInput ? 'pipe' : 'ignore', 'ignore', 'pipe'],
  });
  const abort = () => { child.kill('SIGKILL'); };
  signal.addEventListener('abort', abort, { once: true });
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (s: string) => { stderr = (stderr + s).slice(-500); });
  child.stdin?.on('error', () => undefined);
  const exit = new Promise<void>((ok, fail) => {
    child.once('error', () => fail(new Error('无法启动 FFmpeg。请检查本机 FFmpeg。')));
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) fail(new Error('导出已取消。'));
      else if (code === 0) ok();
      else fail(new Error(stderr.includes('No space left') ? '磁盘空间不足。' : `FFmpeg 未成功完成编码（退出码 ${code ?? '未知'}）。`));
    });
  });
  void exit.catch(() => undefined); // Listener may fail before its waiter attaches.
  return { child, exit };
}

async function pickEncoder(binary: string, signal: AbortSignal): Promise<VideoEncoder> {
  for (const codec of VIDEO_ENCODER_PREFERENCE) {
    signal.throwIfAborted();
    if (codec === 'libx264') return codec;
    try {
      const check = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
      await makeProcess(binary, buildEncoderProbeArgs(codec), check, false).exit;
      return codec;
    } catch { /* continue to software when the hardware probe fails */ }
  }
  return 'libx264';
}

async function freeBytes(dir: string): Promise<number> {
  const disk = await statfs(dir, { bigint: true });
  return Number(disk.bavail * disk.bsize);
}

async function deliverSafely(partial: string, destination: string): Promise<void> {
  // The user chose a destination. Never overwrite other work if a file appeared after the dialog.
  try { await link(partial, destination); }
  catch (error) {
    if (['EPERM', 'ENOSYS', 'EXDEV', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      await copyFile(partial, destination, fsConstants.COPYFILE_EXCL);
    } else throw error;
  }
}

export function createExportService(deps: ExportDeps) {
  let job: Job | undefined;
  let choosing = false;
  let state: ExportStatus = { phase: 'idle', progress: 0 };
  let lastOut: string | undefined;

  function bumpTimeout(work: Job): void {
    clearTimeout(work.timeout);
    work.timeout = setTimeout(() => work.renderFailed?.(new Error('离屏渲染窗口没有按时响应。')), 24_000);
  }
  function stop(work: Job): void {
    work.abort.abort();
    work.renderFailed?.(new Error('导出已取消。'));
    if (work.worker && !work.worker.isDestroyed()) work.worker.destroy();
  }
  function owns(sender: WebContents): boolean {
    return job?.worker !== undefined && !job.worker.isDestroyed() && sender.id === job.worker.webContents.id;
  }
  function current(sender: WebContents): Job {
    if (!job || !owns(sender)) throw new Error('Only the job worker can send export frames');
    job.abort.signal.throwIfAborted();
    return job;
  }

  async function render(work: Job): Promise<void> {
    const worker = new BrowserWindow({
      show: false, webPreferences: { ...deps.webPrefs(), backgroundThrottling: false },
    });
    work.worker = worker;
    let completed = false;
    const wait = new Promise<void>((ok, fail) => {
      work.renderComplete = () => { completed = true; ok(); };
      work.renderFailed = fail;
    });
    worker.once('closed', () => { if (!completed) work.renderFailed?.(new Error('离屏窗口已关闭。')); });
    worker.webContents.once('render-process-gone', () => work.renderFailed?.(new Error('离屏渲染未完成。')));
    bumpTimeout(work);
    void worker.loadURL(`${deps.entryUrl}${EXPORT_WORKER_HASH}`).catch(() => work.renderFailed?.(new Error('无法打开离屏渲染窗口。')));
    try {
      await Promise.race([wait, work.encoder!.exit.then(() => { throw new Error('编码器提前退出。'); })]);
      work.encoder?.child.stdin?.end();
      await work.encoder?.exit;
    } finally {
      clearTimeout(work.timeout);
      if (!worker.isDestroyed()) worker.destroy();
      work.worker = undefined;
    }
  }

  async function run(work: Job, projectId: string, snapshot: ProjectModel, destination: string): Promise<void> {
    const signal = work.abort.signal;
    let result: ExportStatus | undefined;
    try {
      const folder = dirname(destination);
      const expected = estimateExportBytes(work.options, work.plan);
      if ((await freeBytes(folder)) < expected.file + expected.scratch) throw new Error('目标位置空间不足。请缩短视频、降低分辨率，或选择另一个磁盘。');
      signal.throwIfAborted();
      const found = await loadProjectPreview(projectId, deps.resolveMedia, snapshot.style.keystroke.enabled);
      if (!found.ok) throw new Error(found.message);
      work.temp = await mkdtemp(join(folder, '.focuscast-export-'));
      const out = join(work.temp, work.options.format === 'mp4' ? 'finished.mp4' : 'finished.gif');
      const intermediate = join(work.temp, 'frames.mkv');
      const binary = await deps.ffmpegPath();
      const plan = work.plan;
      let args: string[];
      let softwareArgs: string[] | undefined;
      if (work.options.format === 'mp4') {
        const audio: AudioInput[] = [];
        if (!snapshot.audio.systemMuted && snapshot.audio.systemVolume > 0) {
          const path = await deps.resolveMedia(projectId, 'audioSystem');
          if (path) audio.push({ path, volume: snapshot.audio.systemVolume });
        }
        if (!snapshot.audio.micMuted && snapshot.audio.micVolume > 0) {
          const path = await deps.resolveMedia(projectId, 'audioMic');
          if (path) audio.push({ path, volume: snapshot.audio.micVolume });
        }
        const clicks = join(work.temp, 'clicks.wav');
        const includeClicks = await synthesizeClickTrack(clicks, snapshot, found.source.events, plan.time, signal);
        const filter = join(work.temp, 'mix.txt');
        await writeFile(filter, mixFilter(plan.time.pieces(), snapshot.duration, audio, includeClicks, work.options.muteSpeed));
        const encoder = await pickEncoder(binary, signal);
        const common = { audio, filter, ...(includeClicks ? { clicks } : {}) };
        args = makeRawArgs(plan, work.options, out, { encoder, ...common });
        if (encoder !== 'libx264') softwareArgs = makeRawArgs(plan, work.options, out, { encoder: 'libx264', ...common });
      } else args = makeRawArgs(plan, work.options, intermediate);
      signal.throwIfAborted();
      const chosenBackground = snapshot.style.background;
      const backgroundImage = chosenBackground.type === 'image' ? await deps.background(projectId, chosenBackground.path) : null;
      work.payload = { snapshot, source: found.source, shortEdge: plan.shortEdge, fps: plan.fps, ...(backgroundImage ? { backgroundImage } : {}),
        width: plan.width, height: plan.height, frames: plan.frames };
      work.started = Date.now();
      work.encoder = makeProcess(binary, args, signal, true);
      state = { phase: 'rendering', progress: 0 };
      try {
        await render(work);
      } catch (cause) {
        if (!softwareArgs || signal.aborted) throw cause;
        work.encoder.child.kill('SIGKILL');
        await work.encoder.exit.catch(() => undefined);
        await rm(out, { force: true });
        work.count = 0;
        work.started = Date.now();
        work.encoder = makeProcess(binary, softwareArgs, signal, true);
        state = { phase: 'rendering', progress: 0, message: '硬件编码未完成，改用软件编码。' };
        await render(work);
      }
      if (work.options.format === 'gif') {
        const commands = gifArgs(work.options.width, intermediate, join(work.temp, 'palette.png'), out);
        state = { phase: 'encoding', progress: 0.83, message: '正在为 GIF 生成调色板。' };
        await makeProcess(binary, commands.palette, signal, false).exit;
        state = { phase: 'encoding', progress: 0.91, message: '正在编码 GIF。' };
        await makeProcess(binary, commands.encode, signal, false).exit;
      }
      signal.throwIfAborted();
      const file = await stat(out);
      if (!file.isFile() || !file.size) throw new Error('编码结果为空。');
      await deliverSafely(out, destination);
      lastOut = destination;
      result = { phase: 'done', progress: 1, bytes: file.size, path: destination };
    } catch (error) {
      if (signal.aborted) result = { phase: 'cancelled', progress: 0 };
      else {
        deps.onExportError?.(error);
        result = { phase: 'error', progress: 0, message: (error as NodeJS.ErrnoException).code === 'EEXIST'
          ? '文件已经存在。请选择新的文件名。' : error instanceof Error ? error.message : '导出未完成。' };
      }
    } finally {
      stop(work);
      await work.encoder?.exit.catch(() => undefined);
      if (work.temp) await rm(work.temp, { recursive: true, force: true }).catch(() => undefined);
      // Only expose a terminal state once a new start can actually be accepted.
      if (job === work) {
        job = undefined;
        if (result) state = result;
      }
    }
  }

  return {
    owns,
    status: () => state,

    async start(sender: WebContents, projectId: string, options: ExportOptions): Promise<ExportStatus> {
      if (job || choosing) return state;
      choosing = true;
      try {
        const snapshot = await deps.project(projectId);
        if (!snapshot) throw new Error('请先打开并保存工程。');
        const plan = planExport(snapshot, options);
        const parent = BrowserWindow.fromWebContents(sender);
        const options_ = { title: '导出成片', buttonLabel: '导出', defaultPath: brandExportName(options.format),
          filters: [{ name: options.format.toUpperCase(), extensions: [options.format] }] };
        const dialogResult = parent ? await dialog.showSaveDialog(parent, options_) : await dialog.showSaveDialog(options_);
        if (dialogResult.canceled || !dialogResult.filePath) return state;
        const chosen = dialogResult.filePath;
        const file = extname(chosen).toLowerCase() === `.${options.format}` ? chosen : `${chosen}.${options.format}`;
        if (basename(file) === '') throw new Error('目标文件名无效。');
        if (await access(file).then(() => true, () => false)) throw new Error('该文件已存在，请选择新的文件名。');
        const next: Job = { abort: new AbortController(), options, plan, count: 0, started: 0, writing: false };
        job = next;
        lastOut = undefined;
        state = { phase: 'preparing', progress: 0 };
        next.run = run(next, projectId, snapshot, file);
        return state;
      } catch (error) {
        state = { phase: 'error', progress: 0, message: error instanceof Error ? error.message : '无法导出。' };
        return state;
      } finally { choosing = false; }
    },

    async cancel(): Promise<ExportStatus> {
      if (job) {
        const work = job;
        stop(work);
        await work.run;
      }
      return state;
    },

    async shutdown(): Promise<void> {
      const running = job;
      if (running) { stop(running); await running.run; }
    },

    async openResult(folder: boolean): Promise<void> {
      if (!lastOut || state.phase !== 'done') return;
      if (folder) shell.showItemInFolder(lastOut);
      else await shell.openPath(lastOut);
    },

    init(sender: WebContents): ExportPayload {
      const work = current(sender);
      if (!work.payload) throw new Error('Export job not initialized');
      return work.payload;
    },

    async accept(sender: WebContents, index: number, bytes: Uint8Array): Promise<void> {
      const work = current(sender);
      const p = work.plan;
      if (work.writing || index !== work.count || index >= p.frames || bytes.byteLength !== p.width * p.height * 4) {
        throw new Error('Unexpected export frame');
      }
      const input = work.encoder?.child.stdin;
      if (!input) throw new Error('Missing encoder input');
      work.writing = true;
      bumpTimeout(work);
      try {
        await new Promise<void>((ok, fail) => input.write(bytes, (error) => { if (error) fail(error); else ok(); }));
      } finally { work.writing = false; }
      work.count++;
      const elapsed = (Date.now() - work.started) / 1000;
      const progress = work.count / p.frames;
      state = { phase: 'rendering', progress: progress * (work.options.format === 'gif' ? 0.8 : 0.98),
        ...(elapsed > 0 && { secondsLeft: Math.max(0, elapsed * (1 / progress - 1)) }) };
    },

    complete(sender: WebContents, ok: boolean): void {
      const work = current(sender);
      if (!ok || work.count !== work.plan.frames) work.renderFailed?.(new Error('解码或合成未完成；不保留不完整导出。'));
      else work.renderComplete?.();
    },
  };
}
export type ExportService = ReturnType<typeof createExportService>;
