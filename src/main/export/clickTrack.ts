import { setImmediate } from 'node:timers/promises';
import { clickSoundPcm } from '../../domain/clickAudio';
import { captureToSource } from '../../domain/coords';
import type { ProjectModel } from '../../domain/model';
import type { TimeMapper } from '../../domain/timeMapper';
import type { PreviewInputEvent } from '../../shared/preview';
import { createWavFileWriter } from '../capture/wav';

const RATE = 48_000;

/** Place synthesized click sounds on the kept Output_Time, in bounded one-second chunks. */
export async function synthesizeClickTrack(
  path: string, p: ProjectModel, events: readonly PreviewInputEvent[], time: TimeMapper, signal: AbortSignal,
): Promise<boolean> {
  const config = p.style.clickEffect.sound;
  if (!config.enabled || config.volume === 0) return false;
  const positions = events.flatMap((event) => {
    if (event.type !== 'down' || event.outside || captureToSource(event, p.crop).outside) return [];
    const out = time.toOutput(event.t);
    return out !== null ? [Math.floor(RATE * out)] : [];
  }).sort((a, b) => a - b);
  if (positions.length === 0) return false;
  const tone = clickSoundPcm(config.id, RATE);
  const frames = Math.ceil(time.totalOutput() * RATE);
  const file = createWavFileWriter(path, { channels: 1, sampleRate: RATE });
  let i = 0;
  try {
    for (let start = 0; start < frames; start += RATE) {
      signal.throwIfAborted();
      const end = Math.min(frames, start + RATE);
      const out = new Float32Array(end - start);
      while (i < positions.length && positions[i]! + tone.length <= start) i++;
      for (let k = i; k < positions.length && positions[k]! < end; k++) {
        const click = positions[k]!;
        const from = Math.max(click, start);
        const to = Math.min(end, click + tone.length);
        for (let frame = from; frame < to; frame++) out[frame - start]! += tone[frame - click]! * config.volume;
      }
      file.write(out);
      await setImmediate(undefined, { signal });
    }
    return true;
  } finally {
    file.close();
  }
}
