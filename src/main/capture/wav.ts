/**
 * Incremental IEEE-float WAV writer (task 3.5, Requirements 2.3, 27.3).
 *
 * Layout (58-byte header): RIFF | fmt (18 bytes, format 3 = IEEE float, cbSize 0) | fact |
 * data. The RIFF, fact and data sizes are patched in place at most every `patchIntervalMs`
 * (default 1 s) and on close, so a crash leaves a file that plays up to the last patch.
 */
import * as fs from 'node:fs';

export const WAV_HEADER_BYTES = 58;
const OFFSET_RIFF_SIZE = 4;
const OFFSET_FACT_SAMPLES = 46;
const OFFSET_DATA_SIZE = 54;
const BYTES_PER_SAMPLE = 4;
/** RIFF sizes are 32-bit; stop before the 4 GiB limit (≈ 3 h of 48 kHz stereo float). */
export const WAV_MAX_DATA_BYTES = 0xffff_ffff - WAV_HEADER_BYTES;

export interface WavFormat {
  readonly sampleRate: number;
  readonly channels: number;
}

/** Header for `dataBytes` bytes of interleaved float32 samples. */
export function buildWavHeader(format: WavFormat, dataBytes: number): Buffer {
  const { sampleRate, channels } = format;
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw new RangeError('sampleRate');
  if (!Number.isInteger(channels) || channels <= 0) throw new RangeError('channels');
  const h = Buffer.alloc(WAV_HEADER_BYTES);
  const blockAlign = channels * BYTES_PER_SAMPLE;
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, OFFSET_RIFF_SIZE);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(18, 16);
  h.writeUInt16LE(3, 20); // WAVE_FORMAT_IEEE_FLOAT
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * blockAlign, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(32, 34);
  h.writeUInt16LE(0, 36); // cbSize
  h.write('fact', 38, 'ascii');
  h.writeUInt32LE(4, 42);
  h.writeUInt32LE(Math.floor(dataBytes / blockAlign), OFFSET_FACT_SAMPLES);
  h.write('data', 50, 'ascii');
  h.writeUInt32LE(dataBytes, OFFSET_DATA_SIZE);
  return h;
}

/** The three size fields that change as data is appended, as (offset, value) pairs. */
export function wavSizePatches(format: WavFormat, dataBytes: number): Array<[offset: number, value: number]> {
  return [
    [OFFSET_RIFF_SIZE, WAV_HEADER_BYTES - 8 + dataBytes],
    [OFFSET_FACT_SAMPLES, Math.floor(dataBytes / (format.channels * BYTES_PER_SAMPLE))],
    [OFFSET_DATA_SIZE, dataBytes],
  ];
}

export interface ParsedWav extends WavFormat {
  readonly formatTag: number;
  readonly bitsPerSample: number;
  readonly dataOffset: number;
  readonly dataBytes: number;
}

/** Minimal RIFF parser (fmt + data) used by tests and the probe. */
export function parseWavHeader(buf: Buffer): ParsedWav {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let pos = 12;
  let fmt: Omit<ParsedWav, 'dataOffset' | 'dataBytes'> | undefined;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      fmt = {
        formatTag: buf.readUInt16LE(pos + 8),
        channels: buf.readUInt16LE(pos + 10),
        sampleRate: buf.readUInt32LE(pos + 12),
        bitsPerSample: buf.readUInt16LE(pos + 22),
      };
    } else if (id === 'data') {
      if (!fmt) throw new Error('data before fmt');
      return { ...fmt, dataOffset: pos + 8, dataBytes: size };
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

export interface WavFileWriter {
  readonly format: WavFormat;
  /** Frames (samples per channel) written so far. */
  readonly frames: number;
  /** Appends interleaved samples; length must be a multiple of `channels`. */
  write(interleaved: Float32Array): void;
  writeSilence(frames: number): void;
  /** Shortens the file to `frames` frames (no-op if already shorter). */
  truncate(frames: number): void;
  /** Rewrites the size fields now. */
  patchHeader(): void;
  close(): void;
}

export interface WavWriterOptions {
  readonly patchIntervalMs?: number;
  readonly now?: () => number;
  /** Injected fs for tests. */
  readonly fs?: Pick<typeof fs, 'openSync' | 'writeSync' | 'closeSync' | 'ftruncateSync' | 'fsyncSync'>;
}

const SILENCE_BLOCK_FRAMES = 4800;

export function createWavFileWriter(path: string, format: WavFormat, options: WavWriterOptions = {}): WavFileWriter {
  const io = options.fs ?? fs;
  const now = options.now ?? Date.now;
  const patchIntervalMs = options.patchIntervalMs ?? 1000;
  const fd = io.openSync(path, 'w');
  io.writeSync(fd, buildWavHeader(format, 0), 0, WAV_HEADER_BYTES, 0);
  const frameBytes = format.channels * BYTES_PER_SAMPLE;
  let dataBytes = 0;
  let lastPatch = now();
  let closed = false;
  const silence = Buffer.alloc(SILENCE_BLOCK_FRAMES * frameBytes);

  const patch = (): void => {
    const field = Buffer.alloc(4);
    for (const [offset, value] of wavSizePatches(format, dataBytes)) {
      field.writeUInt32LE(value, 0);
      io.writeSync(fd, field, 0, 4, offset);
    }
    lastPatch = now();
  };
  const maybePatch = (): void => {
    if (now() - lastPatch >= patchIntervalMs) patch();
  };
  const append = (bytes: Uint8Array): void => {
    if (closed) throw new Error('WAV writer is closed');
    const len = Math.min(bytes.byteLength, WAV_MAX_DATA_BYTES - dataBytes);
    if (len <= 0) return;
    io.writeSync(fd, bytes, 0, len, WAV_HEADER_BYTES + dataBytes);
    dataBytes += len;
  };

  return {
    format,
    get frames() {
      return dataBytes / frameBytes;
    },
    write(interleaved) {
      if (interleaved.length % format.channels !== 0) throw new RangeError('sample count is not a multiple of channels');
      append(new Uint8Array(interleaved.buffer, interleaved.byteOffset, interleaved.byteLength));
      maybePatch();
    },
    writeSilence(frames) {
      let left = Math.max(0, Math.floor(frames));
      while (left > 0) {
        const n = Math.min(left, SILENCE_BLOCK_FRAMES);
        append(silence.subarray(0, n * frameBytes));
        left -= n;
      }
      maybePatch();
    },
    truncate(frames) {
      const bytes = Math.max(0, Math.floor(frames)) * frameBytes;
      if (bytes >= dataBytes) return;
      dataBytes = bytes;
      io.ftruncateSync(fd, WAV_HEADER_BYTES + dataBytes);
      patch();
    },
    patchHeader: patch,
    close() {
      if (closed) return;
      patch();
      try {
        io.fsyncSync(fd);
      } finally {
        closed = true;
        io.closeSync(fd);
      }
    },
  };
}
