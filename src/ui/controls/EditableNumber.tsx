import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState,
  type CSSProperties, type Ref } from 'react';
import { dragNumber, keyNumber, numberGesture, type NumberGesture, type NumericRange } from './numberGesture';
import './EditableNumber.css';

export interface NumberEditorHandle {
  /** Returns true only if an active gesture or explicit-value editor was dismissed. */
  cancel(): boolean;
}

interface Props extends NumericRange {
  readonly label: string;
  readonly unit?: string;
  readonly value: number;
  readonly reset: number;
  readonly disabled?: boolean;
  readonly editorRef?: Ref<NumberEditorHandle>;
  readonly onPreview: (draft: number | undefined) => void;
  readonly onCommit: (value: number) => void;
}

interface Drag {
  readonly pointer: number;
  readonly width: number;
  readonly target: HTMLDivElement;
  captureRequested: boolean;
  captured: boolean;
  data: NumberGesture;
}

/** Shared transactional control. Numeric text is explicitly confirmed; keyboard steps commit once. */
export function EditableNumber({ label, unit = '', value, reset, min, max, step, disabled, editorRef, onPreview, onCommit }: Props) {
  const labelId = useId();
  const helpId = useId();
  const slider = useRef<HTMLInputElement>(null);
  const precise = useRef<HTMLInputElement>(null);
  const gesture = useRef<Drag | null>(null);
  const editing = useRef(false);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState<number>();
  const [error, setError] = useState('');
  const range = { min, max, step };
  const display = draft ?? value;
  const text = (n: number) => `${n}${unit}`;

  const endDrag = useCallback((commit: boolean) => {
    const g = gesture.current;
    if (!g) return false;
    // Native pointerup/pointercancel releases capture. Explicitly releasing here may
    // queue a stale lostpointercapture for the same mouse pointer on its next press.
    gesture.current = null;
    setDraft(undefined);
    if (commit && g.data.value !== g.data.start) onCommit(g.data.value);
    onPreview(undefined);
    return true;
  }, [onCommit, onPreview]);
  const endInput = useCallback((focus: boolean) => {
    if (!editing.current) return false;
    editing.current = false;
    setTyping(false);
    setError('');
    if (focus) slider.current?.focus({ preventScroll: true });
    return true;
  }, []);
  const cancel = useCallback(() => {
    const drag = endDrag(false);
    return endInput(false) || drag;
  }, [endDrag, endInput]);
  useImperativeHandle(editorRef, () => ({ cancel }), [cancel]);
  useEffect(() => {
    const blur = () => { cancel(); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inField = editing.current;
      if (cancel()) {
        e.preventDefault();
        e.stopPropagation();
        if (inField) slider.current?.focus({ preventScroll: true });
      }
    };
    const move = (e: PointerEvent) => {
      const g = gesture.current;
      if (!g || g.pointer !== e.pointerId) return;
      if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) { endDrag(false); return; }
      // Some browsers deliver the prior pointer's pending lostcapture between a new
      // press and its first move. Acquire only when the new gesture actually moves.
      if (!g.captureRequested) {
        try {
          g.target.setPointerCapture(e.pointerId);
          g.captureRequested = true;
        } catch {
          endDrag(false);
          return;
        }
      }
      const next = dragNumber(g.data, e.clientX, g.width, e.shiftKey, { min, max, step });
      if (g.data.value !== next.value) { setDraft(next.value); onPreview(next.value); }
      g.data = next;
    };
    const up = (e: PointerEvent) => { if (gesture.current?.pointer === e.pointerId) endDrag(true); };
    const lost = (e: PointerEvent) => { if (gesture.current?.pointer === e.pointerId) endDrag(false); };
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', lost, true);
    return () => {
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', lost, true);
    };
  }, [cancel, endDrag, min, max, step, onPreview]);
  useEffect(() => { if (disabled) cancel(); }, [cancel, disabled]);
  useEffect(() => {
    if (gesture.current && gesture.current.data.start !== value) endDrag(false);
  }, [endDrag, value]);
  useEffect(() => () => onPreview(undefined), [onPreview]);
  useLayoutEffect(() => {
    if (typing) { precise.current?.focus({ preventScroll: true }); precise.current?.select(); }
  }, [typing]);

  const startInput = () => {
    if (disabled) return;
    endDrag(false);
    editing.current = true;
    setTyping(true);
  };
  const resetValue = (event: React.MouseEvent) => {
    if (disabled) return;
    event.preventDefault();
    cancel();
    if (value !== reset) onCommit(reset);
  };
  const applyExact = () => {
    const next = precise.current?.valueAsNumber;
    if (next === undefined || !Number.isFinite(next) || next < min || next > max) {
      setError(`请输入 ${min} 到 ${max}。`); return;
    }
    endInput(true);
    if (next !== value) onCommit(next);
  };
  return <div className="editable-number" data-draft={draft !== undefined}>
    <div className="editable-number__line" onBlur={(e) => {
      if (editing.current && !e.currentTarget.contains(e.relatedTarget)) endInput(false);
    }}>
      <label htmlFor={labelId} className="editable-number__label">{label}</label>
      <div className="editable-number__rail" data-disabled={Boolean(disabled)} title="拖动 · Shift 微调 · 双击输入 · 右键复位"
        onPointerDown={(e) => {
          if (e.button !== 0 || gesture.current || disabled) return;
          e.preventDefault();
          const target = e.currentTarget;
          slider.current?.focus({ preventScroll: true });
          if (editing.current) endInput(false);
          gesture.current = { pointer: e.pointerId, width: Math.max(1, target.clientWidth - 14),
            target, captureRequested: false, captured: false, data: numberGesture(value, e.clientX) };
        }}
        onGotPointerCapture={(e) => {
          const g = gesture.current;
          if (g?.captureRequested && g.pointer === e.pointerId) g.captured = true;
        }}
        onLostPointerCapture={(e) => {
          const g = gesture.current;
          if (g?.captured && g.pointer === e.pointerId && !e.currentTarget.hasPointerCapture(e.pointerId)) endDrag(false);
        }}
        onDoubleClick={startInput} onContextMenu={resetValue}>
        {/* Keep native keyboard/AT semantics without competing with native thumb pointer capture. */}
        <input ref={slider} id={labelId} className="editable-number__slider" type="range" aria-describedby={helpId}
          min={min} max={max} step="any" value={display} aria-valuetext={text(display)} disabled={disabled}
          style={{ '--value-position': `${100 * (display - min) / (max - min)}%` } as CSSProperties}
          onBlur={() => endDrag(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); startInput(); return; }
            if (gesture.current || e.altKey || e.ctrlKey || e.metaKey) return;
            const next = keyNumber(value, e.key, e.shiftKey, range);
            if (next !== undefined) { e.preventDefault(); if (next !== value) onCommit(next); }
          }}
          onChange={(e) => {
            const v = e.currentTarget.valueAsNumber;
            if (!gesture.current && Number.isFinite(v) && v >= min && v <= max && v !== value) onCommit(v);
          }} />
      </div>
      {typing ? <form className="editable-number__exact" onSubmit={(e) => { e.preventDefault(); applyExact(); }} noValidate>
        <input type="number" ref={precise} min={min} max={max} step="any" defaultValue={value}
          aria-label={`${label}精确值`} aria-invalid={Boolean(error)} aria-describedby={helpId}
          onChange={() => setError('')}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyExact(); }
          }} />
        <button type="submit" aria-label="应用精确值">应用</button>
      </form> : <button type="button" className="editable-number__value" disabled={disabled} onClick={startInput}
        aria-label={`输入${label}：${text(display)}`} title="点击输入精确值 · 右键复位" onContextMenu={resetValue}>
          <span>{String(display).replace(/^-/,"−")}</span><small>{unit}</small>
        </button>}
    </div>
    <small id={helpId} className="editable-number__help">
      {draft !== undefined ? '临时预览 · 松手保存，Esc 放弃'
        : '拖动 · Shift 微调 · 双击或按 Enter 输入 · 右键复位'}
    </small>
    {error && <small className="editable-number__error" role="alert">{error}</small>}
  </div>;
}
