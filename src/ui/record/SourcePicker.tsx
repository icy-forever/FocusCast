/**
 * Recording source picker (Requirements 1.1-1.3): monitors and windows from
 * `capture:listSources`, or a custom region chosen in the overlay opened by `capture:pickRegion`.
 *
 * Draft selection is local; apply only after the user confirms the source.
 */
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ASPECT_LOCKS, type AspectLock, type Rect, type SourceInfo } from '../../shared/capture';
import { ASPECT_LABELS } from './aspect';
import './SourcePicker.css';

export type SourceSelection =
  | { readonly kind: 'monitor' | 'window'; readonly source: SourceInfo }
  /** Physical virtual-desktop pixels. */
  | { readonly kind: 'region'; readonly rect: Rect };

export type SourceTab = 'monitor' | 'window' | 'region';
type Tab = SourceTab;

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: 'monitor', label: '显示器' },
  { id: 'window', label: '窗口' },
  { id: 'region', label: '区域' },
];

const SKELETON_COUNT = 6;

type ListState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly sources: readonly SourceInfo[] }
  | { readonly status: 'error' };

/** Loads `capture:listSources`; `reload` keeps the current list visible while refreshing. */
function useSourceList(): { list: ListState; refreshing: boolean; reload: () => void } {
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const latestRequest = useRef(0);

  const reload = useCallback(() => {
    const request = ++latestRequest.current;
    setRefreshing(true);
    window.api.invoke('capture:listSources').then(
      (sources) => {
        if (request !== latestRequest.current) return;
        setList({ status: 'ready', sources });
        setRefreshing(false);
      },
      (error: unknown) => {
        if (request !== latestRequest.current) return;
        console.error('Failed to list capture sources', error);
        setList((previous) => (previous.status === 'ready' ? previous : { status: 'error' }));
        setRefreshing(false);
      },
    );
  }, []);

  useEffect(() => {
    reload();
    return () => {
      // Ignore a response that arrives after unmount.
      latestRequest.current++;
    };
  }, [reload]);

  return { list, refreshing, reload };
}

function monitorMeta(source: SourceInfo): string {
  const parts = [`缩放 ${Math.round(source.scaleFactor * 100)}%`];
  if (source.isPrimary) parts.unshift('主显示器');
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------------------------

function MonitorGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="1.5" y="2.5" width="13" height="9" rx="1.5" />
      <path d="M5.5 14h5M8 11.5V14" />
    </svg>
  );
}

function WindowGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M1.5 5.5h13" />
    </svg>
  );
}

function RefreshGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89" />
      <path d="M13.5 2.5v3h-3" />
    </svg>
  );
}

// ---------------------------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------------------------

interface SourceCardProps {
  readonly source: SourceInfo;
  readonly selected: boolean;
  readonly tabbable: boolean;
  readonly onSelect: (source: SourceInfo) => void;
}

function SourceCard({ source, selected, tabbable, onSelect }: SourceCardProps) {
  const meta = source.kind === 'monitor' ? monitorMeta(source) : undefined;
  return (
    <button
      type="button"
      className="sp-card"
      data-card=""
      aria-pressed={selected}
      tabIndex={tabbable ? 0 : -1}
      title={source.name}
      onClick={() => onSelect(source)}
    >
      <span className="sp-card__thumb">
        {source.thumbnailDataUrl && (
          <img src={source.thumbnailDataUrl} alt="" draggable={false} decoding="async" />
        )}
      </span>
      <span className="sp-card__label">
        <span className="sp-card__icon">
          {source.iconDataUrl ? (
            <img src={source.iconDataUrl} alt="" draggable={false} />
          ) : source.kind === 'monitor' ? (
            <MonitorGlyph />
          ) : (
            <WindowGlyph />
          )}
        </span>
        <span className="sp-card__name">{source.name}</span>
        {selected && <span className="sp-card__selected" aria-hidden="true">已选</span>}
      </span>
      {meta && <span className="sp-card__meta tnum">{meta}</span>}
    </button>
  );
}

