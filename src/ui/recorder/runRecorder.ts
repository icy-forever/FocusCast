/**
 * Hidden capture renderer. It accepts commands from the main process only, and never writes files
 * or requests a device which the recording setup did not explicitly enable.
 */
import {
  AV_SAMPLE_RATE, AV_WEBCAM_MIN, type AvCaptureConfig, type AvAudioKey, type AvPreparedTrack,
  type AvRecorderMessage, type AvTrackKey,
} from '../../shared/avCapture';
import { createClockSync } from './clockSync';
import workletUrl from './pcmWorklet?worker&url';

type Phase = 'idle' | 'ready' | 'recording' | 'paused' | 'flushing';
interface Device {
  readonly info: AvPreparedTrack;
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
  close(): Promise<void> | void;
}

const H264 = 'avc1.42002a';
const CHUNK_FRAMES = 2048;
const audioRequests = (config: AvCaptureConfig): readonly AvAudioKey[] => [
  ...(config.systemAudio ? ['audioSystem' as const] : []),
  ...(config.mic.enabled ? ['audioMic' as const] : []),
];

export async function runRecorder(): Promise<void> {
  const sync = createClockSync(() => window.api.invoke('avrec:clockPing'));
  let phase: Phase = 'idle';
  const devices = new Map<AvTrackKey, Device>();
  const pending = new Set<Promise<void>>();
  let stopSync: (() => void) | undefined;
  let stopBlack: number | undefined;
  let encoder: VideoEncoder | undefined;
  let camera: HTMLVideoElement | undefined;
  let videoCallback: number | undefined;
  let videoTimestamp = -1;
  let lastKey = -Infinity;
  let lead = false;

  async function deliver(message: AvRecorderMessage): Promise<void> {
    await window.api.invoke('avrec:post', message);
  }
  function queue(message: AvRecorderMessage): void {
    const sending = deliver(message).catch(() => undefined);
    pending.add(sending);
    void sending.finally(() => pending.delete(sending));
  }
  function report(key: AvTrackKey, state: 'lost' | 'restored', reason?: string): void {
    if (!['recording', 'paused'].includes(phase)) return;
    queue({ type: 'trackState', key, state, hrMs: sync.toMainMs(performance.now()), ...(reason ? { reason } : {}) });
  }
  function observe(key: AvTrackKey, track: MediaStreamTrack): void {
    track.addEventListener('ended', () => report(key, 'lost', '设备已断开'), { once: true });
    track.addEventListener('mute', () => report(key, 'lost', '设备暂停提供数据'));
    track.addEventListener('unmute', () => report(key, 'restored'));
  }

  async function audioDevice(key: AvAudioKey, config: AvCaptureConfig): Promise<Device> {
    const system = key === 'audioSystem';
    const stream = system
      ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      : await navigator.mediaDevices.getUserMedia({
        video: false, audio: config.mic.deviceId ? { deviceId: { exact: config.mic.deviceId } } : true,
      });
    // The desktop stream is only the loopback host; we never sample its picture.
    for (const track of stream.getVideoTracks()) track.stop();
    const track = stream.getAudioTracks()[0];
    if (!track) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error(system ? '系统没有提供回环音轨。' : '没有打开麦克风。');
    }
    const context = new AudioContext({ sampleRate: AV_SAMPLE_RATE });
    try {
      await context.audioWorklet.addModule(workletUrl);
      await context.resume();
      const channels = system ? 2 : 1;
      const processor = new AudioWorkletNode(context, 'pcm-tap', {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: channels,
        channelCountMode: 'explicit', processorOptions: { channels, chunkFrames: CHUNK_FRAMES },
      });
      const muted = context.createGain();
      muted.gain.value = 0;
      context.createMediaStreamSource(stream).connect(processor).connect(muted).connect(context.destination);
      processor.port.onmessage = ({ data }: MessageEvent<{ frame: number; data: Float32Array<ArrayBuffer> }>) => {
        if (phase !== 'recording') return;
        const stamp = context.getOutputTimestamp();
        const sampleTime = data.frame / context.sampleRate;
        const rendererMs = stamp.contextTime && stamp.performanceTime
          ? stamp.performanceTime + 1000 * (sampleTime - stamp.contextTime)
          : performance.now() + 1000 * (sampleTime - context.currentTime);
        queue({ type: 'audio', key, sampleRate: context.sampleRate, channels,
          hrMs: sync.toMainMs(rendererMs), data: new Uint8Array(data.data.buffer) });
      };
      observe(key, track);
      return {
        stream, track, info: { key, label: track.label || (system ? '系统声音' : '麦克风'), sampleRate: context.sampleRate, channels },
        async close() {
          processor.port.onmessage = null;
          processor.disconnect();
          muted.disconnect();
          await context.close().catch(() => undefined);
        },
      };
    } catch (error) {
      track.stop();
      await context.close().catch(() => undefined);
      throw error;
    }
  }

  function cameraOutput(chunk: EncodedVideoChunk, metadata: EncodedVideoChunkMetadata | undefined, width: number, height: number): void {
    if (phase === 'idle' || phase === 'ready') return;
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const c = metadata?.decoderConfig;
    const raw = c?.description;
    const bytes = raw === undefined ? undefined : ArrayBuffer.isView(raw)
      ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice() : new Uint8Array(raw).slice();
    const black = marks.get(chunk.timestamp) ?? { lead: false, black: false };
    marks.delete(chunk.timestamp);
    queue({
      type: 'video', keyframe: chunk.type === 'key', lead: black.lead, black: black.black,
      hrMs: sync.toMainMs(chunk.timestamp / 1000), data,
      ...(c ? { decoderConfig: {
        codec: c.codec, codedWidth: c.codedWidth ?? width, codedHeight: c.codedHeight ?? height,
        ...(bytes ? { description: bytes } : {}),
      } } : {}),
    });
  }

  const marks = new Map<number, { lead: boolean; black: boolean }>();
  let blank: OffscreenCanvas | undefined;
  function produceFrame(black: boolean, now = performance.now()): void {
    if (phase !== 'recording' || !encoder || encoder.state !== 'configured' || !camera) return;
    if (!black && camera.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (encoder.encodeQueueSize >= 5) return;
    const timestamp = Math.max(videoTimestamp + 1, Math.round(now * 1000));
    videoTimestamp = timestamp;
    const first = !lead;
    const keyFrame = black || first || (now - lastKey >= 1000);
    if (keyFrame) lastKey = now;
    const image = black ? blank : camera;
    if (!image) return;
    const frame = new VideoFrame(image, { timestamp });
    marks.set(timestamp, { lead: first && black, black });
    try {
      encoder.encode(frame, { keyFrame });
      lead = true;
    } finally {
      frame.close();
    }
  }
  function frames(): void {
    if (!camera) return;
    videoCallback = camera.requestVideoFrameCallback((now) => {
      if (phase === 'recording' && devices.get('webcam')?.track.enabled) produceFrame(false, now);
      frames();
    });
  }

  async function cameraDevice(config: AvCaptureConfig): Promise<Device> {
    if (typeof VideoEncoder === 'undefined') throw new Error('当前环境不支持摄像头 H.264 编码。');
    let video: HTMLVideoElement | undefined;
    const deviceId = config.webcam.deviceId ? { exact: config.webcam.deviceId } : undefined;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { ...(deviceId ? { deviceId } : {}), width: { ideal: AV_WEBCAM_MIN.width },
        height: { ideal: AV_WEBCAM_MIN.height }, frameRate: { ideal: AV_WEBCAM_MIN.fps } },
    });
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('没有打开摄像头。');
    try {
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.className = 'recorder-video';
      document.body.append(video);
      video.srcObject = stream;
      await video.play();
      const width = video.videoWidth;
      const height = video.videoHeight;
      const fps = track.getSettings().frameRate ?? AV_WEBCAM_MIN.fps;
      if (!width || !height) throw new Error('设备没有提供有效的视频帧。');
      const format: VideoEncoderConfig = { codec: H264, width, height, framerate: fps, latencyMode: 'realtime',
        bitrate: Math.round(width * height * fps * 0.11), avc: { format: 'avc' } };
      const available = await VideoEncoder.isConfigSupported(format);
      if (!available.supported) throw new Error('设备当前无法编码 H.264 摄像头轨。');
      blank = new OffscreenCanvas(width, height);
      const ctx = blank.getContext('2d');
      if (ctx) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, width, height); }
      encoder = new VideoEncoder({
        output: (chunk, meta) => cameraOutput(chunk, meta, width, height),
        error: () => queue({ type: 'error', message: '摄像头编码中断，已保留此前的视频。' }),
      });
      encoder.configure(format);
      camera = video;
      const sourceVideo = video;
      observe('webcam', track);
      frames();
      return {
        stream, track, info: { key: 'webcam', label: track.label || '摄像头', width, height, fps, codec: H264 },
        async close() {
          if (videoCallback !== undefined) sourceVideo.cancelVideoFrameCallback(videoCallback);
          clearInterval(stopBlack);
          sourceVideo.pause();
          sourceVideo.srcObject = null;
          sourceVideo.remove();
          const codec = encoder;
          if (codec?.state === 'configured') await codec.flush().catch(() => undefined);
          if (codec && codec.state !== 'closed') codec.close();
          encoder = undefined;
          camera = undefined;
        },
      };
    } catch (error) {
      track.stop();
      video?.remove();
      if (encoder && encoder.state !== 'closed') encoder.close();
      camera = undefined;
      encoder = undefined;
      throw error;
    }
  }

  async function cleanup(): Promise<void> {
    phase = 'flushing';
    stopSync?.();
    stopSync = undefined;
    for (const device of devices.values()) {
      for (const track of device.stream.getTracks()) track.stop();
    }
    await Promise.allSettled([...devices.values()].map((device) => Promise.resolve().then(() => device.close())));
    devices.clear();
    await Promise.allSettled([...pending]);
    phase = 'idle';
  }

  async function prepare(config: AvCaptureConfig): Promise<void> {
    await sync.measure(4);
    stopSync = sync.startPeriodic(2000);
    const failures: { key: AvTrackKey; reason: string }[] = [];
    const warnings: string[] = [];
    const register = async (key: AvTrackKey, open: () => Promise<Device>) => {
      try {
        const device = await open();
        devices.set(key, device);
        if (key === 'webcam' && ((device.info.width ?? 0) < 1280 || (device.info.height ?? 0) < 720 || (device.info.fps ?? 0) < 29.5)) {
          warnings.push('摄像头未提供 720p/30 fps，正用可用画质录制。');
        }
      } catch (error) {
        const reason = error instanceof DOMException
          ? error.name === 'NotAllowedError' ? 'permission' : error.name === 'NotFoundError' ? 'not_found' : error.name
          : 'device_unavailable';
        failures.push({ key, reason });
      }
    };
    for (const key of audioRequests(config)) await register(key, () => audioDevice(key, config));
    if (config.webcam.enabled) await register('webcam', () => cameraDevice(config));
    phase = 'ready';
    await deliver({ type: 'prepared', tracks: [...devices.values()].map((d) => d.info), warnings, failures });
  }

  try {
    while (true) {
      const command = await window.api.invoke('avrec:nextCommand');
      if (command.type === 'prepare') await prepare(command.config);
      else if (command.type === 'start') {
        phase = 'recording';
        produceFrame(true);
        const track = devices.get('webcam')?.track;
        if (track) stopBlack = window.setInterval(() => {
          if (track.readyState === 'ended' || track.muted || !track.enabled) produceFrame(true);
        }, 1000 / (devices.get('webcam')?.info.fps ?? 30));
      } else if (command.type === 'pause') phase = 'paused';
      else if (command.type === 'resume') {
        phase = 'recording';
        lastKey = -Infinity;
      } else if (command.type === 'stop') {
        await cleanup();
        await deliver({ type: 'stopped' });
        break;
      } else if (command.type === 'probeBeeps') {
        // Used only when the developer explicitly launches the audio probe.
        const context = new AudioContext();
        await context.resume();
        const sent = command.atHrMs.filter(Number.isFinite).slice(0, 16);
        for (const stamp of sent) {
          const at = context.currentTime + Math.min(20, Math.max(0, (stamp - sync.toMainMs(performance.now())) / 1000));
          const sound = context.createOscillator();
          const gain = context.createGain();
          sound.frequency.value = 1000;
          gain.gain.value = 0.12;
          sound.connect(gain).connect(context.destination);
          sound.start(at); sound.stop(at + 0.035);
        }
        window.setTimeout(() => void context.close(), 21000);
        await deliver({ type: 'probeBeepsScheduled', atHrMs: sent });
      } else if (command.type === 'probeDisconnect' || command.type === 'probeReconnect') {
        const track = devices.get(command.key)?.track;
        if (track) track.enabled = command.type === 'probeReconnect';
        report(command.key, command.type === 'probeReconnect' ? 'restored' : 'lost');
      }
    }
  } catch {
    await cleanup();
    void deliver({ type: 'error', message: '音频/摄像头采集窗口异常地结束。' }).catch(() => undefined);
  }
}
