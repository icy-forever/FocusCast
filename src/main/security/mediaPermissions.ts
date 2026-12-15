import type { Session } from 'electron';
import { isAppEntryUrl } from './networkPolicy';

/**
 * Permissions granted to the app's own entry document: camera/microphone (`media`) and the
 * display-capture used for system-audio loopback in the hidden recorder window. Every other
 * permission, and every request from any other origin, is denied.
 */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['media', 'display-capture']);

export function isPermissionAllowed(permission: string, requestingUrl: string | undefined, entryUrl: string): boolean {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false;
  if (!requestingUrl) return false;
  if (isAppEntryUrl(requestingUrl, entryUrl)) return true;
  // Permission checks pass only the origin; for file:// the origin is opaque ("file:///").
  try {
    const target = new URL(requestingUrl);
    const entry = new URL(entryUrl);
    if (entry.protocol === 'file:') return target.protocol === 'file:' && target.hostname === '';
    return target.origin === entry.origin;
  } catch {
    return false;
  }
}

export function installMediaPermissionHandlers(session: Session, entryUrl: string): void {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(isPermissionAllowed(permission, details.requestingUrl ?? contents?.getURL(), entryUrl));
  });
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    return isPermissionAllowed(permission, details.requestingUrl ?? (requestingOrigin || contents?.getURL()), entryUrl);
  });
}
