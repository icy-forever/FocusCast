import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ColorSchema, type Style } from '../../domain/model';
import { CURSOR_HOTSPOT, CURSOR_PRESS, CURSOR_SIZE } from '../../domain/model/cursorSize';
import { applyPointerStylePatch, DEFAULT_HOTSPOT, pointerPresetPatch, resolveCursorAppearance,
  type CursorSkin, type PointerStylePatch } from '../../domain/pointerAppearance';
import type { PresetList, PresetResult } from '../../shared/presets';
import { POINTER_PATHS } from '../../render/pointerGlyph';
import { EditableNumber, type NumberEditorHandle } from '../controls/EditableNumber';
import { CursorTrial } from './CursorTrial';
import './CursorStudio.css';

interface CursorStudioProps {
  readonly style: Style;
  readonly disabled?: boolean;
  readonly editorRef?: Ref<NumberEditorHandle>;
  readonly onPreview?: (draft: PointerStylePatch | undefined) => void;
  readonly onCommit: (patch: PointerStylePatch) => void;
}

const SKINS: readonly { id: CursorSkin; label: string; note: string }[] = [
  { id: 'dart', label: '落针', note: '几何剪切尖端' },
  { id: 'system', label: '经典箭头', note: '近似系统形状，不是原主题' },
  { id: 'dot', label: '圆点', note: '以圆心命中' },
  { id: 'ring', label: '取景环', note: '留出中心，适合教学' },
];
const LEGACY = { macos: '旧版 macOS 近似', windows: '旧版 Windows 近似' } as const;
const SKIN_NAMES: Record<CursorSkin, string> = {
  dart: '落针', system: '经典箭头', dot: '圆点', ring: '取景环', ...LEGACY,
};

type Stage = (id: string, patch: PointerStylePatch | undefined) => void;
type Register = (id: string, handle: NumberEditorHandle | null) => void;
interface Setting {
  readonly id: string;
  readonly label: string;
  readonly unit?: string;
  readonly min: number; readonly max: number; readonly step: number;
  readonly get: (s: Style) => number;
  readonly reset: (s: Style) => number;
  readonly put: (s: Style, v: number) => PointerStylePatch;
}
const N: Record<'size' | 'smoothing' | 'tilt' | 'shadow' | 'hotX' | 'hotY' | 'press' | 'duration' | 'idle', Setting> = {
  size: { id: 'size', label: '指针大小', unit: '×', ...CURSOR_SIZE, step: .01,
    get: (s) => s.cursor.size, reset: () => CURSOR_SIZE.initial, put: (_s, size) => ({ cursor: { size } }) },
  shadow: { id: 'shadow', label: '阴影', unit: '%', min: 0, max: 100, step: 1,
    get: (s) => resolveCursorAppearance(s.cursor, 'arrow').shadow * 100,
    reset: (s) => resolveCursorAppearance({ ...s.cursor, shadow: undefined }, 'arrow').shadow * 100,
    put: (_s, v) => ({ cursor: { shadow: v / 100 } }) },
  hotX: { id: 'hot-x', label: '热点 X', unit: ' px', ...CURSOR_HOTSPOT, step: .25,
    get: (s) => s.cursor.hotspot?.x ?? 0, reset: () => 0,
    put: (s, x) => ({ cursor: { hotspot: { ...s.cursor.hotspot ?? DEFAULT_HOTSPOT, x } } }) },
  hotY: { id: 'hot-y', label: '热点 Y', unit: ' px', ...CURSOR_HOTSPOT, step: .25,
    get: (s) => s.cursor.hotspot?.y ?? 0, reset: () => 0,
    put: (s, y) => ({ cursor: { hotspot: { ...s.cursor.hotspot ?? DEFAULT_HOTSPOT, y } } }) },
  smoothing: { id: 'smoothing', label: '轨迹平滑', unit: '%', min: 0, max: 100, step: 1,
    get: (s) => s.cursor.smoothing, reset: () => 60, put: (_s, smoothing) => ({ cursor: { smoothing } }) },
  tilt: { id: 'tilt', label: '最大倾斜', unit: '°', min: 0, max: 30, step: 1,
    get: (s) => s.cursor.tilt.maxDeg, reset: () => 15, put: (s, maxDeg) => ({ cursor: { tilt: { ...s.cursor.tilt, maxDeg } } }) },
  press: { id: 'press', label: '按压收缩与回弹', unit: '%', min: CURSOR_PRESS.min * 100, max: CURSOR_PRESS.max * 100, step: 1,
    get: (s) => (s.cursor.press ?? CURSOR_PRESS.initial) * 100, reset: () => CURSOR_PRESS.initial * 100,
    put: (_s, v) => ({ cursor: { press: v / 100 } }) },
  duration: { id: 'duration', label: '点击效果时长', unit: ' 秒', min: .2, max: 1, step: .05,
    get: (s) => s.clickEffect.duration, reset: () => .4, put: (_s, duration) => ({ clickEffect: { duration } }) },
  idle: { id: 'idle', label: '闲置时间', unit: ' 秒', min: 1, max: 10, step: .5,
    get: (s) => s.cursor.idleHide.seconds, reset: () => 3,
    put: (s, seconds) => ({ cursor: { idleHide: { ...s.cursor.idleHide, seconds } } }) },
};

