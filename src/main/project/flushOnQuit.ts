import { NATIVE_CLOSE, type CloseCheck } from '../../shared/nativeClose';
import type { App, BrowserWindow, IpcMain, IpcMainEvent } from 'electron';

export type ExitBlock = 'recording' | 'recording-save' | 'export' | 'busy' | 'unsaved';
export type ExitChoice = 'return' | 'retry' | 'discard';

/** Re-check after the asynchronous renderer/disk barrier: a shortcut can start a job while waiting. */
export async function authorizeExit(ports: {
  readonly block: () => ExitBlock | undefined;
  readonly checkEditor: () => Promise<CloseCheck>;
  readonly flush: () => Promise<boolean>;
  readonly decide: (reason: ExitBlock) => Promise<ExitChoice>;
}): Promise<boolean> {
  for (;;) {
    const block = ports.block();
    if (block) { await ports.decide(block); return false; }
    const check = await ports.checkEditor();
    const afterEditor = ports.block();
    if (afterEditor) { await ports.decide(afterEditor); return false; }
    if (check === 'busy') { await ports.decide('busy'); return false; }
    if (check === 'ready' && await ports.flush()) {
      const afterDisk = ports.block();
      if (afterDisk) { await ports.decide(afterDisk); return false; }
      return true;
    }
    const choice = await ports.decide('unsaved');
    if (choice === 'return') return false;
    if (choice === 'discard') {
      const active = ports.block();
      if (active) { await ports.decide(active); return false; }
      return true;
    }
    // Retry is user driven. Never schedule implicit retries or proceed after a failed save.
  }
}

interface Options {
  readonly app: Pick<App, 'on' | 'quit'>;
  readonly ipc: Pick<IpcMain, 'on'>;
  readonly trusted: (event: IpcMainEvent) => boolean;
  readonly window: () => BrowserWindow | undefined;
  readonly block: () => ExitBlock | undefined;
  readonly flush: () => Promise<boolean>;
  readonly decide: (reason: ExitBlock, parent?: BrowserWindow) => Promise<ExitChoice>;
  readonly cleanup: () => Promise<void>;
  readonly onError: (error: unknown) => void;
  readonly quitWhenClosing: boolean;
  readonly timeoutMs?: number;
}

/** Keep the primary renderer alive until its latest *confirmed* edit has crossed the disk barrier. */
export function installNativeClose(opts: Options) {
  let nextId = 0;
  let approvedApp = false;
  let approvedWindow: BrowserWindow | undefined;
  let checking = false;
  let quitting = false;
  let waiter: { readonly id: number; readonly sender: number; readonly reply: (value: CloseCheck) => void } | undefined;

  opts.ipc.on(NATIVE_CLOSE.reply, (event, id: unknown, value: unknown) => {
    const request = waiter;
    if (!request || request.id !== id || request.sender !== event.sender.id || !opts.trusted(event)) return;
    if (value === 'ready' || value === 'unsaved' || value === 'busy') request.reply(value);
  });

  function prepare(win?: BrowserWindow): Promise<CloseCheck> {
    if (!win || win.isDestroyed()) return Promise.resolve('ready');
    const content = win.webContents;
    if (content.isDestroyed() || content.isCrashed()) return Promise.resolve('unsaved');
    const id = ++nextId;
    return new Promise((resolve) => {
      const finish = (value: CloseCheck) => {
        clearTimeout(t);
        if (waiter?.id === id) waiter = undefined;
        resolve(value);
      };
      const t = setTimeout(() => finish('unsaved'), opts.timeoutMs ?? 12000);
      waiter = { id, sender: content.id, reply: finish };
      try { content.send(NATIVE_CLOSE.prepare, id); } catch { finish('unsaved'); }
    });
  }

  function request(asQuit: boolean): void {
    quitting ||= asQuit;
    if (checking) return;
    checking = true;
    const win = opts.window();
    void (async () => {
      let leaving = false;
      try {
        const ok = await authorizeExit({
          block: opts.block,
          checkEditor: () => prepare(win),
          flush: async () => {
            try { return await opts.flush(); }
            catch (error) { opts.onError(error); return false; }
          },
          decide: (reason) => opts.decide(reason, win?.isDestroyed() ? undefined : win),
        });
        if (!ok) return;
        leaving = true;
        if (quitting || !win || win.isDestroyed()) {
          approvedApp = true;
          try { await opts.cleanup(); } catch (error) { opts.onError(error); }
          opts.app.quit();
        } else {
          approvedWindow = win;
          win.close();
          approvedWindow = undefined;
        }
      } catch (error) {
        leaving = false;
        opts.onError(error);
      } finally {
        checking = false;
        quitting = false;
        if (!leaving && win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
          try { win.webContents.send(NATIVE_CLOSE.release); } catch { /* renderer already missing */ }
        }
      }
    })();
  }
  opts.app.on('before-quit', (event) => {
    if (approvedApp) return;
    event.preventDefault();
    request(true);
  });
  return {
    watch(win: BrowserWindow) {
      win.on('close', (event) => {
        if (approvedApp || approvedWindow === win) return;
        event.preventDefault();
        request(opts.quitWhenClosing);
      });
    },
    get checking() { return checking || approvedApp; },
  };
}
