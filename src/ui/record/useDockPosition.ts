import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';

interface Position { readonly x: number; readonly y: number }
const origin: Position = { x: 0, y: 0 };

function clamp(point: Position, base: DOMRect, width: number, height: number): Position {
  const inset = 8;
  const px = (value: number, first: number, last: number) => first <= last ? Math.min(last, Math.max(first, value)) : first;
  return {
    x: px(point.x, inset - base.left, width - inset - base.right),
    y: px(point.y, inset - base.top, height - inset - base.bottom),
  };
}

export function useDockPosition(dock: RefObject<HTMLDivElement | null>) {
  const [offset, setOffset] = useState(origin);
  const current = useRef(offset);
  const moved = useRef(false);
  const drag = useRef<{ id: number; at: Position; base: DOMRect; start: Position } | null>(null);

  const viewport = () => ({ width: dock.current?.closest<HTMLElement>('.home')?.clientWidth ?? window.innerWidth,
    height: window.innerHeight });
  const unshifted = (el: HTMLDivElement) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el).transform;
    const offset = new DOMMatrixReadOnly(style === 'none' ? undefined : style);
    return new DOMRect(r.x - offset.m41, r.y - offset.m42, r.width, r.height);
  };
  const update = (candidate: Position, base: DOMRect) => {
    const size = viewport();
    const value = clamp(candidate, base, size.width, size.height);
    current.current = value;
    setOffset(value);
  };

  useEffect(() => {
    const resize = () => {
      const el = dock.current;
      if (!el || !moved.current) return;
      update(current.current, unshifted(el));
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [dock]);

  return {
    offset,
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      const el = dock.current;
      if (e.button !== 0 || !el) return;
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, at: { x: e.clientX, y: e.clientY }, base: unshifted(el), start: current.current };
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const active = drag.current;
      if (active?.id !== e.pointerId) return;
      moved.current = true;
      update({ x: active.start.x + e.clientX - active.at.x, y: active.start.y + e.clientY - active.at.y }, active.base);
    },
    onLostPointerCapture: (e: PointerEvent<HTMLButtonElement>) => {
      if (drag.current?.id === e.pointerId) drag.current = null;
    },
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      const el = dock.current;
      if (!el) return;
      const step = e.shiftKey ? 40 : 12;
      const direction: Record<string, Position> = {
        ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 },
        ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step },
      };
      if (e.key === 'Home') {
        e.preventDefault();
        moved.current = false;
        current.current = origin;
        setOffset(origin);
        return;
      }
      const delta = direction[e.key];
      if (!delta) return;
      e.preventDefault();
      moved.current = true;
      update({ x: current.current.x + delta.x, y: current.current.y + delta.y }, unshifted(el));
    },
  };
}