interface Common {
  style: Style;
  disabled?: boolean | undefined;
  commit: (patch: PointerStylePatch) => void;
  stage: Stage;
  register: Register;
}

function Numeric({ setting, style, disabled, commit, stage, register }: Common & { setting: Setting }) {
  const latest = useRef(style); latest.current = style;
  const onPreview = useCallback((draft: number | undefined) => {
    stage(setting.id, draft === undefined ? undefined : setting.put(latest.current, draft));
  }, [stage, setting]);
  const onCommit = useCallback((v: number) => commit(setting.put(latest.current, v)), [commit, setting]);
  const editorRef = useCallback((e: NumberEditorHandle | null) => register(setting.id, e), [register, setting.id]);
  return <div className="cursor-studio__numeric" data-field={setting.id}>
    <EditableNumber label={setting.label} min={setting.min} max={setting.max}
      reset={setting.reset(style)} value={setting.get(style)} unit={setting.unit ?? ''} step={setting.step}
      onPreview={onPreview} onCommit={onCommit} disabled={Boolean(disabled)} editorRef={editorRef} />
  </div>;
}

const INKS=['#F5F3EB','#C2C2B8','#807E75','#191510','#121315','#FF6838','#F9B651','#C5D797','#79BDD1','#DF97AB'] as const;

