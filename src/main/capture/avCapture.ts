/**
 * Audio and webcam capture service (task 3.5, Requirements 2.1–2.6, 27.3).
 *
 * Devices are captured in a hidden renderer window (`#/recorder`, see src/ui/recorder/): system
 * audio through getDisplayMedia with Electron's `audio: 'loopback'`, the microphone and the
 * webcam through getUserMedia. The window posts float32 PCM blocks and WebCodecs-encoded video
 * chunks stamped in main-process hr milliseconds; this service maps them to Source_Time with the
 * shared RecordingClock and writes
 *   media/audio_system.wav  stereo float32 48 kHz   (frame index / 48000 == Source_Time)
 *   media/audio_mic.wav     mono float32 48 kHz
 *   media/webcam.mp4        fragmented MP4, PTS == Source_Time (see mp4Webcam.ts)
 *   media/av_capture.json   AvCaptureResult (paths relative to media/)
 *
 * Usage (RecordingController, task 3.7):
 *   await av.prepare(config)  // opens the window, acquires devices; failures are reported, not thrown
 *   clock.start(); av.start(clock, paths)
 *   clock.pause(); av.pause()   /   clock.resume(); av.resume()
 *   clock.stop(); const result = await av.stop()
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BrowserWindow,
  type DesktopCapturerSource,
  type Session,
  type WebContents,
  type WebPreferences,
} from 'electron';
import {
  RECORDER_ROUTE_HASH,
  type AvAudioKey,
  type AvCaptureConfig,
  type AvCaptureResult,
  type AvPreparedTrack,
  type AvRecorderCommand,
  type AvRecorderMessage,
  type AvTrackKey,
  type AvTrackResult,
} from '../../shared/avCapture';
import type { RecordingClock } from '../recording/clock';
import { createGapTracker, type GapTracker } from './avGaps';
import { createMp4WebcamWriter, type Mp4WebcamWriter } from './mp4Webcam';
import { createWavFileWriter, type WavFileWriter } from './wav';
import { createAlignState, finalPadding, isQuietBlock, planBlock, type AlignState } from './wavAlign';

export interface AvCaptureDeps {
  readonly entryUrl: string;
  readonly webPreferences: () => WebPreferences;
  /** Session whose display-media requests are answered (system-audio loopback). */
  readonly session: Session;
  /** The video source handed to getDisplayMedia; its video track is dropped right away. */
  readonly getScreenSource: () => Promise<DesktopCapturerSource | undefined>;
  /** Raw hr clock; must be the same source as the RecordingClock's. */
  readonly hrNow?: () => bigint;
  readonly log?: (message: string, ...details: unknown[]) => void;
  /** Show the recorder window (debugging). */
  readonly showWindow?: boolean;
}

export interface AvCapturePaths {
  readonly mediaDir: string;
  readonly audioSystem: string;
  readonly audioMic: string;
  readonly webcam: string;
}

export interface AvPrepareResult {
  readonly tracks: readonly AvPreparedTrack[];
  readonly warnings: readonly string[];
  readonly failures: readonly { readonly key: AvTrackKey; readonly reason: string }[];
}

export interface AvCaptureService {
  /** Opens the hidden window and acquires the configured devices. Replaces a previous preparation. */
  prepare(config: AvCaptureConfig): Promise<AvPrepareResult>;
  /** Starts writing. Call right after `clock.start()`. */
  start(clock: RecordingClock, paths: AvCapturePaths): void;
  pause(): void;
  resume(): void;
  /** Flushes, pads every audio track to the clock duration, writes av_capture.json, closes the window. */
  stop(): Promise<AvCaptureResult>;
  /** Closes the window without writing anything further. */
  dispose(): void;

  // IPC endpoints (only the recorder window may call them)
  isRecorder(contents: WebContents): boolean;
  nextCommand(contents: WebContents): Promise<AvRecorderCommand>;
  clockPingMs(): number;
  post(contents: WebContents, message: AvRecorderMessage): void;

  /** Dev probe: sends a probe command and resolves with the scheduled beep times (probeBeeps only). */
  probe(command: Extract<AvRecorderCommand, { type: 'probeBeeps' | 'probeDisconnect' | 'probeReconnect' }>): Promise<readonly number[] | void>;
}

const PREPARE_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 5_000;
const BLOCK_FRAMES = 128;

/** Main hr ms (float) → raw hr ns. */
export function hrMsToNs(hrMs: number): bigint {
  return BigInt(Math.round(hrMs * 1e6));
}

