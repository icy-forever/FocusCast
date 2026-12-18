import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Style } from '../../domain/model';
import { pickPointerStyle } from '../../domain/pointerAppearance';
import { createCompositor } from '../../render';
import { appendPadEvent, createCursorTrialScene, livePadFrame, trialPhase, trialSlate,
  TRIAL_DURATION, TRIAL_FRAME, type LivePadHistory, type PadEvent, type TrialTone } from './cursorTrialScene';

const now = () => performance.now() / 1000;

export function CursorTrial({ style }: { readonly style: Style }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const phase = useRef<HTMLOutputElement>(null);
  const guide = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [opened, setOpened] = useState(false);
  const [hotspot, setHotspot] = useState(false);
  const requestPaint = useRef<() => void>(() => {});
  const [loop, setLoop] = useState(false);
  const [tone, setTone] = useState<TrialTone>('paper');
  const [error, setError] = useState(false);
  const live = useRef({
    history: { recent: [], before: undefined, heldBefore: undefined } as LivePadHistory,
    x: .2, y: .78, inside: true, held: false, phase: '就绪', until: 0,
  });
  const latest = useRef({ style, tone, loop, visible, hotspot }); latest.current = { style, tone, loop, visible, hotspot };
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const observer = new IntersectionObserver((entries) => {
      const shown = entries.some((entry) => entry.isIntersecting);
      setVisible(shown);
      // The inspector can be mounted but hidden while Studio opens the video. Never allocate
      // a second WebGL context merely because the user opened a project.
      if (shown) setOpened(true);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const target = canvas.current;
    if (!target || !opened) return;
    const text = phase.current;
    const marker = guide.current;
    let compositor: ReturnType<typeof createCompositor> | undefined;
    try {
      compositor = createCompositor(target);
      const comp = compositor;
      const slates = { graphite: trialSlate('graphite'), paper: trialSlate('paper') };
      let sample = createCursorTrialScene(latest.current.style.cursor.smoothing, latest.current.style.cursor.idleHide.seconds);
      let structural = latest.current.style.cursor;
      let rq: number | undefined;
      let loopStart: number | undefined;
      const next = () => { if (latest.current.visible && rq === undefined) rq = requestAnimationFrame(paint); };
      const paint = () => {
        rq = undefined;
        if (!latest.current.visible) { loopStart = undefined; return; }
        const t = now(), opts = latest.current, gesture = live.current, c = opts.style.cursor;
        if (c.smoothing !== structural.smoothing || c.idleHide.seconds !== structural.idleHide.seconds) {
          sample = createCursorTrialScene(c.smoothing, c.idleHide.seconds);
          structural = c;
        }
        if (opts.loop) loopStart ??= t; else loopStart = undefined;
        const at = loopStart === undefined ? 0 : (t - loopStart) % TRIAL_DURATION;
        const base = sample.frameAt(at, TRIAL_FRAME.height, 'export', pickPointerStyle(opts.style));
        const frame = opts.loop || !gesture.history.recent.length && !gesture.history.before
          ? base : livePadFrame(base, t, gesture.history, opts.style);
        try { comp.render(slates[opts.tone], frame); } catch { setError(true); return; }
        const label = c.hidden ? '指针已隐藏' : opts.loop ? trialPhase(at) : t < gesture.until ? gesture.phase : gesture.inside ? '急停' : '就绪';
        if (text && text.value !== label) text.value = label;
        target.dataset['trialFrame'] = at.toFixed(3);
        target.dataset['trialPhase'] = label;
        const anchor = frame.pointer?.cursor?.position;
        if (marker) {
          marker.hidden = !opts.hotspot || !anchor;
          if (anchor) { marker.style.left = `${anchor.x * 100}%`; marker.style.top = `${anchor.y * 100}%`; }
        }
        if (opts.loop || t < gesture.until) next();
      };
      requestPaint.current = next;
      const onRestore = () => next();
      target.addEventListener('webglcontextrestored', onRestore);
      next();
      return () => {
        target.removeEventListener('webglcontextrestored', onRestore);
        if (rq !== undefined) cancelAnimationFrame(rq);
        requestPaint.current = () => {};
        comp.dispose();
      };
    } catch {
      compositor?.dispose(); setError(true);
    }
  }, [opened]);
  useEffect(() => { requestPaint.current(); }, [style, tone, loop, visible, hotspot]);

  function event(type: PadEvent['type'], x: number, y: number, wheel = 0) {
    const g = live.current, t = now();
    const outside = x < 0 || x >= 1 || y < 0 || y >= 1;
    const common = { t, x, y, outside };
    const next: PadEvent = type === 'move' ? { ...common, type } : type === 'wheel' ? { ...common, type, dx: 0, dy: wheel }
      : { ...common, type, button: 'left' };
    appendPadEvent(g.history, next);
    g.x = x; g.y = y; g.inside = !outside;
    if (type === 'down') g.held = true;
    if (type === 'up') g.held = false;
    g.phase = type === 'wheel' ? '滚轮' : type === 'down' ? '按压' : type === 'up' ? '回弹' : g.held ? '拖动' : '移动';
    g.until = t + (type === 'move' ? .24 : Math.max(.42, style.clickEffect.duration));
    requestPaint.current();
  }

  function point(e: ReactPointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const;
  }

  return <div className="cursor-studio__trial" data-loop={loop} data-tone={tone}>
    <div className="cursor-studio__trial-bar">
      <span>手感试用</span>
      <div>
        <button type="button" aria-pressed={tone === 'graphite'} aria-label="切换深浅试用底"
          onClick={() => setTone((t) => t === 'paper' ? 'graphite' : 'paper')}>{tone === 'paper' ? '浅底' : '深底'}</button>
        <button type="button" aria-label="试用区显示热点辅助线" aria-pressed={hotspot}
          title="标出实际命中的点，不入成片" onClick={() => setHotspot((v) => !v)}>热点</button>
        <button type="button" aria-pressed={loop} onClick={() => setLoop((v) => !v)}>{loop ? '停止循环' : '循环样片'}</button>
      </div>
    </div>
    <div className="cursor-studio__pad-wrap"><canvas ref={canvas} className="cursor-studio__pad" width={TRIAL_FRAME.width} height={TRIAL_FRAME.height} data-interactive={!error && !loop && !style.cursor.hidden}
      tabIndex={0} aria-label="指针手感试用区；方向键移动，空格按压"
      onPointerMove={(e) => { if (!loop && e.isPrimary) event('move', ...point(e)); }}
      onPointerDown={(e) => {
        if (loop || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        event('down', ...point(e));
      }}
      onPointerUp={(e) => { if (!loop && e.isPrimary && e.button === 0) event('up', ...point(e)); }}
      onPointerLeave={() => { if (!loop && !live.current.held) event('move', -1, -1); }}
      onLostPointerCapture={() => {
        const g = live.current; if (!loop && g.held) event('up', g.x, g.y);
      }}
      onWheel={(e) => {
        if (loop) return;
        const r = e.currentTarget.getBoundingClientRect();
        event('wheel', (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.deltaY);
      }}
      onBlur={() => { if (!loop && live.current.held) event('up', live.current.x, live.current.y); }}
      onKeyDown={(e) => {
        if (loop || e.altKey || e.ctrlKey || e.metaKey) return;
        const g = live.current;
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault(); e.stopPropagation();
          if (!e.repeat) event('down', Math.max(.04, Math.min(.96, g.x)), Math.max(.06, Math.min(.94, g.y)));
        } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault(); e.stopPropagation();
          event('move', Math.max(.04, Math.min(.96, g.x + (e.key === 'ArrowLeft' ? -.045 : e.key === 'ArrowRight' ? .045 : 0))),
            Math.max(.06, Math.min(.94, g.y + (e.key === 'ArrowUp' ? -.07 : e.key === 'ArrowDown' ? .07 : 0))));
        }
      }}
      onKeyUp={(e) => {
        if (!loop && (e.key === ' ' || e.key === 'Enter') && live.current.held) {
          e.preventDefault(); e.stopPropagation(); event('up', live.current.x, live.current.y);
        }
      }} /><span className="cursor-studio__guide" ref={guide} hidden aria-hidden="true" /></div>
    {error ? <small role="status">当前显卡无法绘制试用区；仍可编辑样式。</small> : <div className="cursor-studio__trial-status">
      <span>合成素材 · 不入成片</span><output ref={phase} aria-live="off">就绪</output>
    </div>}
  </div>;
}
