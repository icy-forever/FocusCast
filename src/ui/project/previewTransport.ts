import type { ScreenTiming } from '../../domain/screenTiming';
import type { TimeMapper } from '../../domain/timeMapper';
import type { PreviewSound } from './previewAudio';
import { createPreviewQuality } from './previewQuality';
import { audioClockCorrection } from './previewAudioClock';

export type SourceAction =
  | { readonly type: 'frame'; readonly output: number; readonly speed: number }
  | { readonly type: 'seek'; readonly source: number }
  | { readonly type: 'end' };

/** Handle a decoder time, including when a callback falls inside (or crosses over) a cut. */
export function sourceAction(mapper: TimeMapper, source: number): SourceAction {
  if (source >= mapper.duration || mapper.totalOutput() === 0) return { type: 'end' };
  const output = mapper.toOutput(source);
  if (output !== null) return { type: 'frame', output, speed: mapper.speedAt(source) };
  const pieces = mapper.pieces();
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pieces[mid]!.sourceStart <= source) lo = mid + 1;
    else hi = mid;
  }
  const next = pieces[lo];
  return next ? { type: 'seek', source: next.sourceStart } : { type: 'end' };
}

/** The end playhead must show the last kept frame, not the far side of a trailing cut. */
export function seekSource(mapper: TimeMapper, output: number): number {
  if (output < mapper.totalOutput()) return mapper.toSource(output);
  const piece = mapper.pieces().at(-1);
  return piece ? piece.sourceEnd - Math.min(1e-6, (piece.sourceEnd - piece.sourceStart) / 2) : 0;
}

interface AudioTrack {
  readonly media: HTMLAudioElement;
  readonly muted: boolean;
}

interface DriverOptions {
  readonly video: HTMLVideoElement;
  readonly audio: readonly AudioTrack[];
  readonly time: TimeMapper;
  readonly timing: ScreenTiming;
  readonly initialOutput?: number;
  readonly sourceFps?: number;
  readonly sound: PreviewSound;
  readonly draw: (source: number, shortEdge: number) => void;
  readonly onTime: (output: number) => void;
  readonly onPlayback: (playing: boolean) => void;
  readonly onError: (message: string) => void;
  readonly onQuality: (shortEdge: number) => void;
}

const EPS = 1e-6;
const HAVE_CURRENT_DATA = 2;

export interface PreviewTransport {
  play(): void;
  pause(): void;
  seek(output: number): void;
  dispose(): void;
}

/**
 * The screen decoder is the playback clock, not elapsed wall time. A source seek jumps to the
 * next kept piece. Delayed frames from a prior seek are not rendered. Separate audio tracks
 * follow the same Source_Time and playback rate; they pause while video is waiting or seeking.
 */