/** Reinterprets little-endian float32 bytes, copying only when misaligned. */
export function bytesToFloat32(bytes: Uint8Array): Float32Array {
  if (bytes.byteOffset % 4 === 0) return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return new Float32Array(bytes.slice().buffer);
}

interface AudioSink {
  readonly key: AvAudioKey;
  readonly label: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly writer: WavFileWriter;
  readonly state: AlignState;
  readonly corrections: { atSec: number; deltaFrames: number }[];
  formatWarned: boolean;
}

interface WebcamSink {
  readonly track: AvPreparedTrack;
  readonly writer: Mp4WebcamWriter;
}

interface Session_ {
  readonly clock: RecordingClock;
  readonly paths: AvCapturePaths;
  readonly audio: Map<AvAudioKey, AudioSink>;
  webcam: WebcamSink | null;
  readonly gaps: GapTracker;
  readonly warnings: string[];
}

export function createAvCapture(deps: AvCaptureDeps): AvCaptureService {
  const hrNow = deps.hrNow ?? (() => process.hrtime.bigint());
  const log = deps.log ?? ((m: string, ...d: unknown[]) => console.info(`[av] ${m}`, ...d));

  let win: BrowserWindow | null = null;
  let prepared: AvPrepareResult | null = null;
  let rec: Session_ | null = null;
  const queue: AvRecorderCommand[] = [];
  let pollWaiter: ((c: AvRecorderCommand) => void) | null = null;
  const messageWaiters: Array<{ type: AvRecorderMessage['type']; resolve: (m: AvRecorderMessage) => void }> = [];

  deps.session.setDisplayMediaRequestHandler((request, callback) => {
    const frame = request.frame;
    const main = win && !win.isDestroyed() ? win.webContents.mainFrame : null;
    const fromRecorder = !!frame && !!main && frame.processId === main.processId && frame.routingId === main.routingId;
    if (!fromRecorder) {
      log('denied a display-media request that did not come from the recorder window');
      callback({});
      return;
    }
    deps.getScreenSource().then(
      (source) => callback(source ? { video: source, audio: 'loopback' } : {}),
      (error: unknown) => {
        log('screen source lookup failed', error);
        callback({});
      },
    );
  });

  const send = (command: AvRecorderCommand): void => {
    if (pollWaiter) {
      const w = pollWaiter;
      pollWaiter = null;
      w(command);
    } else {
      queue.push(command);
    }
  };

  const waitFor = <T extends AvRecorderMessage['type']>(type: T, timeoutMs: number): Promise<Extract<AvRecorderMessage, { type: T }> | null> =>
    new Promise((resolve) => {
      const entry = {
        type,
        resolve: (m: AvRecorderMessage) => {
          clearTimeout(timer);
          resolve(m as Extract<AvRecorderMessage, { type: T }>);
        },
      };
      const timer = setTimeout(() => {
        const i = messageWaiters.indexOf(entry);
        if (i >= 0) messageWaiters.splice(i, 1);
        resolve(null);
      }, timeoutMs);
      messageWaiters.push(entry);
    });

  const closeWindow = (): void => {
    queue.length = 0;
    pollWaiter = null;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  };

  const openWindow = (): BrowserWindow => {
    const w = new BrowserWindow({
      show: deps.showWindow ?? false,
      width: 480,
      height: 320,
      skipTaskbar: true,
      title: 'FocusCast recorder',
      backgroundColor: '#0B0B0F',
      webPreferences: { ...deps.webPreferences(), backgroundThrottling: false },
    });
    w.on('closed', () => {
      if (win === w) {
        win = null;
        pollWaiter = null;
        if (rec) rec.warnings.push('录制窗口意外关闭，音频和摄像头轨道已提前结束');
      }
    });
    w.webContents.on('render-process-gone', (_e, details) => {
      log('recorder renderer gone', details.reason);
      rec?.warnings.push(`录制进程退出（${details.reason}）`);
    });
    w.webContents.once('did-finish-load', () => {
      // The user asked to start a recording with enabled media tracks. Propagate that
      // activation to this app-owned window for the platform display-media request.
      void w.webContents.executeJavaScript("window.dispatchEvent(new Event('focuscast:prepare-recorder'))", true)
        .catch(() => log('recorder activation failed'));
    });
    void w.loadURL(`${deps.entryUrl}${RECORDER_ROUTE_HASH}`).catch((error: unknown) => log('recorder window failed to load', error));
    return w;
  };

  const sourceAt = (hrMs: number): number | null => (rec ? rec.clock.toSourceTime(hrMsToNs(hrMs)) : null);

  const onAudio = (m: Extract<AvRecorderMessage, { type: 'audio' }>): void => {
    const sink = rec?.audio.get(m.key);
    if (!rec || !sink) return;
    if (m.sampleRate !== sink.sampleRate || m.channels !== sink.channels) {
      if (!sink.formatWarned) {
        sink.formatWarned = true;
        rec.warnings.push(`${m.key}: 收到格式不符的音频（${m.sampleRate} Hz × ${m.channels}），已丢弃`);
      }
      return;
    }
    const samples = bytesToFloat32(m.data);
    const ch = sink.channels;
    const frames = samples.length / ch;
    let runStart = -1; // sample index where the current contiguous run starts
    let runEnd = -1;
    const flush = () => {
      if (runStart >= 0 && runEnd > runStart) sink.writer.write(samples.subarray(runStart, runEnd));
      runStart = runEnd = -1;
    };
    for (let b = 0; b < frames; b += BLOCK_FRAMES) {
      const n = Math.min(BLOCK_FRAMES, frames - b);
      const src = sourceAt(m.hrMs + (b / sink.sampleRate) * 1000);
      if (src === null) {
        flush();
        continue;
      }
      const block = samples.subarray(b * ch, (b + n) * ch);
      const plan = planBlock(sink.state, { sourceSec: src, frames: n, quiet: isQuietBlock(block) }, sink.sampleRate);
      if (plan.pad > 0 || plan.skip > 0) {
        flush();
        if (plan.pad > 0) sink.writer.writeSilence(plan.pad);
      }
      if (plan.correction) {
        sink.corrections.push(plan.correction);
        log(`${m.key}: drift correction ${plan.correction.deltaFrames} frames at ${plan.correction.atSec.toFixed(3)} s`);
      }
      const from = (b + plan.skip) * ch;
      const to = (b + n) * ch;
      if (to > from) {
        if (runStart < 0) runStart = from;
        runEnd = to;
      }
    }
    flush();
  };

  const onVideo = (m: Extract<AvRecorderMessage, { type: 'video' }>): void => {
    if (!rec?.webcam) return;
    rec.webcam.writer.add({
      sourceSec: m.lead ? 0 : sourceAt(m.hrMs),
      keyframe: m.keyframe,
      lead: m.lead,
      black: m.black,
      data: m.data,
      ...(m.decoderConfig ? { decoderConfig: m.decoderConfig } : {}),
    });
  };

  const onTrackState = (m: Extract<AvRecorderMessage, { type: 'trackState' }>): void => {
    log(`${m.key} ${m.state}${m.reason ? ` (${m.reason})` : ''}`);
    if (!rec) return;
    const at = sourceAt(m.hrMs) ?? rec.clock.now();
    if (m.state === 'lost') rec.gaps.lost(m.key, at);
    else rec.gaps.restored(m.key, at);
  };

  const isRecorder = (contents: WebContents): boolean =>
    !!win && !win.isDestroyed() && win.webContents.id === contents.id;

  return {
    async prepare(config) {
      if (rec) throw new Error('Cannot prepare while recording');
      closeWindow();
      prepared = null;
      win = openWindow();
      send({ type: 'prepare', config });
      const reply = await waitFor('prepared', PREPARE_TIMEOUT_MS);
      if (!reply) {
        closeWindow();
        return { tracks: [], warnings: ['音频和摄像头设备在 20 秒内没有就绪'], failures: [] };
      }
      prepared = { tracks: reply.tracks, warnings: reply.warnings, failures: reply.failures };
      return prepared;
    },

    start(clock, paths) {
      if (!prepared || !win) throw new Error('AvCapture.start() before prepare()');
      if (rec) throw new Error('AvCapture already started');
      const audio = new Map<AvAudioKey, AudioSink>();
      let webcam: WebcamSink | null = null;
      for (const t of prepared.tracks) {
        if (t.key === 'webcam') {
          webcam = { track: t, writer: createMp4WebcamWriter(paths.webcam, Math.round(1e6 / (t.fps ?? 30))) };
        } else {
          const sampleRate = t.sampleRate ?? 48_000;
          const channels = t.channels ?? (t.key === 'audioSystem' ? 2 : 1);
          audio.set(t.key, {
            key: t.key,
            label: t.label,
            sampleRate,
            channels,
            writer: createWavFileWriter(t.key === 'audioSystem' ? paths.audioSystem : paths.audioMic, { sampleRate, channels }),
            state: createAlignState(),
            corrections: [],
            formatWarned: false,
          });
        }
      }
      rec = { clock, paths, audio, webcam, gaps: createGapTracker(), warnings: [...prepared.warnings] };
      send({ type: 'start' });
    },

    pause() {
      if (rec) send({ type: 'pause' });
    },
    resume() {
      if (rec) send({ type: 'resume' });
    },

    async stop() {
      const r = rec;
      if (!r) throw new Error('AvCapture.stop() before start()');
      if (win) {
        send({ type: 'stop' });
        const ok = await waitFor('stopped', STOP_TIMEOUT_MS);
        if (!ok) r.warnings.push('录制窗口没有在 5 秒内结束，最后一小段音频或画面可能缺失');
      }
      if (r.clock.isRunning()) log('stop() called while the clock is still running; using its current time');
      const duration = r.clock.now();
      const gaps = r.gaps.finish(duration);
      const tracks: AvTrackResult[] = [];

      for (const sink of r.audio.values()) {
        const pad = finalPadding(sink.state, duration, sink.sampleRate);
        if (pad > 0) sink.writer.writeSilence(pad);
        else if (pad < 0) sink.writer.truncate(sink.writer.frames + pad);
        sink.writer.close();
        tracks.push({
          key: sink.key,
          path: sink.key === 'audioSystem' ? r.paths.audioSystem : r.paths.audioMic,
          label: sink.label,
          sampleRate: sink.sampleRate,
          channels: sink.channels,
          durationSec: sink.writer.frames / sink.sampleRate,
          gaps: gaps.get(sink.key) ?? [],
          corrections: sink.corrections,
        });
      }
      if (r.webcam) {
        const w = r.webcam.writer;
        const { durationSec } = w.finalize();
        const span = w.firstSec !== null && w.lastSec !== null ? w.lastSec - w.firstSec : 0;
        const size = w.size;
        if (w.cameraFrames === 0) r.warnings.push('摄像头没有产生任何画面');
        tracks.push({
          key: 'webcam',
          path: r.paths.webcam,
          label: r.webcam.track.label,
          ...(size ? { width: size.width, height: size.height } : {}),
          fps: r.webcam.track.fps ?? 30,
          ...(span > 0 ? { measuredFps: (w.cameraFrames - 1) / span } : {}),
          ...(w.codec ? { codec: w.codec } : {}),
          durationSec,
          gaps: gaps.get('webcam') ?? [],
        });
      }

      const result: AvCaptureResult = { formatVersion: 1, durationSec: duration, tracks, warnings: r.warnings };
      const onDisk: AvCaptureResult = {
        ...result,
        tracks: tracks.map((t) => ({ ...t, path: path.relative(r.paths.mediaDir, t.path).split(path.sep).join('/') })),
      };
      fs.writeFileSync(path.join(r.paths.mediaDir, 'av_capture.json'), `${JSON.stringify(onDisk, null, 2)}\n`);
      rec = null;
      prepared = null;
      closeWindow();
      return result;
    },

    dispose() {
      if (rec) {
        for (const s of rec.audio.values()) s.writer.close();
        rec.webcam?.writer.finalize();
        rec = null;
      }
      prepared = null;
      closeWindow();
    },

    isRecorder,

    nextCommand(contents) {
      if (!isRecorder(contents)) return Promise.reject(new Error('Only the recorder window may poll commands'));
      const next = queue.shift();
      if (next) return Promise.resolve(next);
      return new Promise((resolve) => {
        pollWaiter = resolve;
      });
    },

    clockPingMs() {
      return Number(hrNow()) / 1e6;
    },

    post(contents, message) {
      if (!isRecorder(contents)) throw new Error('Only the recorder window may post capture data');
      switch (message.type) {
        case 'audio':
          onAudio(message);
          break;
        case 'video':
          onVideo(message);
          break;
        case 'trackState':
          onTrackState(message);
          break;
        case 'error':
          log('recorder error', message.message);
          rec?.warnings.push(message.message);
          break;
        default:
          break;
      }
      for (let i = 0; i < messageWaiters.length; i++) {
        const w = messageWaiters[i];
        if (w && w.type === message.type) {
          messageWaiters.splice(i, 1);
          w.resolve(message);
          break;
        }
      }
    },

    async probe(command) {
      send(command);
      if (command.type === 'probeBeeps') {
        const reply = await waitFor('probeBeepsScheduled', 5000);
        return reply?.atHrMs ?? [];
      }
    },
  };
}
