/**
 * Region picker overlay page (`#/region-picker`, Requirements 1.2, 1.3).
 *
 * Rendered in a transparent, frameless window that covers one display. A thin shell over
 * regionGeometry.ts: pointer and key events become geometry calls, and the result is sent to the
 * main process with `capture:regionPicked` (DIP, relative to the display) or
 * `capture:regionCancelled`.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Point, Rect, Size } from '../../domain/coords';
import { ASPECT_LOCKS, type AspectLock } from '../../shared/capture';
import { MIN_REGION_SIZE_PHYSICAL } from '../../shared/regionPickerRoute';
import { ASPECT_LABELS } from './aspect';
import {
  clampRect,
  createFromDrag,
  moveRect,
  nudgeRect,
  placeSizeChip,
  placeToolbar,
  refitAspect,
  resizeRect,
  RESIZE_HANDLES,
  snapToPixelGrid,
  type Constraints,
  type ResizeHandle,
} from './regionGeometry';
import './RegionPicker.css';

/** Edges within this distance of a display edge snap onto it (DIP). */
const SNAP_DIP = 8;
/** Pointer travel before a press outside the selection starts drawing a new one (DIP). */
const DRAG_THRESHOLD_DIP = 3;
/** Gap between the selection and the toolbar / size chip, and their distance from the display edges. */
const TOOLBAR_GAP = 12;
const CHIP_GAP = 8;
const CHROME_MARGIN = 12;

const NUDGE_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

const HANDLE_CURSORS: Readonly<Record<ResizeHandle, string>> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

const EDGE_HANDLES: readonly ResizeHandle[] = ['n', 'e', 's', 'w'];

type Drag =
  | { readonly mode: 'pending' | 'create'; readonly pointerId: number; readonly start: Point }
  | { readonly mode: 'move'; readonly pointerId: number; readonly origin: Point; readonly startRect: Rect }
  | {
      readonly mode: 'resize';
      readonly pointerId: number;
      readonly origin: Point;
      readonly startRect: Rect;
      readonly handle: ResizeHandle;
    };

function isResizeHandle(value: string | undefined): value is ResizeHandle {
  return value !== undefined && (RESIZE_HANDLES as readonly string[]).includes(value);
}