export function createPreviewTransport(opts: DriverOptions): PreviewTransport {
  const { video, audio, time, timing } = opts;
  const total = time.totalOutput();
  let output = Math.max(0, Math.min(opts.initialOutput ?? 0, total));
  let wantsPlay = false;
  let pendingSource: number | undefined;
  let generation = 0;
  let disposed = false;
  let cancelFrame: (() => void) | undefined;
  let seekFrame: number | undefined;
  const quality = createPreviewQuality();
  let lastSource = -1;
  let buffering = false;
  let endRequested = false;
  let seekFloor = 0;

  function cancel(): void {
    cancelFrame?.();
    cancelFrame = undefined;
  }

  const pauseAudio = () => {
    for (const { media } of audio) media.pause();
    opts.sound.reset();
  };
  const alignments = new WeakMap<HTMLAudioElement,number>();
  const pendingPlay = new WeakSet<HTMLAudioElement>();
  function syncAudio(source: number, speed: number, force = false): void {
    const now=performance.now();
    const running = wantsPlay && !buffering && !video.paused && !video.seeking &&
      seekFrame === undefined && pendingSource === undefined;
    for (const { media, muted } of audio) {
      if (media.readyState < 1) continue;
      if (muted || (Number.isFinite(media.duration) && source >= media.duration)) {
        media.pause(); continue;
      }
      if (!running && !force) { media.pause(); continue; }
      const t=Math.max(0,source);
      const first=running && media.paused && !pendingPlay.has(media);
      const c=audioClockCorrection(t,media.currentTime,speed,force || first,now-(alignments.get(media) ?? -Infinity));
      if (c.align && (!media.seeking || force)) {
        media.currentTime=t;
        alignments.set(media,now);
      }
      if (Math.abs(media.playbackRate-c.rate)>.001) media.playbackRate=c.rate;
      if (first) {
        pendingPlay.add(media);
        void media.play().catch(() => undefined).finally(()=>{pendingPlay.delete(media);});
      } else if (!running) media.pause();
    }
  }

  // A frame's presentation timestamp drives the camera. The decoder's continuous media
  // clock drives audio; chasing the last drawn frame injects up to a frame of artificial lag.
  function audioFromDecoder(force = false): void {
    if (!wantsPlay || video.seeking || pendingSource !== undefined || seekFrame !== undefined) return;
    const matching=timing.fromMedia(video.currentTime);
    if (matching.skipToSource !== undefined || time.toOutput(matching.sourceTime) === null) { pauseAudio(); return; }
    syncAudio(matching.sourceTime,time.speedAt(matching.sourceTime),force);
  }

  function pause(): void {
    wantsPlay = false;
    quality.resetCadence();
    video.pause();
    pauseAudio();
    cancel();
    opts.onPlayback(false);
  }

  function paint(source: number): void {
    if (
      disposed || video.seeking || video.readyState < HAVE_CURRENT_DATA ||
      !Number.isFinite(source) || source < 0 || pendingSource !== undefined
    ) return;
    const action = sourceAction(time, source);
    if (action.type === 'seek') {
      seekSourceTime(action.source);
      return;
    }
    if (action.type === 'end') {
      pause();
      output = total;
      opts.onTime(total);
      return;
    }
    if (video.playbackRate !== action.speed) video.playbackRate = action.speed;
    audioFromDecoder();
    const start = performance.now();
    opts.draw(source, quality.shortEdge);
    if (wantsPlay && !video.paused && !buffering) {
      const next = quality.observe(start, performance.now() - start, (opts.sourceFps ?? 30) * action.speed);
      if (next !== undefined) opts.onQuality(next);
    }
    output = endRequested ? total : action.output;
    if (wantsPlay && !video.paused && !buffering) opts.sound.tick(action.output);
    opts.onTime(output);
    lastSource = source;
  }

  function presentDecoded(mediaTime: number): void {
    const mapped = timing.fromMedia(mediaTime);
    if (mapped.skipToSource !== undefined) seekSourceTime(mapped.skipToSource);
    else if (mapped.sourceTime >= seekFloor - 0.05) paint(Math.max(seekFloor, mapped.sourceTime));
  }

  function frames(): void {
    cancel();
    if (!wantsPlay || disposed || video.seeking || pendingSource !== undefined) return;
    const expected = generation;
    if (typeof video.requestVideoFrameCallback === 'function') {
      const id = video.requestVideoFrameCallback((_now, metadata) => {
        cancelFrame = undefined;
        if (disposed || expected !== generation) return;
        // The presented frame's Source_Time drives camera/overlays. No extrapolation in cut gaps.
        presentDecoded(metadata.mediaTime);
        frames();
      });
      cancelFrame = () => video.cancelVideoFrameCallback(id);
    } else {
      const id = requestAnimationFrame(() => {
        cancelFrame = undefined;
        if (disposed || expected !== generation) return;
        if (video.currentTime !== lastSource) presentDecoded(video.currentTime);
        frames();
      });
      cancelFrame = () => cancelAnimationFrame(id);
    }
  }

  function resume(): void {
    if (!wantsPlay || disposed || pendingSource !== undefined) return;
    const expected = generation;
    void video.play().then(() => {
      if (disposed || expected !== generation || !wantsPlay) return;
      frames();
    }, () => {
      if (disposed || expected !== generation || !wantsPlay) return;
      pause();
      opts.onError('无法播放此视频，请检查媒体格式和编码。');
    });
  }

  function completeSeek(): void {
    if (disposed || seekFrame !== undefined || video.seeking || video.readyState < HAVE_CURRENT_DATA) return;
    const expected = pendingSource;
    if (expected !== undefined && Math.abs(video.currentTime - expected) > 0.05) return;
    pendingSource = undefined;
    buffering = false;
    // HTMLMediaElement rounds its clock to the decoder time base. Use the exact requested
    // timeline time for geometry so paused preview and export produce the same composition.
    const t = expected === undefined ? timing.fromMedia(video.currentTime).sourceTime : seekFloor;
    syncAudio(t, time.speedAt(t), true);
    paint(t);
    resume();
  }

  function seekSourceTime(source: number): void {
    generation++;
    quality.resetCadence();
    cancel();
    pauseAudio();
    seekFloor = source;
    const media = timing.toMedia(source);
    pendingSource = Number.isFinite(video.duration)
      ? Math.min(media, Math.max(0, video.duration - EPS)) : media;
    if (video.readyState < 1) return; // loadedmetadata applies the newest pending seek.
    if (Math.abs(video.currentTime - pendingSource) > EPS) video.currentTime = pendingSource;
    else if (!video.seeking) completeSeek();
  }

  const onMetadata = () => seekSourceTime(pendingSource === undefined ? seekSource(time, output) : seekFloor);
  const onReady = () => completeSeek();
  const onWaiting = () => { buffering = true; quality.resetCadence(); pauseAudio(); };
  const onPlaying = () => {
    buffering = false;
    audioFromDecoder(true);
    frames();
  };
  const onEnded = () => {
    pause();
    output = total;
    opts.onTime(total);
  };
  const onError = () => {
    pause();
    opts.onError('无法解码工程的屏幕视频。请确认文件存在且当前平台支持其编码。');
  };

  const listeners: Array<[string, () => void]> = [
    ['loadedmetadata', onMetadata], ['loadeddata', onReady], ['seeked', onReady],
    ['waiting', onWaiting], ['playing', onPlaying], ['ended', onEnded], ['error', onError],
  ];
  for (const [name, fn] of listeners) video.addEventListener(name, fn);
  const onAudioReady = () => { audioFromDecoder(); };
  for (const { media } of audio) media.addEventListener('canplay', onAudioReady);
  if (video.readyState >= 1) onMetadata();

  return {
    play() {
      if (disposed || wantsPlay || total === 0) return;
      const restart = endRequested || output >= total - EPS || video.ended;
      endRequested = false;
      wantsPlay = true;
      opts.sound.enable();
      opts.onPlayback(true);
      if (restart) seekSourceTime(time.toSource(0));
      else resume();
    },
    pause,
    seek(outputTime) {
      if (disposed || !Number.isFinite(outputTime) || total === 0) return;
      output = Math.max(0, Math.min(outputTime, total));
      endRequested = output === total;
      opts.onTime(output);
      // Coalesce drag bursts; only the latest seek gets sent to the decoder.
      if (seekFrame !== undefined) cancelAnimationFrame(seekFrame);
      cancel();
      pauseAudio();
      const chosen = output;
      seekFrame = requestAnimationFrame(() => {
        seekFrame = undefined;
        seekSourceTime(seekSource(time, chosen));
      });
    },
    dispose() {
      disposed = true;
      generation++;
      if (seekFrame !== undefined) cancelAnimationFrame(seekFrame);
      seekFrame = undefined;
      cancel();
      for (const [name, fn] of listeners) video.removeEventListener(name, fn);
      for (const { media } of audio) media.removeEventListener('canplay', onAudioReady);
      video.pause();
      pauseAudio();
    },
  };
}
