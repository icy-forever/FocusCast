import { app, type IpcMainInvokeEvent, type Session } from 'electron';
import { isAllowedRequestUrl, isAppEntryUrl, type NetworkPolicy } from './networkPolicy';

/**
 * Cancels every request from `session` that the network policy does not allow.
 * `onBeforeRequest` keeps a single listener per session, so calling this twice is harmless.
 */
export function installNetworkGuard(session: Session, policy: NetworkPolicy, onBlocked?: () => void): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedRequestUrl(details.url, policy);
    if (!allowed) {
      if (onBlocked) onBlocked();
      else console.warn('[security] blocked a non-local request');
    }
    callback({ cancel: !allowed });
  });
}

/** Applies the network guard to the default session and to every session created later. */
export function installNetworkGuardForAllSessions(
  defaultSession: Session,
  policy: NetworkPolicy,
  onBlocked?: () => void,
): void {
  installNetworkGuard(defaultSession, policy, onBlocked);
  app.on('session-created', (session) => installNetworkGuard(session, policy, onBlocked));
}

/**
 * Locks down every webContents the app creates: no navigation away from the entry document,
 * no new windows, no <webview>.
 */
export function installWebContentsGuards(entryUrl: string): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => {
      if (!isAppEntryUrl(event.url, entryUrl)) {
        event.preventDefault();
      }
    });
    contents.on('will-redirect', (event) => {
      if (!isAppEntryUrl(event.url, entryUrl)) {
        event.preventDefault();
      }
    });
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

/** IPC calls are accepted only from the main frame of the app's own entry document. */
export function isTrustedIpcSender(event: Pick<IpcMainInvokeEvent, 'senderFrame'>, entryUrl: string): boolean {
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false;
  return isAppEntryUrl(frame.url, entryUrl);
}