type ColorKey = 'fill' | 'stroke' | 'leftColor' | 'rightColor';
const COLORS: Record<ColorKey, string> = { fill: '填充色', stroke: '描边色', leftColor: '左键效果色', rightColor: '右键效果色' };
function ColorField({ field, style, disabled, commit, stage, register }: Common & { field: ColorKey }) {
  const auto = field === 'fill' || field === 'stroke';
  const label = COLORS[field], id = useId();
  const value = field === 'fill' || field === 'stroke'
    ? resolveCursorAppearance(style.cursor, 'arrow')[field] : style.clickEffect[field];
  const [draft, setDraft] = useState<string>();
  const [palette,setPalette] = useState(false);
  const swatch = useRef<HTMLButtonElement>(null);
  const draftRef = useRef<string | undefined>(undefined);
  const put = (v: string | undefined): PointerStylePatch => auto ? { cursor: { [field]: v } }
    : v === undefined ? {} : { clickEffect: { [field]: v } };
  const update = (next: string) => {
    draftRef.current = next; setDraft(next);
    const color = ColorSchema.safeParse(next.trim());
    stage(field, color.success ? put(color.data.toUpperCase()) : undefined);
  };
  const cancel = useCallback(() => {
    if (draftRef.current === undefined) return false;
    draftRef.current = undefined; setDraft(undefined); stage(field, undefined); return true;
  }, [field, stage]);
  useEffect(() => {
    register(field, { cancel });
    return () => { register(field, null); stage(field, undefined); };
  }, [field, register, cancel, stage]);
  const current = ColorSchema.safeParse((draft ?? value).trim());
  const valid = current.success;
  return <div className="cursor-studio__color" onBlur={(e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) { cancel();setPalette(false); }
  }}>
    <label htmlFor={id}>{label}</label>
    <button type="button" className="cursor-studio__swatch" style={{ background: current.success ? current.data : value }}
      ref={swatch} disabled={disabled} aria-label={`选择${label}`} aria-expanded={palette}
      onClick={()=>setPalette(!palette)} onKeyDown={(e)=>{if(e.key==='Escape'&&palette){e.stopPropagation();setPalette(false);}}} />
    <input id={id} type="text" inputMode="text" value={draft ?? value} maxLength={9} spellCheck={false}
      aria-invalid={!valid} disabled={disabled} onChange={(e) => update(e.currentTarget.value)}
      title="#RRGGBB 或 #RRGGBBAA，回车确认"
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault(); e.stopPropagation();
          if (draft !== undefined && current.success) { commit(put(current.data.toUpperCase())); cancel(); }
        } else if (e.key === 'Escape' && cancel()) { e.preventDefault(); e.stopPropagation(); }
      }} />
    {draft !== undefined ? <button type="button" disabled={!valid || disabled} onClick={() => {
      if (current.success) { commit(put(current.data.toUpperCase())); cancel(); }
    }}>应用</button> : auto && style.cursor[field] !== undefined && <button type="button" className="cursor-studio__reset" disabled={disabled}
      onClick={() => commit(put(undefined))}>复位</button>}
    {palette && <div className="cursor-studio__palette" role="group" aria-label={`${label}色样`}
      onKeyDown={(e)=>{if(e.key==='Escape'){e.stopPropagation();setPalette(false);swatch.current?.focus();}}}>
      {INKS.map((ink)=><button type="button" key={ink} style={{ background:ink }} title={ink} aria-label={ink}
        aria-pressed={ink===value.toUpperCase()} onClick={()=>{commit(put(ink));cancel();setPalette(false);swatch.current?.focus();}} />)}
    </div>}
    {!valid && <small role="status">请输入 #RRGGBB 或 #RRGGBBAA。</small>}
  </div>;
}

function SkinGlyph({ skin, style }: { readonly skin: CursorSkin; readonly style: Style }) {
  const a = resolveCursorAppearance({ ...style.cursor, style: skin }, 'arrow');
  const tip = a.glyph === 'arrow' || a.glyph === 'dart';
  return <svg width="36" height="33" viewBox={tip ? '-8 -4 36 33' : '-18 -16 36 33'} aria-hidden="true">
    <path d={POINTER_PATHS[a.glyph]} fillRule="evenodd" fill={a.fill} stroke={a.stroke} strokeWidth={a.glyph === 'ring' ? 1.35 : 2} strokeLinejoin="round" />
  </svg>;
}

const neutralPresets: PresetList = { presets: [], defaultId: null };

