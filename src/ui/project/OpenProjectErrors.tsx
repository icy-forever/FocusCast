/**
 * Modal sheet shown when a project cannot be opened (Requirements 5.8 to 5.10): newer format
 * version, broken JSON with the error position, invalid fields, or missing media files with
 * "重新指定…" / "移除此轨道" actions.
 *
 * Built on a native modal <dialog>: the rest of the page is inert, Esc fires `cancel`, and Tab
 * is additionally wrapped inside the sheet. Focus returns to the element that had it before.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import type {
  MediaKey,
  MissingMediaItem,
  ProjectMissingMedia,
  ProjectOpenError,
  ProjectOpenSuccess,
  SourceExcerpt,
} from '../../shared/project';
import {
  MEDIA_LABELS,
  UNCHANGED_NOTE,
  caretIndent,
  gutterWidth,
  issuePathLabel,
  issueSummary,
  missingItemStatusLabel,
  missingMediaLead,
  openErrorText,
  pendingFailureMessage,
  positionLabel,
  showsUnchangedNote,
} from './openErrorsView';
import './OpenProjectErrors.css';

export type OpenProjectFailure = ProjectOpenError | ProjectMissingMedia;

export interface OpenProjectErrorsProps {
  readonly result: OpenProjectFailure;
  /** The user dismissed the sheet. A pending open has already been cancelled. */
  readonly onClose: () => void;
  /** Missing media was resolved and the project opened. */
  readonly onOpened: (result: ProjectOpenSuccess) => void;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab and Shift+Tab inside `container`. */
function trapTab(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return;
  const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (first === undefined || last === undefined) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

function describeFailure(error: unknown): ProjectOpenError {
  return {
    ok: false,
    reason: 'read_failed',
    errors: [{ path: '', message: error instanceof Error ? error.message : String(error) }],
  };
}

// ---------------------------------------------------------------------------------------------
// Sheet
// ---------------------------------------------------------------------------------------------

export function OpenProjectErrors({ result, onClose, onOpened }: OpenProjectErrorsProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  // finishOpen may turn a missing-media sheet into an error sheet.
  const [view, setView] = useState<OpenProjectFailure>(result);
  const pendingIdRef = useRef<string | undefined>(result.reason === 'missing_media' ? result.pendingId : undefined);
  // Read during the first render, before any effect of the sheet moves focus.
  const [returnFocusTo] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (!dialog.open) dialog.showModal();
    // Runs after React removed the dialog, when the page is no longer inert.
    return () => returnFocusTo?.focus();
  }, [returnFocusTo]);

  const close = (): void => {
    const pendingId = pendingIdRef.current;
    pendingIdRef.current = undefined;
    if (pendingId !== undefined) {
      window.api.invoke('project:cancelOpen', pendingId).catch((error: unknown) => {
        console.error('Failed to cancel the pending project open', error);
      });
    }
    onClose();
  };

  const opened = (success: ProjectOpenSuccess): void => {
    pendingIdRef.current = undefined;
    onOpened(success);
  };

  const failed = (failure: ProjectOpenError): void => {
    // A failed finish already cancelled the pending open in the main process.
    pendingIdRef.current = undefined;
    setView(failure);
  };

  return (
    <dialog
      ref={dialogRef}
      className="ope"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-reason={view.reason}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      // Chromium may force-close a dialog whose cancel was prevented twice in a row.
      onClose={close}
      onKeyDown={trapTab}
    >
      {view.reason === 'missing_media' ? (
        <MissingMediaSheet
          dialogRef={dialogRef}
          state={view}
          titleId={titleId}
          bodyId={bodyId}
          onState={setView}
          onOpened={opened}
          onFailed={failed}
          onClose={close}
        />
      ) : (
        <ErrorSheet result={view} titleId={titleId} bodyId={bodyId} onClose={close} />
      )}
    </dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Error variants
// ---------------------------------------------------------------------------------------------

function WarningGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M10 3.2 17.4 16H2.6L10 3.2Z" />
      <path d="M10 8.2v3.6" />
      <circle cx="10" cy="13.9" r="0.4" />
    </svg>
  );
}

function FileGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M5.5 2.75h6l3 3v11.5h-9z" />
      <path d="M11.5 2.75v3h3" />
      <path d="m8 10.5 4 4m0-4-4 4" />
    </svg>
  );
}

interface ErrorSheetProps {
  readonly result: ProjectOpenError;
  readonly titleId: string;
  readonly bodyId: string;
  readonly onClose: () => void;
}