function SkeletonGrid() {
  return (
    <div className="sp-grid" aria-hidden="true">
      {Array.from({ length: SKELETON_COUNT }, (_, i) => (
        <div key={i} className="sp-card sp-card--skeleton">
          <span className="sp-card__thumb sp-shimmer" />
          <span className="sp-skeleton-line sp-shimmer" />
        </div>
      ))}
    </div>
  );
}

/** Arrow keys move focus between cards in reading order, Up / Down by one grid row. */
function onGridKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
  const grid = event.currentTarget;
  const cards = Array.from(grid.querySelectorAll<HTMLButtonElement>('[data-card]'));
  const index = cards.findIndex((card) => card === document.activeElement);
  if (index === -1) return;
  const columns = Math.max(
    1,
    getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length,
  );
  const targets: Record<string, number> = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - columns,
    ArrowDown: index + columns,
    Home: 0,
    End: cards.length - 1,
  };
  const next = targets[event.key];
  if (next === undefined) return;
  event.preventDefault();
  cards[Math.min(Math.max(next, 0), cards.length - 1)]?.focus();
}

// ---------------------------------------------------------------------------------------------
// SourcePicker
// ---------------------------------------------------------------------------------------------

interface SourcePickerProps {
  readonly kind: SourceTab;
  readonly selected: SourceSelection | null;
  readonly onApply: (selection: SourceSelection) => void;
  readonly onClose: () => void;
}

