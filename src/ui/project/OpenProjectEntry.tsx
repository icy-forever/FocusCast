/**
 * Small "打开工程…" trigger for the home screen (the recent projects list of task 4.5 will sit
 * next to it). Opens the native folder dialog in main and shows the
 * error sheet when the project cannot be opened.
 */
import { useState } from 'react';
import type { ProjectOpenSuccess } from '../../shared/project';
import { OpenProjectErrors, type OpenProjectFailure } from './OpenProjectErrors';
import './OpenProjectErrors.css';

function folderName(dir: string): string {
  return dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
}

export interface OpenProjectEntryProps {
  /** Called with every successfully opened project. */
  readonly onOpened?: (result: ProjectOpenSuccess) => void;
}

export function OpenProjectEntry({ onOpened }: OpenProjectEntryProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<OpenProjectFailure | null>(null);
  const [openedDir, setOpenedDir] = useState<string | null>(null);

  const handleOpened = (result: ProjectOpenSuccess): void => {
    setFailure(null);
    setOpenedDir(result.dir);
    onOpened?.(result);
  };

  const open = async (): Promise<void> => {
    setBusy(true);
    setOpenedDir(null);
    try {
      const result = await window.api.invoke('project:openDialog');
      if (result === null) return;
      if (result.ok) handleOpened(result);
      else setFailure(result);
    } catch (error) {
      console.error('Opening a project failed', error);
      setFailure({
        ok: false,
        reason: 'read_failed',
        errors: [{ path: '', message: error instanceof Error ? error.message : String(error) }],
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ope-entry">
      {/* Not `disabled` while busy: a disabled button drops focus, which must return here. */}
      <button
        type="button"
        className="ope-entry__button"
        aria-busy={busy || undefined}
        onClick={() => {
          if (!busy) void open();
        }}
      >
        打开工程…
      </button>
      {openedDir !== null && (
        <span className="ope-entry__status" role="status" title={openedDir}>
          已打开 {folderName(openedDir)}
        </span>
      )}
      {failure !== null && (
        <OpenProjectErrors result={failure} onClose={() => setFailure(null)} onOpened={handleOpened} />
      )}
    </div>
  );
}
