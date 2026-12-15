/**
 * Network allowlist for every Electron session (Requirement 27.8: recordings, the input event
 * log and project data must never leave the machine).
 *
 * Pure functions only, so the policy can be unit tested without Electron. The session wiring
 * lives in `guards.ts`.
 */

export interface NetworkPolicy {
  /**
   * Origin of the Vite dev server, e.g. `http://localhost:5173`. Development only; it must be a
   * loopback origin produced by `resolveDevServerOrigin`.
   */
  readonly devServerOrigin?: string | undefined;
  /** Custom schemes the app registers itself and serves from local disk (without the colon). */
  readonly appSchemes?: readonly string[];
}

/** Schemes that never touch the network. `file:` is handled separately (UNC paths). */
const LOCAL_SCHEMES: ReadonlySet<string> = new Set(['devtools:', 'blob:', 'data:']);

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseUrl(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

/**
 * Returns the origin of the dev server URL if it is an http(s) loopback URL, otherwise
 * `undefined`. A non-loopback value is ignored so a stray environment variable cannot open a
 * path to a remote host.
 */
export function resolveDevServerOrigin(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  const url = parseUrl(rawUrl);
  if (!url) return undefined;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (!LOOPBACK_HOSTNAMES.has(url.hostname)) return undefined;
  return url.origin;
}

/** Decides whether a request issued by a renderer may proceed. Everything else is cancelled. */
export function isAllowedRequestUrl(rawUrl: string, policy: NetworkPolicy): boolean {
  const url = parseUrl(rawUrl);
  if (!url) return false;

  if (LOCAL_SCHEMES.has(url.protocol)) return true;

  // file://host/share/... is a UNC path on Windows and would reach out over SMB.
  if (url.protocol === 'file:') return url.hostname === '';

  if (policy.appSchemes?.some((scheme) => `${scheme}:` === url.protocol)) return true;

  const devOrigin = resolveDevServerOrigin(policy.devServerOrigin);
  if (devOrigin) {
    const dev = new URL(devOrigin);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.origin === dev.origin;
    }
    // Vite HMR websocket on the same host and port.
    const wsProtocol = dev.protocol === 'https:' ? 'wss:' : 'ws:';
    if (url.protocol === wsProtocol) {
      return url.host === dev.host;
    }
  }

  return false;
}

/**
 * True if `targetUrl` is the app's own entry document (same scheme, origin and path; query and
 * hash ignored). Used to allow reloads, reject every other navigation and authenticate IPC
 * senders.
 */
export function isAppEntryUrl(targetUrl: string, entryUrl: string): boolean {
  const target = parseUrl(targetUrl);
  const entry = parseUrl(entryUrl);
  if (!target || !entry) return false;
  if (target.protocol !== entry.protocol) return false;
  if (target.protocol === 'file:') {
    return target.hostname === '' && target.pathname === entry.pathname;
  }
  return target.origin === entry.origin && target.pathname === entry.pathname;
}