export function SourcePicker({ kind, selected, onApply, onClose }: SourcePickerProps) {
  const [tab, setTab] = useState<Tab>(kind);
  const { list, refreshing, reload } = useSourceList();
  const [selection, setSelection] = useState<SourceSelection | null>(selected);
  const [aspect, setAspect] = useState<AspectLock>('16:9');
  const [picking, setPicking] = useState(false);
  const [pickFailed, setPickFailed] = useState(false);
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const dialog = useRef<HTMLDialogElement>(null);
  const regionButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  const selectSource = useCallback((source: SourceInfo) => {
    setSelection({ kind: source.kind, source });
  }, []);

  const pickRegion = async (): Promise<void> => {
    setPicking(true);
    setPickFailed(false);
    try {
      const rect = await window.api.invoke('capture:pickRegion', { aspect });
      if (rect) setSelection({ kind: 'region', rect });
    } catch (error) {
      console.error('Region picker failed', error);
      setPickFailed(true);
    } finally {
      setPicking(false);
      window.requestAnimationFrame(() => regionButton.current?.focus());
    }
  };

  const onTabsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(index + step + TABS.length) % TABS.length];
    if (!next) return;
    setTab(next.id);
    tabRefs.current[next.id]?.focus();
  };

  const tabIndex = TABS.findIndex((t) => t.id === tab);
  const region = selection?.kind === 'region' ? selection.rect : null;
  const candidate: SourceSelection | null = selection?.kind !== tab ? null :
    selection.kind === 'region' ? selection :
      list.status === 'ready' && list.sources.some((v) => v.id === selection.source.id) ? selection : null;

  return (
    <dialog className="sp-dialog" ref={dialog} aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); if (!picking) onClose(); }}
      onClick={(e) => {
        if (picking || e.target !== e.currentTarget) return;
        const b = e.currentTarget.getBoundingClientRect();
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) onClose();
      }}>
    <section className="sp" aria-label="录制来源">
      <div className="sp-dialog__heading">
        <h2 id={titleId}>选择录制来源</h2>
        <button type="button" disabled={picking} aria-label="取消选择来源" onClick={onClose}>×</button>
      </div>
      <div className="sp-header">
        <div className="sp-tabs" role="tablist" aria-label="录制来源类型" onKeyDown={onTabsKeyDown}>
          <span
            className="sp-tabs__pill"
            aria-hidden="true"
            style={{ transform: `translateX(${tabIndex * 100}%)` }}
          />
          {TABS.map((t) => (
            <button
              key={t.id}
              ref={(element) => {
                tabRefs.current[t.id] = element;
              }}
              type="button"
              role="tab"
              id={`sp-tab-${t.id}`}
              className="sp-tabs__tab"
              aria-selected={tab === t.id}
              aria-controls="sp-panel"
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="sp-icon-button"
          data-busy={refreshing || undefined}
          aria-label="刷新录制来源"
          title="刷新"
          hidden={tab === 'region'}
          onClick={reload}
        >
          <RefreshGlyph />
        </button>
      </div>

      <div id="sp-panel" role="tabpanel" aria-labelledby={`sp-tab-${tab}`} className="sp-panel">
        {tab === 'region' ? (
          <div className="sp-region">
            <div className="sp-region__row">
              <span className="sp-region__label" id="sp-aspect-label">
                比例
              </span>
              <div className="sp-chips" role="group" aria-labelledby="sp-aspect-label">
                {ASPECT_LOCKS.map((lock) => (
                  <button
                    key={lock}
                    type="button"
                    className="sp-chip tnum"
                    aria-pressed={aspect === lock}
                    onClick={() => setAspect(lock)}
                  >
                    {ASPECT_LABELS[lock]}
                  </button>
                ))}
              </div>
            </div>

            <div className="sp-region__row">
              <button
                type="button"
                ref={regionButton}
                className="sp-primary"
                disabled={picking}
                onClick={() => void pickRegion()}
              >
                {picking ? '正在选择…' : region ? '重新选择' : '选择区域'}
              </button>
              {region && (
                <span className="sp-region__result" role="status">
                  <span className="sp-region__size tnum">
                    {region.width} × {region.height}
                  </span>
                  <span className="sp-region__origin tnum">
                    位置 {region.x}, {region.y}
                  </span>
                </span>
              )}
              {pickFailed && (
                <span className="sp-region__error" role="alert">
                  无法打开区域选择
                </span>
              )}
            </div>
          </div>
        ) : (
          <SourceGrid
            kind={tab}
            list={list}
            selectedId={selection && selection.kind !== 'region' ? selection.source.id : undefined}
            onSelect={selectSource}
            onRetry={reload}
          />
        )}
      </div>
      <footer className="sp-dialog__actions">
        <span>选定后回到录制台，不会自动开始。</span>
        <button type="button" className="sp-ghost" disabled={picking} onClick={onClose}>取消</button>
        <button type="button" className="sp-primary" disabled={picking || !candidate} onClick={() => {
          if (candidate) onApply(candidate);
        }}>使用此来源</button>
      </footer>
    </section>
    </dialog>
  );
}

interface SourceGridProps {
  readonly kind: 'monitor' | 'window';
  readonly list: ListState;
  readonly selectedId: string | undefined;
  readonly onSelect: (source: SourceInfo) => void;
  readonly onRetry: () => void;
}

function SourceGrid({ kind, list, selectedId, onSelect, onRetry }: SourceGridProps) {
  if (list.status === 'loading') return <SkeletonGrid />;

  if (list.status === 'error') {
    return (
      <div className="sp-empty" role="alert">
        <span>无法获取录制来源</span>
        <button type="button" className="sp-ghost" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }

  const sources = list.sources.filter((s) => s.kind === kind);
  if (sources.length === 0) {
    return (
      <div className="sp-empty">
        <span>{kind === 'window' ? '没有可录制的窗口' : '没有检测到显示器'}</span>
      </div>
    );
  }

  const selectedIndex = sources.findIndex((s) => s.id === selectedId);
  return (
    <div className="sp-grid" onKeyDown={onGridKeyDown}>
      {sources.map((source, i) => (
        <SourceCard
          key={source.id}
          source={source}
          selected={i === selectedIndex}
          tabbable={selectedIndex === -1 ? i === 0 : i === selectedIndex}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}
