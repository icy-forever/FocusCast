/**
 * Dev harness for the WebGL2 compositor (`#/dev/compositor`, development builds only). Renders a
 * synthetic screen frame through `createCompositor` with every background, frame and zoom setting
 * adjustable. The canvas is shown at 1 CSS px = 1 device px, so what you see is the actual output.
 *
 * Scripting: the state lives in the hash query (see `harnessState.ts`); after each render
 * `window.__compositorHarness` reports the rendered hash and can return the canvas as a PNG data URL.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { clampViewport, computeLayout } from '../../domain/layout';
import { createCompositor, WALLPAPERS, type Compositor, type FrameContext } from '../../render';
import {
  ASPECTS,
  BACKGROUND_KINDS,
  FILE_IMAGE_KEY,
  harnessHash,
  harnessStyle,
  parseHarnessHash,
  parseSourceSize,
  PHOTO_IMAGE_KEY,
  SHORT_EDGES,
  SOURCE_SIZES,
  DEFAULT_HARNESS_STATE,
  type HarnessState,
} from './harnessState';
import { createTestFrame, createTestPhoto } from './testFrame';
import './CompositorHarness.css';

interface HarnessHandle {
  /** Hash of the last rendered state. */
  renderedHash: string;
  renders: number;
  lastRenderMs: number;
  capture(): string;
}

declare global {
  interface Window {
    __compositorHarness?: HarnessHandle;
  }
}

function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <label className="ch__row">
      <span className="ch__label">{label}</span>
      {children}
      {value !== undefined && <span className="ch__value tnum">{value}</span>}
    </label>
  );
}

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const { label, value, min, max, step, format, onChange } = props;
  return (
    <Row label={label} value={format ? format(value) : String(value)}>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </Row>
  );
}