function CursorPresets({ style, disabled, commit }: Pick<Common, 'style' | 'disabled' | 'commit'>) {
  const [open, setOpen] = useState(false), [list, setList] = useState(neutralPresets);
  const [name, setName] = useState(''), [selected, setSelected] = useState(''), [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const item = list.presets.find((preset) => preset.id === selected) ?? list.presets[0];
  const busyRef = useRef(false);
  function run(request: () => Promise<PresetResult>, success?: string) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNotice('');
    void request().then((result) => {
      if (!result.ok) { setNotice(result.message); return; }
      setList(result.list);
      if (success) {
        const latest = result.list.presets.at(-1);
        if (latest) setSelected(latest.id);
        setName(''); setNotice(success);
      }
    }, () => setNotice('无法访问本机预设，请稍后重试。')).finally(() => { busyRef.current = false; setBusy(false); });
  }
  useEffect(() => { if (open) run(() => window.api.invoke('preset:list')); }, [open]);
  return <details className="cursor-studio__reveal" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>跨工程复用</summary>
    <div className="cursor-studio__preset">
      <label>本机预设 <select value={item?.id ?? ''} onChange={(e) => setSelected(e.currentTarget.value)}
        disabled={busy || disabled || !item}>
        {list.presets.map((p) => <option key={p.id} value={p.id}>{p.name}{p.builtin ? '（内置）' : ''}</option>)}
      </select></label>
      <button type="button" disabled={busy || disabled || !item} onClick={() => {
        if (!item) return;
        commit(pointerPresetPatch(item.style, style));
        setNotice('只套用指针和点击外观；保留此工程的背景、剪辑和音效。');
      }}>仅套用指针</button>
      <label>预设名称 <input type="text" placeholder="例如：浅底教学" maxLength={80} value={name} disabled={disabled}
        onChange={(e) => setName(e.currentTarget.value)} /></label>
      <button type="button" disabled={busy || disabled || !name.trim()}
        onClick={() => run(() => window.api.invoke('preset:mutate', { type: 'save', name: name.trim(), style }),
          '已保存完整样式。另一个工程可只套用指针。')}>保存当前样式</button>
      <small>JSON 导入、导出、删除由工作台的「样式预设」统一管理。</small>
      {notice && <small role="status">{notice}</small>}
    </div>
  </details>;
}

