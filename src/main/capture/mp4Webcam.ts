/**
 * Webcam track writer: muxes H.264 (or VP9) chunks encoded in the recorder window into a
 * fragmented MP4 whose presentation timestamps are Source_Time (task 3.5, Requirements 2.3–2.6).
 *
 * Timing policy:
 *   - The recorder encodes a black keyframe before the first camera frame (`lead`); it is written
 *     at t = 0, so the track starts at Source_Time 0 like every other track.
 *   - Every other chunk is written at the Source_Time of its capture instant. Chunks without a
 *     Source_Time (pause, after stop) or not later than the previous one are dropped; the recorder
 *     forces a keyframe after resume so the stream stays decodable.
 *   - A disconnect is written as one black keyframe at the gap start; MP4 sample durations come
 *     from the next timestamp, so the black frame is shown until the camera returns. The gap is
 *     also listed in av_capture.json. No frames are repeated at 30 fps (smaller files; the
 *     player in task 7.8 seeks by timestamp, which handles long samples).
 * Fragments are written as they close (every keyframe after ≥ 1 s), so a crash keeps all
 * completed fragments.
 */
import * as fs from 'node:fs';
import { Muxer, StreamTarget } from 'mp4-muxer';
import type { AvDecoderConfig } from '../../shared/avCapture';

export interface WebcamChunk {
  /** Source_Time of the capture instant, or null if it has none. */
  readonly sourceSec: number | null;
  readonly keyframe: boolean;
  readonly lead: boolean;
  /** Black stand-in for a disconnected camera. */
  readonly black?: boolean;
  readonly data: Uint8Array;
  readonly decoderConfig?: AvDecoderConfig;
}

export interface Mp4WebcamWriter {
  add(chunk: WebcamChunk): boolean;
  /** Frames written, excluding lead and black frames. */
  readonly cameraFrames: number;
  /** Source_Time of the first / last written camera frame. */
  readonly firstSec: number | null;
  readonly lastSec: number | null;
  readonly codec: string | null;
  readonly size: { width: number; height: number } | null;
  finalize(): { durationSec: number };
}

/** mp4-muxer codec family for a WebCodecs codec string. */
export function muxerCodec(codec: string): 'avc' | 'vp9' | 'av1' | 'hevc' {
  if (codec.startsWith('avc1') || codec.startsWith('avc3')) return 'avc';
  if (codec.startsWith('vp09')) return 'vp9';
  if (codec.startsWith('av01')) return 'av1';
  if (codec.startsWith('hvc1') || codec.startsWith('hev1')) return 'hevc';
  throw new Error(`Unsupported webcam codec ${codec}`);
}

/**
 * Pure timestamp decision for one chunk: µs timestamp to write, or null to drop it.
 * `lastUs` is the previous written timestamp (null before the first).
 */
export function webcamTimestampUs(chunk: Pick<WebcamChunk, 'sourceSec' | 'lead' | 'keyframe'>, lastUs: number | null): number | null {
  if (lastUs === null) return chunk.lead && chunk.keyframe ? 0 : null;
  if (chunk.lead || chunk.sourceSec === null) return null;
  const us = Math.round(chunk.sourceSec * 1e6);
  return us > lastUs ? us : null;
}

export function createMp4WebcamWriter(path: string, frameDurationUs = Math.round(1e6 / 30)): Mp4WebcamWriter {
  const fd = fs.openSync(path, 'w');
  let muxer: Muxer<StreamTarget> | null = null;
  let codec: string | null = null;
  let size: { width: number; height: number } | null = null;
  let lastUs: number | null = null;
  let cameraFrames = 0;
  let firstSec: number | null = null;
  let lastSec: number | null = null;
  let finalized = false;

  const open = (dc: AvDecoderConfig): Muxer<StreamTarget> => {
    codec = dc.codec;
    size = { width: dc.codedWidth, height: dc.codedHeight };
    return new Muxer({
      target: new StreamTarget({
        onData: (data, position) => {
          fs.writeSync(fd, data, 0, data.byteLength, position);
        },
      }),
      video: { codec: muxerCodec(dc.codec), width: dc.codedWidth, height: dc.codedHeight, frameRate: 30 },
      fastStart: 'fragmented',
      minFragmentDuration: 1,
      firstTimestampBehavior: 'strict',
    });
  };

  return {
    add(chunk) {
      if (finalized) return false;
      const us = webcamTimestampUs(chunk, lastUs);
      if (us === null) return false;
      if (!muxer) {
        if (!chunk.decoderConfig) return false;
        muxer = open(chunk.decoderConfig);
      }
      const meta = chunk.decoderConfig
        ? {
            decoderConfig: {
              codec: chunk.decoderConfig.codec,
              codedWidth: chunk.decoderConfig.codedWidth,
              codedHeight: chunk.decoderConfig.codedHeight,
              ...(chunk.decoderConfig.description ? { description: chunk.decoderConfig.description } : {}),
            },
          }
        : undefined;
      muxer.addVideoChunkRaw(chunk.data, chunk.keyframe ? 'key' : 'delta', us, frameDurationUs, meta as never);
      lastUs = us;
      if (!chunk.lead && !chunk.black && chunk.sourceSec !== null) {
        cameraFrames++;
        firstSec ??= chunk.sourceSec;
        lastSec = chunk.sourceSec;
      }
      return true;
    },
    get cameraFrames() {
      return cameraFrames;
    },
    get firstSec() {
      return firstSec;
    },
    get lastSec() {
      return lastSec;
    },
    get codec() {
      return codec;
    },
    get size() {
      return size;
    },
    finalize() {
      if (!finalized) {
        finalized = true;
        try {
          muxer?.finalize();
        } finally {
          fs.closeSync(fd);
        }
      }
      return { durationSec: lastUs === null ? 0 : (lastUs + frameDurationUs) / 1e6 };
    },
  };
}
