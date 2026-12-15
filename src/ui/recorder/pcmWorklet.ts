/**
 * AudioWorklet that taps its input and posts interleaved float32 chunks to the main thread:
 * `{ frame, data }`, where `frame` is the context frame of the chunk's first sample. A missing
 * input (device disconnected) produces zeros, so the chunk timeline never has holes.
 *
 * Loaded with `audioWorklet.addModule()` from a Vite `?worker&url` import; it runs in the
 * AudioWorkletGlobalScope, whose globals are reached through `globalThis` because the DOM lib
 * does not declare them.
 */

interface WorkletScope {
  readonly currentFrame: number;
  readonly AudioWorkletProcessor: new () => { readonly port: MessagePort };
  registerProcessor(name: string, ctor: unknown): void;
}

const scope = globalThis as unknown as WorkletScope;

interface TapOptions {
  readonly processorOptions: { readonly channels: number; readonly chunkFrames: number };
}

class PcmTap extends scope.AudioWorkletProcessor {
  private readonly channels: number;
  private readonly chunkFrames: number;
  private buf: Float32Array;
  private filled = 0;
  private startFrame = 0;

  constructor(options: TapOptions) {
    super();
    this.channels = options.processorOptions.channels;
    this.chunkFrames = options.processorOptions.chunkFrames;
    this.buf = new Float32Array(this.chunkFrames * this.channels);
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    const n = input[0]?.length ?? 128;
    if (this.filled === 0) this.startFrame = scope.currentFrame;
    const ch = this.channels;
    const room = Math.min(n, this.chunkFrames - this.filled);
    for (let c = 0; c < ch; c++) {
      const src = input[c] ?? input[0];
      for (let i = 0; i < room; i++) this.buf[(this.filled + i) * ch + c] = src ? (src[i] ?? 0) : 0;
    }
    this.filled += room;
    if (this.filled >= this.chunkFrames) {
      const data = this.buf;
      this.port.postMessage({ frame: this.startFrame, data }, [data.buffer]);
      this.buf = new Float32Array(this.chunkFrames * ch);
      this.filled = 0;
    }
    return true;
  }
}

scope.registerProcessor('pcm-tap', PcmTap);