/** Official pointer inspector, using the same number gesture and WebGL pass as the editor. */
export function CursorStudio({ style, disabled, editorRef, onPreview, onCommit }: CursorStudioProps) {
  const titleId = useId();
  const settings = useRef(new Map<string, NumberEditorHandle>());
  const draftKey = useRef<string | undefined>(undefined);
  const active = useRef({ onPreview, onCommit, disabled }); active.current = { onPreview, onCommit, disabled };
  const [draft, setDraft] = useState<PointerStylePatch>();
  const appearance = applyPointerStylePatch(style, draft);
  const stage = useCallback<Stage>((id, patch) => {
    if (patch === undefined && draftKey.current !== id) return;
    if (patch !== undefined && active.current.disabled) return;
    draftKey.current = patch === undefined ? undefined : id;
    setDraft(patch);
    // These need new precomputed curves/envelopes. Keep their draft in the tiny pad;
    // only confirmation invalidates the matching project-scene dependency.
    if (id === 'smoothing' || id === 'idle') active.current.onPreview?.(undefined);
    else active.current.onPreview?.(patch);
  }, []);
  const register = useCallback<Register>((id, handle) => {
    if (handle) settings.current.set(id, handle); else settings.current.delete(id);
  }, []);
  const cancel = useCallback(() => {
    let stopped = false;
    for (const handle of settings.current.values()) stopped = handle.cancel() || stopped;
    const key = draftKey.current;
    if (key) { stage(key, undefined); stopped = true; }
    return stopped;
  }, [stage]);
  useImperativeHandle(editorRef, () => ({ cancel }), [cancel]);
  useEffect(() => { if (disabled) cancel(); }, [cancel, disabled]);
  useEffect(() => () => {
    if (draftKey.current) active.current.onPreview?.(undefined);
  }, []);
  const commit = useCallback((patch: PointerStylePatch) => {
    if (!active.current.disabled) active.current.onCommit(patch);
  }, []);
  const common = { style, disabled, commit, stage, register };
  const chosen = appearance.cursor.style;
  const current = style.cursor.style;
  return <section className="cursor-studio" aria-labelledby={titleId} data-live-look={Boolean(onPreview)}>
    <header className="cursor-studio__head">
      <div><p>CURSOR STUDIO</p><h2 id={titleId}>指针工作室</h2></div>
      <button type="button" className="cursor-studio__visibility" role="switch" aria-label="显示指针" aria-checked={!style.cursor.hidden} disabled={disabled}
        onClick={() => commit({ cursor: { hidden: !style.cursor.hidden } })}><i className="studio-switch" aria-hidden="true" />{style.cursor.hidden ? '已隐藏' : '显示中'}</button>
    </header>
    <CursorTrial style={appearance} />
    <div className="cursor-studio__skins" role="group" aria-label="指针皮肤">
      {SKINS.map(({ id, label, note }) => <button type="button" key={id} aria-pressed={id === current} title={note}
        disabled={disabled} onClick={() => { cancel(); commit({ cursor: { style: id } }); }}>
        <SkinGlyph skin={id} style={appearance} /><span>{label}</span></button>)}
    </div>
    <p className="cursor-studio__note" title="文本、手形、等待、缩放用内置图形，不读取系统主题。">
      {current in LEGACY ? SKIN_NAMES[chosen] : '内置形状 · 不读取系统主题'}
    </p>
    <Numeric {...common} setting={N.size} />
    <details className="cursor-studio__reveal">
      <summary>颜色、热点与旧版皮肤</summary>
      <details className="cursor-studio__legacy-list"><summary>旧版皮肤</summary>
      <div className="cursor-studio__legacy" role="group" aria-label="旧版指针皮肤">
        {(['macos', 'windows'] as const).map((id) => <button type="button" key={id}
          aria-pressed={current === id} disabled={disabled} onClick={() => { cancel(); commit({ cursor: { style: id } }); }}>
          {LEGACY[id]}</button>)}
      </div></details>
      <ColorField {...common} field="fill" /><ColorField {...common} field="stroke" />
      <Numeric {...common} setting={N.shadow} />
      <div className="cursor-studio__subline">热点偏移 <span title="更改图标的命中点，不移动原始点击位置" aria-label="更改图标的命中点，不移动原始点击位置">ⓘ</span></div>
      <Numeric {...common} setting={N.hotX} /><Numeric {...common} setting={N.hotY} />
    </details>
    <details className="cursor-studio__reveal">
      <summary>移动与点击反馈</summary>
      <Numeric {...common} setting={N.smoothing} />
      <small>平滑、闲置时长先在试用区预览；确认后重算正式轨迹或淡出曲线。</small>
      <div className="cursor-studio__flags">
        <label><input type="checkbox" checked={style.cursor.tilt.enabled} disabled={disabled}
          onChange={(e) => commit({ cursor: { tilt: { ...style.cursor.tilt, enabled: e.currentTarget.checked } } })} />动态倾斜</label>
        <label><input type="checkbox" checked={style.cursor.motionBlur} disabled={disabled}
          onChange={(e) => commit({ cursor: { motionBlur: e.currentTarget.checked } })} />移动拖尾</label>
      </div>
      {style.cursor.tilt.enabled && <Numeric {...common} setting={N.tilt} />}
      <Numeric {...common} setting={N.press} />
      <label className="cursor-studio__idle"><input type="checkbox" checked={style.cursor.idleHide.enabled} disabled={disabled}
        onChange={(e) => commit({ cursor: { idleHide: { ...style.cursor.idleHide, enabled: e.currentTarget.checked } } })} />闲置自动隐藏</label>
      {style.cursor.idleHide.enabled && <Numeric {...common} setting={N.idle} />}
      <div className="cursor-studio__effects" role="group" aria-label="点击效果">
        {([['none', '无效果'], ['ripple', '波纹'], ['solid', '实心']] as const).map(([id, title]) =>
          <button type="button" key={id} aria-pressed={style.clickEffect.style === id} disabled={disabled}
            onClick={() => commit({ clickEffect: { style: id } })}>{title}</button>)}
      </div>
      {style.clickEffect.style !== 'none' && <>
        <Numeric {...common} setting={N.duration} />
        <ColorField {...common} field="leftColor" /><ColorField {...common} field="rightColor" />
      </>}
    </details>
    <CursorPresets style={style} disabled={disabled} commit={commit} />
  </section>;
}
