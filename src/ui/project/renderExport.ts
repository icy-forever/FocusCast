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
  try {
    const { snapshot, source, shortEdge, fps, width, height, frames } = await window.api.invoke('export:workerInit');
    const scene = buildProjectScene(snapshot, source.events);
    const timing = createScreenTiming(source.screenTiming);
    const metadata = waitFor(media, 'loadedmetadata');
    media.src = source.screen;
    await metadata;
    compositor = createCompositor(new OffscreenCanvas(width, height));
    for (let i = 0; i < frames; i++) {
      const t = scene.time.toSource(i / fps);
      await frameAt(media, timing.toMedia(t));
      compositor.render(media, scene.frameAt(t, shortEdge, 'export'));
      await window.api.invoke('export:workerFrame', i, compositor.readPixels());
    }
    await window.api.invoke('export:workerDone', true);
  } catch {
    void window.api.invoke('export:workerDone', false).catch(() => undefined);
  } finally {
    compositor?.dispose();
    media.removeAttribute('src');
    media.load();
    media.remove();
  }
}