function ErrorSheet({ result, titleId, bodyId, onClose }: ErrorSheetProps) {
  const text = openErrorText(result);
  const detail = result.errors[0]?.message;
  return (
    <>
      <header className="ope__header">
        <span className="ope__icon" aria-hidden="true">
          <WarningGlyph />
        </span>
        <h2 id={titleId} className="ope__title">
          {text.title}
        </h2>
      </header>

      <div id={bodyId} className="ope__body">
        <p>{text.body}</p>

        {result.reason === 'json_syntax' && result.line !== undefined && result.column !== undefined && (
          <p className="ope__position tnum">{positionLabel(result.line, result.column)}</p>
        )}
        {result.reason === 'json_syntax' && result.excerpt !== undefined && <Excerpt excerpt={result.excerpt} />}

        {result.reason === 'invalid' && <IssueList result={result} />}

        {result.reason !== 'invalid' && result.reason !== 'unsupported_version' && detail !== undefined && (
          <p className="ope__detail">{detail}</p>
        )}

        {showsUnchangedNote(result) && <p className="ope__note">{UNCHANGED_NOTE}</p>}
      </div>

      <footer className="ope__actions">
        <button type="button" className="ope-button ope-button--primary" onClick={onClose}>
          {result.reason === 'unsupported_version' ? '知道了' : '关闭'}
        </button>
      </footer>
    </>
  );
}

