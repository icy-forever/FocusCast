/**
 * Audio and webcam capture types shared by the main process, the hidden recorder window and the
 * settings UI (task 3.5, Requirements 2.1–2.6). No Electron, Node or DOM imports.
 *
 * Capture runs in a hidden renderer window (`#/recorder`) because the bundled FFmpeg has no
 * WASAPI loopback input while Chromium has device enumeration, hot-unplug events and (through
 * Electron's display-media handler) system-audio loopback. The recorder window talks to the main
 * process over the invoke-only bridge:
 *   - `avrec:nextCommand` long-polls for the next command (main → recorder),
 *   - `avrec:clockPing` answers with the main hr clock for the NTP-style offset estimate,
 *   - `avrec:post` delivers PCM chunks, encoded video chunks and track state (recorder → main).
 */

export type AvAudioKey = 'audioSystem' | 'audioMic';
export type AvTrackKey = AvAudioKey | 'webcam';

export const AV_TRACK_KEYS: readonly AvTrackKey[] = ['audioSystem', 'audioMic', 'webcam'];

/** What to record besides the screen (Requirement 2.1). Null deviceId = system default. */
export interface AvCaptureConfig {
  readonly systemAudio: boolean;
  readonly mic: { readonly enabled: boolean; readonly deviceId: string | null };
  readonly webcam: { readonly enabled: boolean; readonly deviceId: string | null };
}

export const DEFAULT_AV_CAPTURE_CONFIG: AvCaptureConfig = Object.freeze({
  systemAudio: true,
  mic: Object.freeze({ enabled: false, deviceId: null }),
  webcam: Object.freeze({ enabled: false, deviceId: null }),
});

/** Every WAV track is written at this rate (the recorder's AudioContext resamples to it). */
export const AV_SAMPLE_RATE = 48_000;
/** Webcam capture target (Requirement 2.5: at least 1280×720 at 30 fps). */
export const AV_WEBCAM_MIN = Object.freeze({ width: 1280, height: 720, fps: 30 });

/** Main → recorder window. */
export type AvRecorderCommand =
  | { readonly type: 'prepare'; readonly config: AvCaptureConfig }
  | { readonly type: 'start' }
  | { readonly type: 'pause' }
  | { readonly type: 'resume' }
  | { readonly type: 'stop' }
  /** Dev probe only: play 1 kHz beeps heard at these main-hr times (ms). */
  | { readonly type: 'probeBeeps'; readonly atHrMs: readonly number[] }
  /** Dev probe only: behave as if the device of `key` was unplugged / plugged back in. */
  | { readonly type: 'probeDisconnect'; readonly key: AvTrackKey }
  | { readonly type: 'probeReconnect'; readonly key: AvTrackKey };

export interface AvPreparedTrack {
  readonly key: AvTrackKey;
  readonly label: string;
  readonly deviceId?: string;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  readonly codec?: string;
}

export interface AvDecoderConfig {
  readonly codec: string;
  readonly codedWidth: number;
  readonly codedHeight: number;
  /** avcC record for H.264 in 'avc' format. */
  readonly description?: Uint8Array;
}

/** Recorder window → main. Timestamps are main-process hr milliseconds (see clock offset). */
export type AvRecorderMessage =
  | {
      readonly type: 'prepared';
      readonly tracks: readonly AvPreparedTrack[];
      readonly warnings: readonly string[];
      /** Per requested track that could not be opened: reason ('permission' | 'not_found' | message). */
      readonly failures: readonly { readonly key: AvTrackKey; readonly reason: string }[];
    }
  | {
      readonly type: 'audio';
      readonly key: AvAudioKey;
      /** Capture time of the first sample. */
      readonly hrMs: number;
      readonly sampleRate: number;
      readonly channels: number;
      /** Interleaved float32 little-endian samples. */
      readonly data: Uint8Array;
    }
  | {
      readonly type: 'video';
      readonly hrMs: number;
      readonly keyframe: boolean;
      /** The black keyframe encoded before the first camera frame; written at Source_Time 0. */
      readonly lead: boolean;
      /** A black keyframe standing in for a disconnected camera. */
      readonly black: boolean;
      readonly data: Uint8Array;
      readonly decoderConfig?: AvDecoderConfig;
    }
  | {
      readonly type: 'trackState';
      readonly key: AvTrackKey;
      readonly state: 'lost' | 'restored';
      readonly hrMs: number;
      readonly reason?: string;
    }
  | { readonly type: 'stopped' }
  | { readonly type: 'error'; readonly message: string }
  | { readonly type: 'probeBeepsScheduled'; readonly atHrMs: readonly number[] };

/** Gap of a track in Source_Time seconds (device disconnected, Requirement 2.6). */
export interface AvGap {
  readonly start: number;
  readonly end: number;
}

/** One entry of `media/av_capture.json`. */
export interface AvTrackResult {
  readonly key: AvTrackKey;
  /** Absolute path of the written file. */
  readonly path: string;
  readonly label: string;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly width?: number;
  readonly height?: number;
  /** Nominal capture fps requested from the camera. */
  readonly fps?: number;
  /** Frames written / (last − first frame time); webcam only. */
  readonly measuredFps?: number;
  readonly codec?: string;
  readonly durationSec: number;
  readonly gaps: readonly AvGap[];
  /** Audio only: silence inserted / samples dropped to keep sampleIndex / rate == Source_Time. */
  readonly corrections?: readonly { readonly atSec: number; readonly deltaFrames: number }[];
}

