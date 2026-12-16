import { decodeBackground } from './backgroundAsset';
import { createScreenTiming } from '../../domain/screenTiming';
import { createCompositor } from '../../render';
import { buildProjectScene } from '../../render/projectScene';

function waitFor(video: HTMLVideoElement, event: 'loadedmetadata' | 'loadeddata' | 'seeked'): Promise<void> {
  return new Promise((done, fail) => {
    const clear = () => {
      clearTimeout(timeout);
      video.removeEventListener(event, yes);
      video.removeEventListener('error', no);
    };
    const yes = () => { clear(); done(); };
    const no = () => { clear(); fail(new Error(`Video decoder stopped before ${event}`)); };
    const timeout = window.setTimeout(no, 8000);
    video.addEventListener(event, yes, { once: true });
    video.addEventListener('error', no, { once: true });
  });
}

async function frameAt(video: HTMLVideoElement, media: number): Promise<void> {
  const desired = Math.max(0, Math.min(media, video.duration - 1e-6));
  if (Math.abs(video.currentTime - desired) > 1e-6) {
    const sought = waitFor(video, 'seeked');
    video.currentTime = desired;
    await sought;
  }
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) await waitFor(video, 'loadeddata');
}

/** Same layout, camera, overlays and compositor as preview, driven frame by frame. */
export async function renderExport(): Promise<void> {
  const media = document.createElement('video');
  media.muted = true;
  media.playsInline = true;
  media.preload = 'auto';
  media.crossOrigin = 'anonymous';
  media.className = 'recorder-video';
  document.body.append(media);
  let compositor: ReturnType<typeof createCompositor> | undefined;
  let webcam: HTMLVideoElement | undefined;
  let backgroundBitmap: ImageBitmap | undefined;
  try {
    const { snapshot, source, shortEdge, fps, width, height, frames, backgroundImage } = await window.api.invoke('export:workerInit');
    const scene = buildProjectScene(snapshot, source.events, source.keys);
    const timing = createScreenTiming(source.screenTiming);
    const metadata = waitFor(media, 'loadedmetadata');
    media.src = source.screen;
    await metadata;
    if (source.webcam) {
      webcam = document.createElement('video');
      webcam.muted = true; webcam.playsInline = true; webcam.preload = 'auto'; webcam.crossOrigin = 'anonymous';
      const meta = waitFor(webcam, 'loadedmetadata');
      webcam.src = source.webcam;
      await meta;
    }
    compositor = createCompositor(new OffscreenCanvas(width, height));
    if (backgroundImage) {
      backgroundBitmap = await decodeBackground(backgroundImage);
      compositor.setImageAsset(backgroundImage.ref, backgroundBitmap);
    }
    for (let i = 0; i < frames; i++) {
      const t = scene.time.toSource(i / fps);
      await frameAt(media, timing.toMedia(t));
      const ctx = scene.frameAt(t, shortEdge, 'export');
      const secondary = webcam && ctx.webcam && t < webcam.duration ? webcam : undefined;
      if (secondary) await frameAt(secondary, t);
      compositor.render(media, ctx, secondary ?? null);
      await window.api.invoke('export:workerFrame', i, compositor.readPixels());
    }
    await window.api.invoke('export:workerDone', true);
  } catch {
    void window.api.invoke('export:workerDone', false).catch(() => undefined);
  } finally {
    compositor?.dispose();
    backgroundBitmap?.close();
    media.removeAttribute('src');
    media.load();
    media.remove();
    webcam?.removeAttribute('src'); webcam?.load();
  }
}
