/**
 * Recording lifecycle (Kiro 3.7). Main owns sources/processes, project directories and the clock.
 * All state changes are serialized; device shutdown proceeds independently for each track.
 */
import { randomUUID } from 'node:crypto';
import { generateAutoZoom } from '../../domain/autoZoom';
import { createDefaultProject, MAX_MANUAL_MARKERS, type ManualMarker, type ProjectModel, type Style } from '../../domain/model';
import type { PrivacySettingsKind } from '../../shared/avCapture';
import type { DiagnosticKind } from '../security/diagnostics';
import type { AvTrackKey } from '../../shared/avCapture';
import type { RecordingCommand, RecordingPhase, RecordingRequest, RecordingStatus } from '../../shared/recording';
import type { ProjectOpenSuccess } from '../../shared/project';
import type { AvCaptureService } from '../capture/avCapture';
import type { ScreenCapture, ScreenSource, StartResult } from '../capture/screenCapture';
import { createEventLogHeader, parseEventLog, serializeLogLine } from '../input/eventLog';
import type { InputHookCapture, InputHookOptions, InputHookService } from '../input/hook';
import type { PreparedProject, ProjectStore } from '../project/store';
import { createRecordingClock, type RecordingClock } from './clock';

const WARN_BYTES = 2_000_000_000;
const STOP_BYTES = 500_000_000;
const CHECK_MS = 4000;

interface ResolvedSource { readonly source: ScreenSource; readonly title: string }

export interface RecordingControllerDeps {
  readonly store: Pick<ProjectStore, 'create' | 'finalize' | 'discard'>;
  readonly defaultStyle?: () => Promise<Style | undefined>;
  readonly report?: (kind: DiagnosticKind, error?: unknown) => void;
  readonly resolve: (request: RecordingRequest) => Promise<ResolvedSource>;
  readonly freeSpace: () => Promise<number>;
  readonly screen: (clock: RecordingClock, onEnd: (message: string) => void) => Promise<ScreenCapture>;
  readonly input: (options: InputHookOptions) => InputHookService;
  readonly av: Pick<AvCaptureService, 'prepare' | 'start' | 'pause' | 'resume' | 'stop' | 'dispose'>;
  readonly writeLog: (file: string, contents: string) => Promise<unknown>;
  readonly readLog: (file: string) => Promise<string>;
  /** Optional durable journal, separate from mouse/keyboard events and not used for zoom generation. */
  readonly journalMarker?: (project: PreparedProject, marker: ManualMarker) => Promise<void>;
  readonly clock?: () => RecordingClock;
  readonly now?: () => number;
}

export interface RecordingController {
  status(): RecordingStatus;
  start(request: RecordingRequest): Promise<RecordingStatus>;
  command(action: RecordingCommand): Promise<RecordingStatus>;
  /** Stop gracefully on app quit. No new recording may begin during shutdown. */
  shutdown(): Promise<void>;
}

interface Run {
  readonly id: number;
  readonly request: RecordingRequest;
  readonly source: ResolvedSource;
  readonly deadline: number;
  readonly warnings: string[];
  readonly markers: ManualMarker[];
  saving?: ProjectModel;
  preparation?: PreparedProject;
  style?: Style;
  privacy?: PrivacySettingsKind[];
  capture?: ScreenCapture;
  started?: StartResult;
  clock?: RecordingClock;
  input?: InputHookService;
  avStarted?: boolean;
  avPrepared?: boolean;
  cancelled?: boolean;
}

