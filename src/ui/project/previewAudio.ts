import { clickSoundPcm } from '../../domain/clickAudio';
import type { DeepReadonly, Style } from '../../domain/model';
import type { TimedClick } from '../../domain/pointerEffects';

export interface PreviewSound {
  enable(): void;
  tick(outputTime: number): void;
  reset(): void;
}

type Sound = DeepReadonly<Style['clickEffect']['sound']>;
interface TrackSpec { readonly url: string; readonly volume: number; readonly muted: boolean }

/** AudioClock correction is owned by the transport, while this object owns gain and click sound. */
export function createPreviewAudio(
  specs: readonly TrackSpec[], sound: Sound, clickedBetween: (after: number, until: number) => readonly TimedClick[],
) {
  const tracks = specs.map(({ url, ...mix }) => {
    const media = new Audio();
    media.crossOrigin = 'anonymous';
    media.src = url;
    media.preload = 'auto';
    media.preservesPitch = true;
    return { media, ...mix };
  });
  let context: AudioContext | undefined;
  let click: AudioBuffer | undefined;
  let cursor: number | undefined;
  let disposed = false;
  const queued = new Set<AudioBufferSourceNode>();
  const lookAhead = 0.035;
  const enable = () => {
    if (disposed || (!tracks.length && (!sound.enabled || sound.volume === 0))) return;
    if (!context && typeof AudioContext !== 'undefined') {
      context = new AudioContext();
      for (const { media, volume, muted } of tracks) {
        const gain = context.createGain();
        gain.gain.value = muted ? 0 : volume;
        media.volume = 1;
        context.createMediaElementSource(media).connect(gain).connect(context.destination);
      }
      if (sound.enabled && sound.volume > 0) {
        const pcm = clickSoundPcm(sound.id, context.sampleRate);
        click = context.createBuffer(1, pcm.length, context.sampleRate);
        click.copyToChannel(pcm, 0);
      }
    }
    void context?.resume().catch(() => undefined);
  };
  const reset = () => {
    cursor = undefined;
    for (const source of queued) source.stop();
    queued.clear();
  };
  const scheduler: PreviewSound = {
    enable, reset,
    tick(outputTime) {
      if (!context || !click || context.state !== 'running') return;
      const from = cursor ?? outputTime - lookAhead;
      const until = outputTime + lookAhead;
      if (until <= from) return;
      for (const event of clickedBetween(Math.max(from, outputTime - lookAhead), until)) {
        const node = context.createBufferSource();
        const gain = context.createGain();
        node.buffer = click;
        gain.gain.value = sound.volume;
        node.connect(gain).connect(context.destination);
        queued.add(node);
        node.onended = () => {
          queued.delete(node);
          node.disconnect();
          gain.disconnect();
        };
        node.start(context.currentTime + Math.max(0, event.output - outputTime));
      }
      cursor = until;
    },
  };

  return {
    // A muted track never starts. The mixer provides gain (0–200%); keep element volume at unity.
    tracks: tracks.map(({ media, muted, volume }) => ({ media, muted: muted || volume === 0 })),
    scheduler,
    dispose() {
      disposed = true;
      reset();
      for (const { media } of tracks) {
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
      void context?.close().catch(() => undefined);
    },
  };
}
