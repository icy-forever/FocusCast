import { useEffect, useRef, useState } from 'react';

interface Props { readonly mic: boolean; readonly camera: boolean; readonly micId: string; readonly cameraId: string }

/** A separate user-triggered, local-only preview. It never writes files or routes mic to speakers. */
export function AvSettingsPreview({ mic, camera, micId, cameraId }: Props) {
  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState('');
  const picture = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!active || (!mic && !camera)) return;
    let alive = true;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let frame = 0;
    const video = picture.current;
    const request = navigator.mediaDevices?.getUserMedia({
      audio: mic ? (micId ? { deviceId: { exact: micId } } : true) : false,
      video: camera ? (cameraId ? { deviceId: { exact: cameraId } } : true) : false,
    });
    if (!request) {
      setProblem('此平台不能预览本机设备。');
      return;
    }
    void request.then(async (value) => {
      if (!alive) { for (const track of value.getTracks()) track.stop(); return; }
      stream = value;
      if (camera && video) {
        video.srcObject = value;
        await video.play().catch(() => undefined);
      }
      if (!alive) return;
      setPlaying(true);
      if (mic) {
        context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(value).connect(analyser);
        void context.resume().catch(() => undefined);
        const values = new Float32Array(analyser.fftSize);
        let last = 0;
        const meter = (now: number) => {
          if (!alive) return;
          if (now - last > 50) {
            analyser.getFloatTimeDomainData(values);
            let squares = 0;
            for (const n of values) squares += n * n;
            setLevel(Math.min(1, 4 * Math.sqrt(squares / values.length)));
            last = now;
          }
          frame = requestAnimationFrame(meter);
        };
        frame = requestAnimationFrame(meter);
      }
    }).catch((error: unknown) => {
      if (!alive) return;
      const kind = error instanceof DOMException ? error.name : '';
      if (kind === 'NotAllowedError' || kind === 'SecurityError') {
        setProblem('未获得设备权限。可在系统隐私设置中允许访问，或只录制屏幕。');
      } else if (kind === 'NotFoundError' || kind === 'OverconstrainedError') {
        setProblem('设备不可用。请重新连接、改选设备，或只录制屏幕。');
      } else setProblem('无法预览。设备可能正被其他应用占用。');
    });
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (context) void context.close().catch(() => undefined);
      if (video) { video.pause(); video.srcObject = null; }
    };
  }, [active, mic, camera, micId, cameraId]);
  if (!mic && !camera) return null;
  const toggle = () => { setActive(!active); setPlaying(false); setProblem(''); setLevel(0); };
  return <div className="recording-controls__avPreview">
    <button type="button" onClick={toggle}>{active ? '关闭设备预览' : '试一下设备'}</button>
    {active && camera && <video muted playsInline aria-label="仅本地摄像头预览" ref={picture} />}
    {active && playing && mic && <label>麦克风电平 <meter min={0} max={1} value={level} /></label>}
    {active && !playing && !problem && <p role="status">等待设备就绪…</p>}
    {problem && <p role="alert">{problem}</p>}
  </div>;
}