function useViewportSize(): Size {
  const [size, setSize] = useState<Size>(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = (): void => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

/** Callback ref plus the element's layout size, kept current with a ResizeObserver. */
function useElementSize<T extends HTMLElement>(): [(element: T | null) => void, Size] {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = (): void => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size];
}

export interface RegionPickerProps {
  readonly initialAspect: AspectLock;
  /** The display's exact physical size, from the route; caps the size shown and sent. */
  readonly physicalSize?: Size | undefined;
}

export function RegionPicker({ initialAspect, physicalSize }: RegionPickerProps) {
  const viewport = useViewportSize();
  const dpr = window.devicePixelRatio || 1;
  const constraints = useMemo<Constraints>(
    () => ({ bounds: viewport, minSize: MIN_REGION_SIZE_PHYSICAL / dpr, snap: SNAP_DIP }),
    [viewport, dpr],
  );

  const [aspect, setAspect] = useState<AspectLock>(initialAspect);
  const [rect, setRect] = useState<Rect | null>(null);
  const [dragMode, setDragMode] = useState<Drag['mode'] | null>(null);
  const [dragCursor, setDragCursor] = useState<string | undefined>(undefined);
  /** The toolbar appears once the first selection has been drawn. */
  const [toolbarVisible, setToolbarVisible] = useState(false);
  const dragRef = useRef<Drag | null>(null);
  const submittingRef = useRef(false);

  const [chipRef, chipSize] = useElementSize<HTMLDivElement>();
  const [toolbarRef, toolbarSize] = useElementSize<HTMLDivElement>();

  // Keep the selection inside the window if the display changes size.
  useEffect(() => {
    setRect((current) => (current ? clampRect(current, viewport) : current));
  }, [viewport]);

  const snapped = useMemo(
    () => (rect ? snapToPixelGrid(rect, dpr, aspect, viewport, physicalSize) : null),
    [rect, dpr, aspect, viewport, physicalSize],
  );

  const confirm = useCallback(() => {
    if (!snapped || submittingRef.current) return;
    submittingRef.current = true;
    window.api.invoke('capture:regionPicked', snapped.dip).catch((error: unknown) => {
      console.error('Failed to report the selected region', error);
      submittingRef.current = false;
    });
  }, [snapped]);

  const cancel = useCallback(() => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    window.api.invoke('capture:regionCancelled').catch((error: unknown) => {
      console.error('Failed to cancel the region picker', error);
      submittingRef.current = false;
    });
  }, []);

  const changeAspect = useCallback(
    (lock: AspectLock) => {
      setAspect(lock);
      setRect((current) => (current ? refitAspect(current, lock, constraints) : current));
    },
    [constraints],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
        return;
      }
      // A focused toolbar button handles Enter / Space itself.
      const onButton = event.target instanceof Element && event.target.closest('button') !== null;
      if (event.key === 'Enter') {
        if (onButton) return;
        event.preventDefault();
        confirm();
        return;
      }
      const direction = NUDGE_KEYS[event.key];
      if (direction && !dragRef.current) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        setRect((current) =>
          current ? nudgeRect(current, direction.x * step, direction.y * step, viewport) : current,
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancel, confirm, viewport]);

  const beginDrag = (drag: Drag, cursor: string | undefined): void => {
    dragRef.current = drag;
    setDragMode(drag.mode);
    setDragCursor(cursor);
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragMode(null);
    setDragCursor(undefined);
    if (drag.mode === 'create') setToolbarVisible(true);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || dragRef.current || submittingRef.current) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-chrome]')) return;

    const point = { x: event.clientX, y: event.clientY };
    const handle = target?.closest<HTMLElement>('[data-handle]')?.dataset['handle'];
    const pointerId = event.pointerId;
    if (rect && isResizeHandle(handle)) {
      beginDrag({ mode: 'resize', pointerId, origin: point, startRect: rect, handle }, HANDLE_CURSORS[handle]);
    } else if (rect && target?.closest('[data-selection]')) {
      beginDrag({ mode: 'move', pointerId, origin: point, startRect: rect }, 'move');
    } else {
      beginDrag({ mode: 'pending', pointerId, start: point }, 'crosshair');
    }
    event.currentTarget.setPointerCapture(pointerId);
    event.preventDefault();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    let drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // The primary button is no longer down (its pointerup was lost): finish the drag here.
    if ((event.buttons & 1) === 0) {
      endDrag(event);
      return;
    }
    const point = { x: event.clientX, y: event.clientY };

    if (drag.mode === 'pending') {
      if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < DRAG_THRESHOLD_DIP) return;
      drag = { ...drag, mode: 'create' };
      beginDrag(drag, 'crosshair');
    }
    switch (drag.mode) {
      case 'pending':
        return;
      case 'create':
        setRect(createFromDrag(drag.start, point, aspect, constraints));
        return;
      case 'move':
        setRect(moveRect(drag.startRect, delta(drag.origin, point), constraints));
        return;
      case 'resize':
        setRect(resizeRect(drag.startRect, drag.handle, delta(drag.origin, point), aspect, constraints));
        return;
    }
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-selection]') && !target.closest('[data-handle]')) confirm();
  };

  const showGuides = dragMode === 'create' || dragMode === 'move' || dragMode === 'resize';
  const chip = rect ? placeSizeChip(rect, chipSize, viewport, CHIP_GAP, CHROME_MARGIN) : null;
  const toolbar =
    rect && toolbarVisible ? placeToolbar(rect, toolbarSize, viewport, TOOLBAR_GAP, CHROME_MARGIN) : null;

  return (
    <main
      className="rp"
      aria-label="选择录制区域"
      data-dragging={dragMode ?? undefined}
      style={dragCursor ? { cursor: dragCursor } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onDoubleClick}
    >
      {rect ? (
        <div
          className="rp__selection"
          data-selection=""
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        >
          {showGuides && <div className="rp__guides" aria-hidden="true" />}
          {EDGE_HANDLES.map((handle) => (
            <div key={`edge-${handle}`} className="rp__edge" data-handle={handle} aria-hidden="true" />
          ))}
          {RESIZE_HANDLES.map((handle) => (
            <div key={handle} className="rp__handle" data-handle={handle} aria-hidden="true" />
          ))}
        </div>
      ) : (
        <>
          <div className="rp__dim" aria-hidden="true" />
          <div className="rp__hint">
            <span>拖动鼠标选择录制区域</span>
            <span className="rp__hint-keys">
              <kbd>Esc</kbd> 取消
            </span>
          </div>
        </>
      )}

      {rect && chip && snapped && (
        <div
          ref={chipRef}
          className="rp__size tnum"
          style={{ transform: `translate(${chip.x}px, ${chip.y}px)` }}
        >
          {snapped.physical.width} × {snapped.physical.height}
        </div>
      )}

      {toolbar && (
        <div
          ref={toolbarRef}
          className="rp__toolbar-anchor"
          data-chrome=""
          data-side={toolbar.side}
          style={{ transform: `translate(${toolbar.x}px, ${toolbar.y}px)` }}
        >
          <div className="rp__toolbar" role="toolbar" aria-label="区域选择">
            <div className="rp__aspects" role="group" aria-label="比例">
              {ASPECT_LOCKS.map((lock) => (
                <button
                  key={lock}
                  type="button"
                  className="rp__aspect tnum"
                  aria-pressed={aspect === lock}
                  // Keep keyboard focus on the page so Enter still confirms after a click.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => changeAspect(lock)}
                >
                  {ASPECT_LABELS[lock]}
                </button>
              ))}
            </div>
            <span className="rp__divider" aria-hidden="true" />
            <button
              type="button"
              className="rp__button rp__button--ghost"
              onMouseDown={(event) => event.preventDefault()}
              onClick={cancel}
            >
              取消
            </button>
            <button
              type="button"
              className="rp__button rp__button--primary"
              onMouseDown={(event) => event.preventDefault()}
              onClick={confirm}
            >
              确认
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

function delta(from: Point, to: Point): Point {
  return { x: to.x - from.x, y: to.y - from.y };
}
