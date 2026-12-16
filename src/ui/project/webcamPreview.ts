/**
 * The screen owns time. The already recorded muted webcam track is a secondary decoder.
 * Never show a stale frame after a jump; paused edits redraw when the new frame arrives.
 */
export function createWebcamPreview(video: HTMLVideoElement, redraw: () => void) {
  let pending: number | undefined;
  let queued = 0;
  const ready = () => {
    if (video.seeking) return;
    pending = undefined;
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(redraw);
  };
  video.addEventListener('seeked', ready);
  video.addEventListener('loadeddata', ready);
  return {
    at(t: number, playing: boolean, speed: number): HTMLVideoElement | null {
      if (video.error || video.readyState < 1 || !Number.isFinite(video.duration) || t >= video.duration) {
        video.pause();
        return null;
      }
      const wanted = Math.max(0, t);
      const tolerance = playing ? 0.10 : 0.012;
      if (Math.abs(video.currentTime - wanted) > tolerance) {
        if (pending === undefined || Math.abs(pending - wanted) > 0.16) {
          pending = wanted;
          video.currentTime = wanted;
        }
      }
      if (playing && !video.seeking) {
        if (video.playbackRate !== speed) video.playbackRate = speed;
        if (video.paused) void video.play().catch(() => undefined);
      } else video.pause();
      return !video.seeking && video.readyState >= 2 && pending === undefined ? video : null;
    },
    dispose() {
      cancelAnimationFrame(queued);
      video.removeEventListener('seeked', ready);
      video.removeEventListener('loadeddata', ready);
      video.pause();
    },
  };
}