function brief(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createRecordingController(deps: RecordingControllerDeps): RecordingController {
  const now = deps.now ?? (() => Date.now());
  let phase: RecordingPhase = 'idle';
  let run: Run | undefined;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let diskTimer: ReturnType<typeof setInterval> | undefined;
  let finish: ProjectOpenSuccess | undefined;
  let notice: string | undefined;
  let shuttingDown = false;
  let queue: Promise<unknown> = Promise.resolve();

  function invoke<T>(op: () => Promise<T>): Promise<T> {
    const work = queue.then(op, op);
    queue = work.catch(() => undefined);
    return work;
  }

  function clearTimers(): void {
    clearTimeout(timer);
    clearInterval(diskTimer);
    timer = undefined;
    diskTimer = undefined;
  }

  function status(): RecordingStatus {
    return {
      phase, duration: run?.clock?.now() ?? 0,
      remaining: phase === 'countdown' && run ? Math.max(0, Math.ceil((run.deadline - now()) / 1000)) : 0,
      warnings: [...(run?.warnings ?? [])],
      ...(run?.privacy?.length ? { permissions: [...run.privacy] } : {}),
      ...(notice ? { problem: notice } : {}),
      ...(run ? { markerCount: run.markers.length, sessionId: run.id } : {}),
      ...(phase === 'error' && run?.saving ? { canRetrySave: true } : {}),
      ...(finish ? { project: finish } : {}),
    };
  }

  const fault = (problem: string) => {
    clearTimers();
    phase = 'error';
    notice = problem;
    deps.report?.('capture_runtime_failed');
  };

  function reset(): void {
    clearTimers();
    run = undefined;
    finish = undefined;
    notice = undefined;
    phase = 'idle';
  }

  function logCapture(job: Run): InputHookCapture {
    const rect = job.started?.captureRect;
    if (!rect) throw new Error('无法确定录制来源的物理坐标。');
    const source = job.source.source;
    return source.kind === 'window'
      ? { kind: 'window', hwnd: source.hwnd, initialRect: rect }
      : { kind: source.kind, rect };
  }

  async function end(job: Run, disposition: 'save' | 'discard'): Promise<void> {
    clearTimers();
    phase = 'stopping';
    job.clock?.stop();
    const screen = job.capture && job.started
      ? Promise.resolve().then(() => job.capture!.stop({ concat: disposition === 'save', keepSegments: disposition === 'discard' }))
      : Promise.resolve(undefined);
    const input = job.input ? Promise.resolve().then(() => job.input!.stop()) : Promise.resolve(undefined);
    const av = job.avStarted ? Promise.resolve().then(() => deps.av.stop()) : Promise.resolve(undefined);
    const [video, hook, tracks] = await Promise.allSettled([screen, input, av]);
    if (job.avPrepared || job.avStarted) deps.av.dispose();
    const prepared = job.preparation;
    if (disposition === 'discard') {
      if (prepared) await deps.store.discard(prepared.projectId);
      reset();
      return;
    }
    if (!prepared || !job.started || video.status !== 'fulfilled' || !video.value?.screenPath) {
      fault('未能生成屏幕视频。录制分段保留，不创建空工程。');
      return;
    }
    const result = video.value;
    if (hook.status === 'rejected' || hook.value?.error) job.warnings.push('部分光标记录缺失，仍可预览屏幕视频。');
    if (tracks.status === 'rejected') job.warnings.push('部分音频或摄像头轨未能保存。');
    const savedTracks = tracks.status === 'fulfilled' ? tracks.value : undefined;
    if (savedTracks) {
      job.warnings.push(...savedTracks.warnings);
      for (const track of savedTracks.tracks) {
        if (track.gaps.length) {
          const label = track.key === 'audioSystem' ? '系统声音' : track.key === 'audioMic' ? '麦克风' : '摄像头';
          const times = track.gaps.slice(0, 12).map((g) => `${g.start.toFixed(2)}–${g.end.toFixed(2)} 秒`).join('、');
          job.warnings.push(`${label}掉线：${times}${track.gaps.length > 12 ? '等' : ''}（原始录制时间；完整明细见本地 av_capture.json）。`);
          deps.report?.('capture_device_lost', 'detached');
        }
      }
    }
    const raw = await deps.readLog(prepared.paths.events).catch(async () => {
      const header = serializeLogLine(createEventLogHeader(logCapture(job), 1, false)) + '\n';
      await deps.writeLog(prepared.paths.events, header);
      return header;
    });
    const media = { screen: prepared.refs.screen };
    for (const t of savedTracks?.tracks ?? []) {
      // Only attach successfully finalized optional tracks; Never pass through an arbitrary path.
      const key: AvTrackKey = t.key;
      Object.assign(media, { [key]: prepared.refs[key] });
    }
    const model = createDefaultProject({
      media, sourceFrame: { width: result.manifest.width, height: result.manifest.height },
      inputLogRef: prepared.refs.events, duration: Math.max(1 / job.request.fps, job.clock?.now() ?? 0), style: job.style,
    });
    const clicks = parseEventLog(raw).events.flatMap((event) => event.type === 'down' && event.button === 'left'
      ? [{ t: event.t, x: event.x, y: event.y, outside: event.outside }] : []);
    model.zoomSegments = generateAutoZoom(clicks, model.style.autoZoom, model.duration);
    if (job.markers.length) model.manualMarkers = job.markers.map((marker) => ({
      ...marker, t: Math.min(marker.t, model.duration),
    }));
    job.saving = model;
    await finalize(job);
  }

  async function finalize(job: Run): Promise<void> {
    const { preparation, saving } = job;
    if (!preparation || !saving) return;
    phase = 'stopping';
    notice = undefined;
    const saved = await deps.store.finalize(preparation.projectId, saving).catch(() => undefined);
    if (!saved?.ok) {
      fault('工程没有保存成功。素材和本次标记仍在，可重试保存。');
      return;
    }
    job.saving = undefined;
    phase = 'saved';
    finish = { ok: true, projectId: preparation.projectId, dir: preparation.dir, project: saving };
  }

  async function addMarker(job: Run | undefined, at: bigint | undefined): Promise<RecordingStatus> {
    if (!job || run !== job || phase !== 'recording' || !job.clock || !job.preparation || at === undefined) return status();
    const time = job.clock.toSourceTime(at);
    // A pause/stop may have won the queue between receiving this gesture and handling it.
    if (time === null) return status();
    if (job.markers.length >= MAX_MANUAL_MARKERS) {
      if (!job.warnings.includes('人工标记数量已达上限。')) job.warnings.push('人工标记数量已达上限。');
      return status();
    }
    const marker: ManualMarker = { id: 'cue-' + randomUUID(), t: Math.round(time * 1000) / 1000,
      label: '标记 ' + String(job.markers.length + 1).padStart(2, '0') };
    job.markers.push(marker);
    try {
      await deps.journalMarker?.(job.preparation, marker);
    } catch {
      const message = '标记的断录恢复记录未能写入；本次停止保存时仍会保留标记。';
      if (!job.warnings.includes(message)) job.warnings.push(message);
    }
    return status();
  }

  function checkDisk(job: Run): void {
    if (run !== job || !['recording', 'paused'].includes(phase)) return;
    void deps.freeSpace().then((remaining) => {
      if (run !== job || !['recording', 'paused'].includes(phase) || remaining >= STOP_BYTES) return;
      void invoke(async () => {
        if (run !== job || !['recording', 'paused'].includes(phase)) return;
        job.warnings.push('剩余空间低于 500 MB，已自动停止并尝试保存。');
        await end(job, 'save');
      }).catch(() => fault('剩余空间不足，保存未完成。已保留现有分段。'));
    }, () => undefined);
  }

  async function begin(job: Run): Promise<void> {
    if (run !== job || job.cancelled || shuttingDown) return;
    phase = 'preparing';
    try {
      const { request } = job;
      const wantsAv = request.av.systemAudio || request.av.mic.enabled || request.av.webcam.enabled;
      if (wantsAv) {
        const av = await deps.av.prepare(request.av);
        job.avPrepared = true;
        job.warnings.push(...av.warnings);
        if (av.failures.length) job.warnings.push('无法打开一部分所选音视频设备；屏幕录制继续。');
        const privacy = new Set<PrivacySettingsKind>();
        for (const failure of av.failures) {
          if (failure.reason !== 'permission') continue;
          if (failure.key === 'audioMic') privacy.add('microphone');
          if (failure.key === 'webcam') privacy.add('camera');
        }
        if (privacy.size) {
          job.privacy = [...privacy];
          deps.report?.('capture_device_permission', 'permission');
        }
      }
      if (job.cancelled || shuttingDown) {
        if (job.avPrepared) deps.av.dispose();
        reset();
        return;
      }
      const clock = deps.clock?.() ?? createRecordingClock();
      job.clock = clock;
      const capture = await deps.screen(clock, (message) => {
        if (run !== job) return;
        job.warnings.push(message);
        void invoke(async () => {
          if (run === job && ['recording', 'paused'].includes(phase)) await end(job, 'save');
        }).catch(() => fault('来源关闭后未能保存工程，现有分段保留。'));
      });
      job.capture = capture;
      if (job.cancelled || shuttingDown) {
        if (job.avPrepared) deps.av.dispose();
        reset();
        return;
      }
      job.style = await deps.defaultStyle?.().catch(() => undefined);
      if (run !== job || job.cancelled || shuttingDown) return;
      const prepared = await deps.store.create({ title: job.source.title });
      job.preparation = prepared;
      job.started = await capture.start({ source: job.source.source, fps: request.fps, mediaDir: prepared.paths.mediaDir });
      if (job.cancelled || shuttingDown) {
        await end(job, 'discard');
        return;
      }
      // FFmpeg has already buffered frames when it acknowledges startup. Backdating the
      // shared clock would insert silence for samples the A/V recorder could never supply.
      clock.start(job.avPrepared ? undefined : job.started.firstFrameHrNs ?? undefined);
      if (job.avPrepared) {
        try {
          deps.av.start(clock, prepared.paths);
          job.avStarted = true;
        } catch {
          deps.av.dispose();
          job.avPrepared = false;
          job.warnings.push('所选音频或摄像头未能启动。屏幕录制继续。');
        }
      }
      job.input = deps.input({
        capture: logCapture(job), clock, dpiScale: 1, outPath: prepared.paths.events, recordKeyboard: request.keyboard,
      });
      try {
        await job.input.start();
      } catch {
        job.warnings.push('输入钩子未能启动，视频会保存，但不会自动生成鼠标跟随。');
      }
      if (job.cancelled) {
        await end(job, 'discard');
        return;
      }
      phase = 'recording';
      diskTimer = setInterval(() => checkDisk(job), CHECK_MS);
      diskTimer.unref?.();
    } catch (error) {
      deps.report?.('capture_setup_failed', error);
      if (job.started && !job.cancelled && !shuttingDown) {
        job.warnings.push('录制启动时部分组件失败，尝试保留已录画面。');
        await end(job, 'save').catch(() => fault('部分组件失败，现有录制素材已保留。'));
      } else {
        if (job.preparation) await end(job, 'discard').catch(() => undefined);
        else if (job.avPrepared) deps.av.dispose();
        if (!job.cancelled && !shuttingDown) fault(`录制无法开始：${brief(error)}`);
        else reset();
      }
    }
  }

  async function schedule(request: RecordingRequest): Promise<void> {
    if (shuttingDown || run?.saving || !['idle', 'saved', 'error'].includes(phase)) return;
    reset();
    try {
      const source = await deps.resolve(request);
      const free = await deps.freeSpace();
      if (free < STOP_BYTES) {
        fault('可用空间不足 500 MB，未开始录制。');
        return;
      }
      const warnings = free < WARN_BYTES ? ['可用空间不足 2 GB；仍可取消倒计时。'] : [];
      const job: Run = { id: ++generation, request, source, deadline: now() + request.countdown * 1000, warnings, markers: [] };
      run = job;
      phase = 'countdown';
      timer = setTimeout(() => {
        void invoke(() => begin(job)).catch(() => fault('录制启动失败。'));
      }, request.countdown * 1000);
    } catch (error) {
      fault(brief(error));
    }
  }

  return {
    status,
    start: (request) => invoke(async () => { await schedule(request); return status(); }),
    command(action) {
      if (action === 'mark') {
        const job = run;
        const at = phase === 'recording' ? job?.clock?.hrNow() : undefined;
        return invoke(() => addMarker(job, at));
      }
      if (action === 'cancel' && run && (phase === 'countdown' || phase === 'preparing')) {
        run.cancelled = true;
        if (phase === 'countdown') reset();
        return Promise.resolve(status());
      }
      return invoke(async () => {
        const job = run;
        try {
          if (action === 'clear' && ['saved', 'error'].includes(phase)) reset();
          else if (action === 'retry-save' && phase === 'error' && job?.saving) await finalize(job);
          else if (job && job.clock && job.capture && ['recording', 'paused'].includes(phase)) {
            if (action === 'pause' && phase === 'recording') {
              job.clock.pause();
              if (job.avStarted) deps.av.pause();
              await job.capture.pause();
              phase = 'paused';
            } else if (action === 'resume' && phase === 'paused') {
              const first = await job.capture.resume();
              job.clock.resume(job.avStarted ? undefined : first ?? undefined);
              if (job.avStarted) deps.av.resume();
              phase = 'recording';
            } else if (action === 'stop') await end(job, 'save');
            else if (action === 'discard' || action === 'restart') {
              await end(job, 'discard');
              if (action === 'restart') await schedule(job.request);
            }
          }
        } catch {
          fault('录制操作失败。没有删除已生成的素材。');
        }
        return status();
      });
    },
    shutdown: async () => {
      shuttingDown = true;
      if (phase === 'countdown') reset();
      await invoke(async () => {
        if (run && ['recording', 'paused'].includes(phase)) await end(run, 'save').catch(() => undefined);
      });
    },
  };
}