export interface AvCaptureResult {
  readonly formatVersion: 1;
  /** Source_Time duration of the recording (seconds). */
  readonly durationSec: number;
  readonly tracks: readonly AvTrackResult[];
  readonly warnings: readonly string[];
}

/** Which Windows privacy page `av:openPrivacySettings` may open. */
export type PrivacySettingsKind = 'microphone' | 'camera';

export const PRIVACY_SETTINGS_URIS: Readonly<Record<PrivacySettingsKind, string>> = Object.freeze({
  microphone: 'ms-settings:privacy-microphone',
  camera: 'ms-settings:privacy-webcam',
});

export const RECORDER_ROUTE_HASH = '#/recorder';

export function isRecorderHash(hash: string): boolean {
  return hash === RECORDER_ROUTE_HASH || hash.startsWith(`${RECORDER_ROUTE_HASH}?`);
}

// ---------------------------------------------------------------------------------------------
// Runtime validation of untrusted renderer input (used by the main-process argument parsers)
// ---------------------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isKey = (v: unknown): v is AvTrackKey => v === 'audioSystem' || v === 'audioMic' || v === 'webcam';
const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;
const optStr = (v: unknown) => v === undefined || typeof v === 'string';

function fail(what: string): never {
  throw new TypeError(`Invalid recorder message: ${what}`);
}

/** Throws unless `v` is a well-formed AvRecorderMessage. Returns it typed. */
export function parseAvRecorderMessage(v: unknown): AvRecorderMessage {
  if (!isObj(v) || typeof v['type'] !== 'string') fail('not an object');
  switch (v['type']) {
    case 'prepared': {
      const tracks = v['tracks'];
      if (!Array.isArray(tracks) || !tracks.every((t) => isObj(t) && isKey(t['key']) && typeof t['label'] === 'string')) {
        fail('tracks');
      }
      if (!Array.isArray(v['warnings']) || !v['warnings'].every((w) => typeof w === 'string')) fail('warnings');
      const failures = v['failures'];
      if (!Array.isArray(failures) || !failures.every((f) => isObj(f) && isKey(f['key']) && typeof f['reason'] === 'string')) {
        fail('failures');
      }
      return v as unknown as AvRecorderMessage;
    }
    case 'audio': {
      if (v['key'] !== 'audioSystem' && v['key'] !== 'audioMic') fail('audio key');
      if (!isFiniteNum(v['hrMs'])) fail('hrMs');
      const rate = v['sampleRate'];
      const channels = v['channels'];
      if (!isFiniteNum(rate) || rate < 8000 || rate > 192_000) fail('sampleRate');
      if (!Number.isInteger(channels) || (channels as number) < 1 || (channels as number) > 8) fail('channels');
      const data = v['data'];
      if (!isBytes(data) || data.byteLength % (4 * (channels as number)) !== 0 || data.byteLength > 16 * 1024 * 1024) {
        fail('audio data');
      }
      return v as unknown as AvRecorderMessage;
    }
    case 'video': {
      if (!isFiniteNum(v['hrMs'])) fail('hrMs');
      if (typeof v['keyframe'] !== 'boolean' || typeof v['lead'] !== 'boolean' || typeof v['black'] !== 'boolean') fail('flags');
      const data = v['data'];
      if (!isBytes(data) || data.byteLength === 0 || data.byteLength > 64 * 1024 * 1024) fail('video data');
      const dc = v['decoderConfig'];
      if (dc !== undefined) {
        if (!isObj(dc) || typeof dc['codec'] !== 'string') fail('decoderConfig');
        if (!Number.isInteger(dc['codedWidth']) || !Number.isInteger(dc['codedHeight'])) fail('decoderConfig size');
        if (dc['description'] !== undefined && !isBytes(dc['description'])) fail('decoderConfig description');
      }
      return v as unknown as AvRecorderMessage;
    }
    case 'trackState':
      if (!isKey(v['key']) || (v['state'] !== 'lost' && v['state'] !== 'restored') || !isFiniteNum(v['hrMs'])) fail('trackState');
      if (!optStr(v['reason'])) fail('reason');
      return v as unknown as AvRecorderMessage;
    case 'stopped':
      return { type: 'stopped' };
    case 'error':
      if (typeof v['message'] !== 'string') fail('message');
      return { type: 'error', message: v['message'].slice(0, 2000) };
    case 'probeBeepsScheduled':
      if (!Array.isArray(v['atHrMs']) || !v['atHrMs'].every(isFiniteNum)) fail('atHrMs');
      return v as unknown as AvRecorderMessage;
    default:
      return fail(`unknown type ${String(v['type']).slice(0, 40)}`);
  }
}

export function parsePrivacySettingsKind(v: unknown): PrivacySettingsKind {
  if (v === 'microphone' || v === 'camera') return v;
  throw new TypeError('Expected "microphone" or "camera"');
}