function Excerpt({ excerpt }: { readonly excerpt: SourceExcerpt }) {
  const gutter = gutterWidth(excerpt);
  return (
    <pre className="ope-excerpt" aria-label="出错位置附近的内容">
      {excerpt.lines.map((line) => {
        const isError = line.number === excerpt.line;
        return (
          <span key={line.number} className="ope-excerpt__row" data-error={isError || undefined}>
            <span className="ope-excerpt__gutter tnum" aria-hidden="true">
              {String(line.number).padStart(gutter, ' ')}
            </span>
            <span className="ope-excerpt__text">{line.text === '' ? ' ' : line.text}</span>
            {isError && (
              <>
                {'\n'}
                <span className="ope-excerpt__gutter" aria-hidden="true">
                  {' '.repeat(gutter)}
                </span>
                <span className="ope-excerpt__text" aria-hidden="true">
                  {caretIndent(excerpt)}
                  <span className="ope-excerpt__caret">^</span>
                </span>
              </>
            )}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

function IssueList({ result }: { readonly result: ProjectOpenError }) {
  const { shown, more } = issueSummary(result.errors);
  return (
    <ul className="ope-issues">
      {shown.map((issue) => (
        <li key={issue.path} className="ope-issues__item" title={issue.message}>
          <code>{issuePathLabel(issue.path)}</code>
        </li>
      ))}
      {more !== undefined && <li className="ope-issues__more">{more}</li>}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------
// Missing media
// ---------------------------------------------------------------------------------------------

interface MissingMediaSheetProps {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly state: ProjectMissingMedia;
  readonly titleId: string;
  readonly bodyId: string;
  readonly onState: (state: ProjectMissingMedia) => void;
  readonly onOpened: (result: ProjectOpenSuccess) => void;
  readonly onFailed: (result: ProjectOpenError) => void;
  readonly onClose: () => void;
}

type Busy = { readonly key: MediaKey; readonly action: 'relink' | 'drop' } | { readonly key: 'finish' } | null;

function MissingMediaSheet({
  dialogRef,
  state,
  titleId,
  bodyId,
  onState,
  onOpened,
  onFailed,
  onClose,
}: MissingMediaSheetProps) {
  const [busy, setBusy] = useState<Busy>(null);
  const [itemErrors, setItemErrors] = useState<Partial<Record<MediaKey, string>>>({});

  // Buttons are disabled while busy and resolved rows lose theirs, which drops focus. Put it on
  // the next thing to do: the next missing file, or "打开工程" once that is possible.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (busy !== null || dialog === null) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== dialog && dialog.contains(active)) return;
    const next =
      dialog.querySelector<HTMLButtonElement>('.ope-media__item[data-status="missing"] .ope-button--accent:not(:disabled)') ??
      dialog.querySelector<HTMLButtonElement>('.ope-button--primary:not(:disabled)') ??
      dialog.querySelector<HTMLButtonElement>('button:not(:disabled)');
    next?.focus();
  }, [busy, state, dialogRef]);

  const setItemError = (key: MediaKey, message: string | undefined): void =>
    setItemErrors((previous) => ({ ...previous, [key]: message }));

  const runItem = async (key: MediaKey, action: 'relink' | 'drop'): Promise<void> => {
    setBusy({ key, action });
    setItemError(key, undefined);
    try {
      const channel = action === 'relink' ? 'project:relinkMedia' : 'project:dropMissingTrack';
      const update = await window.api.invoke(channel, state.pendingId, key);
      if (update.ok) onState(update.state);
      else setItemError(key, pendingFailureMessage(update.reason, key));
    } catch (error) {
      console.error(`Failed to ${action} ${key}`, error);
      setItemError(key, pendingFailureMessage('copy_failed', key));
    } finally {
      setBusy(null);
    }
  };

  const finish = async (): Promise<void> => {
    setBusy({ key: 'finish' });
    try {
      const result = await window.api.invoke('project:finishOpen', state.pendingId);
      if (result.ok) onOpened(result);
      else if (result.reason === 'missing_media') onState(result);
      else onFailed(result);
    } catch (error) {
      onFailed(describeFailure(error));
    } finally {
      setBusy(null);
    }
  };

  const unresolvedOptional = state.missing.filter((item) => !item.required && item.status === 'missing').length;

  return (
    <>
      <header className="ope__header">
        <span className="ope__icon" aria-hidden="true">
          <FileGlyph />
        </span>
        <h2 id={titleId} className="ope__title">
          工程缺少媒体文件
        </h2>
      </header>

      <div id={bodyId} className="ope__body">
        <p>{missingMediaLead(state.missing)}</p>
        <ul className="ope-media" aria-label="缺失的文件">
          {state.missing.map((item) => (
            <MissingRow
              key={item.key}
              item={item}
              busy={busy}
              error={itemErrors[item.key]}
              onRelink={() => void runItem(item.key, 'relink')}
              onDrop={() => void runItem(item.key, 'drop')}
            />
          ))}
        </ul>
        {state.canFinish && unresolvedOptional > 0 && (
          <p className="ope__note">仍缺失的可选轨道将不会播放，下次打开时会再次提示。</p>
        )}
        {state.fromVersion !== undefined && (
          <p className="ope__note">这是旧版本工程，打开时会自动升级，原文件备份在 backups 文件夹。</p>
        )}
      </div>

      <footer className="ope__actions">
        <button type="button" className="ope-button" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="ope-button ope-button--primary"
          disabled={!state.canFinish || busy !== null}
          aria-busy={busy?.key === 'finish' || undefined}
          onClick={() => void finish()}
        >
          {busy?.key === 'finish' ? '正在打开…' : '打开工程'}
        </button>
      </footer>
    </>
  );
}

interface MissingRowProps {
  readonly item: MissingMediaItem;
  readonly busy: Busy;
  readonly error: string | undefined;
  readonly onRelink: () => void;
  readonly onDrop: () => void;
}

function MissingRow({ item, busy, error, onRelink, onDrop }: MissingRowProps) {
  const label = MEDIA_LABELS[item.key];
  const relinking = busy !== null && busy.key === item.key && 'action' in busy && busy.action === 'relink';
  const missing = item.status === 'missing';
  return (
    <li className="ope-media__item" data-status={item.status}>
      <div className="ope-media__info">
        <span className="ope-media__label">
          {label}
          <span className="ope-media__status" data-status={item.status} data-required={item.required || undefined}>
            {missingItemStatusLabel(item)}
          </span>
        </span>
        <code className="ope-media__ref" title={item.ref}>
          {item.ref}
        </code>
        {error !== undefined && (
          <span className="ope-media__error" role="alert">
            {error}
          </span>
        )}
      </div>
      {missing && (
        <div className="ope-media__actions">
          {!item.required && (
            <button
              type="button"
              className="ope-button ope-button--quiet"
              disabled={busy !== null}
              aria-label={`移除${label}轨道`}
              onClick={onDrop}
            >
              移除此轨道
            </button>
          )}
          <button
            type="button"
            className="ope-button ope-button--accent"
            disabled={busy !== null}
            aria-busy={relinking || undefined}
            aria-label={`重新指定${label}`}
            onClick={onRelink}
          >
            {/* One IPC call covers the file dialog and the copy, so the label names neither. */}
            {relinking ? '正在处理…' : '重新指定…'}
          </button>
        </div>
      )}
    </li>
  );
}
