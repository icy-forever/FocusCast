import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { placeRecorderPopover } from './popoverGeometry';

interface Props {
  readonly id: string;
  readonly title: string;
  readonly anchor: HTMLButtonElement;
  readonly dock: HTMLElement;
  readonly onClose: (restoreFocus: boolean) => void;
  readonly children: ReactNode;
}

export function RecorderPopover({ id, title, anchor, dock, onClose, children }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [position, setPosition] = useState<ReturnType<typeof placeRecorderPopover>>();
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    let frame = 0;
    let previous: string | undefined;
    const place = () => {
      const result = placeRecorderPopover({ width: window.innerWidth, height: window.innerHeight },
        anchor.getBoundingClientRect(), dock.getBoundingClientRect(), 304, element.scrollHeight + 2);
      const next = JSON.stringify(result);
      if (next !== previous) { previous = next; setPosition(result); }
    };
    const schedule = () => { window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(place); };
    const observer = new ResizeObserver(schedule);
    observer.observe(dock);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    const outside = (e: Event) => {
      if (e.target instanceof Node && !element.contains(e.target) && !anchor.contains(e.target)) close.current(false);
    };
    document.addEventListener('pointerdown', outside, true);
    const keys = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current(true); }
    };
    document.addEventListener('keydown', keys, true);
    place();
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keys, true);
    };
  }, [anchor, dock]);
  const visible = position !== undefined;
  useLayoutEffect(() => {
    const element = panel.current;
    if (!visible || !element) return;
    (element.querySelector<HTMLElement>('[role=radio][aria-checked=true]:not(:disabled), [data-popover-focus]:not(:disabled)')
      ?? element.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? element)
      .focus({ preventScroll: true });
  }, [visible]);
  const navigate = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target instanceof HTMLElement ? e.target.closest('[role=radio]') : null;
    if (!target) return; // Arrow keys must remain available in editable text fields.
    const keys = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!keys && e.key !== 'Home' && e.key !== 'End') return;
    const radios = [...panel.current!.querySelectorAll<HTMLButtonElement>('[role=radio]:not(:disabled)')];
    if (!radios.length) return;
    const current = radios.indexOf(target as HTMLButtonElement);
    const targetIndex = e.key === 'Home' ? 0 : e.key === 'End' ? radios.length - 1 : (current + keys + radios.length) % radios.length;
    e.preventDefault();
    radios[targetIndex]?.focus();
  };
  return createPortal(
    <div className="rec-popover" id={id} role="dialog" aria-label={title} ref={panel} tabIndex={-1}
      data-side={position?.side} style={position ? { left: position.left, top: position.top, width: position.width,
        maxHeight: position.maxHeight } : { visibility: 'hidden', width: 'min(304px, calc(100% - 16px))' }}
      onKeyDown={navigate}>
      <div className="rec-popover__content">
        <header><strong>{title}</strong><button type="button" aria-label="关闭录制菜单" onClick={() => onClose(true)}>×</button></header>
        {children}
      </div>
    </div>, document.body);
}