function Segmented<T extends string | number>(props: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="ch__row">
      <span className="ch__label">{props.label}</span>
      <div className="ch__seg" role="radiogroup" aria-label={props.label}>
        {props.options.map((o) => (
          <button
            key={String(o)}
            type="button"
            role="radio"
            aria-checked={o === props.value}
            className="ch__seg-btn"
            onClick={() => props.onChange(o)}
          >
            {String(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const fixed = (digits: number) => (v: number) => v.toFixed(digits);

export function CompositorHarness() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositorRef = useRef<Compositor | null>(null);
  const [state, setState] = useState<HarnessState>(
    () => parseHarnessHash(window.location.hash) ?? { ...DEFAULT_HARNESS_STATE },
  );
  const [assetVersion, setAssetVersion] = useState(0);
  const [status, setStatus] = useState('');
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);

  const update = useCallback(<K extends keyof HarnessState>(key: K, value: HarnessState[K]) => {
    setState((s) => ({ ...s, [key]: value }));
  }, []);

  // Hash → state (scripted navigation); state → hash without adding history entries.
  useEffect(() => {
    const onHash = () => {
      const next = parseHarnessHash(window.location.hash);
      if (next !== null) setState(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    const hash = harnessHash(state);
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, [state]);

  useEffect(() => {
    const media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = () => setDpr(window.devicePixelRatio || 1);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [dpr]);

  const frame = useMemo(() => {
    const size = parseSourceSize(state.source);
    return createTestFrame(size.width, size.height);
  }, [state.source]);

  // Compositor lifetime, plus a restored-context re-render hook.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    try {
      const compositor = createCompositor(canvas, { preserveDrawingBuffer: true });
      compositor.setImageAsset(PHOTO_IMAGE_KEY, createTestPhoto());
      compositorRef.current = compositor;
      setAssetVersion((v) => v + 1);
    } catch (error) {
      setStatus(String(error));
      return;
    }
    const onRestored = () => setAssetVersion((v) => v + 1);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextrestored', onRestored);
      compositorRef.current?.dispose();
      compositorRef.current = null;
    };
  }, []);

  const ctx = useMemo((): FrameContext => {
    const style = harnessStyle(state);
    const sourceFrame = parseSourceSize(state.source);
    const crop = { left: state.cropL, right: state.cropR, top: state.cropT, bottom: state.cropB };
    const layout = computeLayout({ aspect: style.aspect, sourceFrame, crop, frame: style.frame }, state.edge);
    const viewport = clampViewport({ cx: state.cx, cy: state.cy, scale: state.scale }, layout, style.zoomMode);
    return { layout, viewport, style, crop, sourceFrame, quality: state.quality };
  }, [state]);

  useEffect(() => {
    const compositor = compositorRef.current;
    const canvas = canvasRef.current;
    if (compositor === null || canvas === null) return;
    try {
      const t0 = performance.now();
      compositor.render(state.frame ? frame : null, ctx);
      const ms = performance.now() - t0;
      const hash = harnessHash(state);
      const handle: HarnessHandle = window.__compositorHarness ?? {
        renderedHash: '',
        renders: 0,
        lastRenderMs: 0,
        capture: () => canvas.toDataURL('image/png'),
      };
      handle.renderedHash = hash;
      handle.renders += 1;
      handle.lastRenderMs = ms;
      handle.capture = () => canvas.toDataURL('image/png');
      window.__compositorHarness = handle;
      setStatus(compositor.contextLost ? 'context lost' : `render ${ms.toFixed(1)} ms (CPU)`);
    } catch (error) {
      console.error(error);
      setStatus(String(error));
    }
  }, [ctx, frame, state, assetVersion]);

  const onFile = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const bitmap = await createImageBitmap(file);
    compositorRef.current?.setImageAsset(FILE_IMAGE_KEY, bitmap);
    setState((s) => ({ ...s, bg: 'image', image: 'file' }));
    setAssetVersion((v) => v + 1);
  }, []);

  const benchmark = useCallback(() => {
    const compositor = compositorRef.current;
    if (compositor === null) return;
    const n = 60;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) compositor.render(state.frame ? frame : null, ctx);
    compositor.readPixels(); // waits for the GPU
    setStatus(`benchmark: ${((performance.now() - t0) / n).toFixed(2)} ms/frame incl. upload (${n} frames)`);
  }, [ctx, frame, state.frame]);

  const loseContext = useCallback(() => {
    const gl = canvasRef.current?.getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_lose_context');
    if (!ext) return;
    ext.loseContext();
    setStatus('context lost; restoring in 1 s');
    window.setTimeout(() => ext.restoreContext(), 1000);
  }, []);

  const { canvas: size } = ctx.layout;
  const v = ctx.viewport;

  return (
    <div className="ch">
      <div className="ch__stage">
        <canvas
          ref={canvasRef}
          className="ch__canvas"
          style={{ width: `${size.width / dpr}px`, height: `${size.height / dpr}px` }}
        />
      </div>
      <aside className="ch__panel" aria-label="Compositor settings">
        <h1 className="ch__title">Compositor harness</h1>
        <p className="ch__status tnum" role="status">
          {size.width}×{size.height} · {status}
        </p>

        <section className="ch__section">
          <h2>Canvas</h2>
          <Segmented label="Aspect" options={ASPECTS} value={state.aspect} onChange={(x) => update('aspect', x)} />
          <Segmented label="Short edge" options={SHORT_EDGES} value={state.edge as (typeof SHORT_EDGES)[number]} onChange={(x) => update('edge', x)} />
          <Segmented label="Source" options={SOURCE_SIZES} value={state.source} onChange={(x) => update('source', x)} />
          <Segmented label="Quality" options={['preview', 'export'] as const} value={state.quality} onChange={(x) => update('quality', x)} />
          <Row label="Test frame">
            <input type="checkbox" checked={state.frame} onChange={(e) => update('frame', e.target.checked)} />
          </Row>
        </section>

        <section className="ch__section">
          <h2>Background</h2>
          <Segmented label="Type" options={BACKGROUND_KINDS} value={state.bg} onChange={(x) => update('bg', x)} />
          {state.bg === 'solid' && (
            <Row label="Color">
              <input type="color" value={state.solid} onChange={(e) => update('solid', e.target.value.toUpperCase())} />
            </Row>
          )}
          {state.bg === 'gradient' && (
            <>
              <Slider label="Angle" value={state.angle} min={0} max={360} step={1} format={(a) => `${a}°`} onChange={(x) => update('angle', x)} />
              <Row label="Stops">
                <span className="ch__stops">
                  {state.stops.map((c, i) => (
                    <input
                      key={i}
                      type="color"
                      value={c}
                      onChange={(e) => {
                        const stops = [...state.stops] as HarnessState['stops'];
                        stops[i] = e.target.value.toUpperCase();
                        update('stops', stops);
                      }}
                    />
                  ))}
                </span>
              </Row>
            </>
          )}
          {state.bg === 'wallpaper' && (
            <div className="ch__wallpapers" role="radiogroup" aria-label="Wallpaper">
              {WALLPAPERS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  role="radio"
                  aria-checked={w.id === state.wp}
                  className="ch__swatch"
                  style={{ background: w.swatchCss }}
                  title={`${w.name} (${w.id})`}
                  onClick={() => update('wp', w.id)}
                >
                  <span data-light={w.light}>{w.name}</span>
                </button>
              ))}
            </div>
          )}
          {state.bg === 'image' && (
            <>
              <Segmented label="Image" options={['photo', 'file'] as const} value={state.image} onChange={(x) => update('image', x)} />
              <Row label="File">
                <input type="file" accept="image/*" onChange={(e) => void onFile(e)} />
              </Row>
            </>
          )}
          {state.bg !== 'solid' && (
            <Slider label="Blur" value={state.blur} min={0} max={1} step={0.01} format={pct} onChange={(x) => update('blur', x)} />
          )}
        </section>

        <section className="ch__section">
          <h2>Frame</h2>
          <Slider label="Padding" value={state.padding} min={0} max={0.25} step={0.005} format={pct} onChange={(x) => update('padding', x)} />
          <Slider label="Radius" value={state.radius} min={0} max={0.1} step={0.002} format={pct} onChange={(x) => update('radius', x)} />
          <Slider label="Shadow blur" value={state.shadowBlur} min={0} max={0.2} step={0.002} format={pct} onChange={(x) => update('shadowBlur', x)} />
          <Slider label="Shadow opacity" value={state.shadowOpacity} min={0} max={1} step={0.01} format={pct} onChange={(x) => update('shadowOpacity', x)} />
          <Slider label="Shadow X" value={state.shadowX} min={-0.2} max={0.2} step={0.002} format={pct} onChange={(x) => update('shadowX', x)} />
          <Slider label="Shadow Y" value={state.shadowY} min={-0.2} max={0.2} step={0.002} format={pct} onChange={(x) => update('shadowY', x)} />
          <Slider label="Crop left" value={state.cropL} min={0} max={0.45} step={0.01} format={pct} onChange={(x) => update('cropL', x)} />
          <Slider label="Crop right" value={state.cropR} min={0} max={0.45} step={0.01} format={pct} onChange={(x) => update('cropR', x)} />
          <Slider label="Crop top" value={state.cropT} min={0} max={0.45} step={0.01} format={pct} onChange={(x) => update('cropT', x)} />
          <Slider label="Crop bottom" value={state.cropB} min={0} max={0.45} step={0.01} format={pct} onChange={(x) => update('cropB', x)} />
        </section>

        <section className="ch__section">
          <h2>Camera</h2>
          <Segmented label="Zoom mode" options={['whole', 'content'] as const} value={state.mode} onChange={(x) => update('mode', x)} />
          <Slider label="Scale" value={state.scale} min={1} max={5} step={0.05} format={fixed(2)} onChange={(x) => update('scale', x)} />
          <Slider label="cx" value={state.cx} min={0} max={1} step={0.01} format={fixed(2)} onChange={(x) => update('cx', x)} />
          <Slider label="cy" value={state.cy} min={0} max={1} step={0.01} format={fixed(2)} onChange={(x) => update('cy', x)} />
          <p className="ch__note tnum">
            clamped: cx {v.cx.toFixed(3)} · cy {v.cy.toFixed(3)} · ×{v.scale.toFixed(2)}
          </p>
        </section>

        <section className="ch__section ch__actions">
          <button type="button" className="ch__btn" onClick={benchmark}>
            Benchmark
          </button>
          <button type="button" className="ch__btn" onClick={loseContext}>
            Lose context
          </button>
          <button type="button" className="ch__btn" onClick={() => setState({ ...DEFAULT_HARNESS_STATE })}>
            Reset
          </button>
        </section>
      </aside>
    </div>
  );
}
