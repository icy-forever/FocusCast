import { useEffect, useRef } from 'react';
import type { TimeMapper } from '../../domain/timeMapper';

/** Eight real frame thumbnails from the existing authorized local media URL. Never reads devices. */
export function VideoStrip({ url, time, playing }: { url: string; time: TimeMapper; playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const completed = useRef<TimeMapper | undefined>(undefined);
  useEffect(() => {
    if (playing || !ref.current || time.totalOutput() <= 0 || completed.current === time) return;
    const target = ref.current;
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.crossOrigin = 'anonymous';
    video.muted = true;
    let index = 0, cancelled = false;
    const cap = 8, width = target.width / cap;
    const painter = target.getContext('2d');
    // Sample at midpoints on the edited timeline, never the end frame of the media.
    const next = () => {
      if (cancelled || !painter || index >= cap) return;
      if (!video.videoWidth || !Number.isFinite(video.duration)) return;
      const t = Math.min(Math.max(0, video.duration - .01), time.toSource(time.totalOutput() * (index + .5) / cap));
      if (Math.abs(video.currentTime - t) < .001 && video.readyState >= 2) paint();
      else video.currentTime = t;
    };
    const paint = () => {
      if (cancelled || !painter || index >= cap || video.readyState < 2) return;
      const h = Math.min(video.videoHeight, video.videoWidth * target.height / width);
      const w = Math.min(video.videoWidth, video.videoHeight * width / target.height);
      painter.drawImage(video, (video.videoWidth - w)/2, (video.videoHeight - h)/2, w, h,
        index * width, 0, width - 1, target.height);
      index++;
      if (index === cap) { completed.current = time; video.removeAttribute('src'); video.load(); }
      else next();
    };
    video.addEventListener('loadedmetadata', next);
    video.addEventListener('seeked', paint);
    const schedule = window.setTimeout(() => {
      painter?.clearRect(0,0,target.width,target.height);
      video.src = url;
    }, 350);
    return () => {
      cancelled = true; clearTimeout(schedule);
      video.removeEventListener('loadedmetadata',next);
      video.removeEventListener('seeked',paint);
      video.removeAttribute('src'); video.load();
    };
  }, [url, time, playing]);
  return <canvas ref={ref} className="timeline__filmstrip" width={768} height={38} aria-hidden="true" />;
}
