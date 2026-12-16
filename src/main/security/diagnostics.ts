/**
 * The diagnostics log intentionally has no field for free text, input events, file names, URLs,
 * device names or stack traces. It is different from the explicitly enabled project input log.
 */
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export const DIAGNOSTIC_KINDS = [
  'project_save_failed', 'app_quit_flush_failed', 'capture_setup_failed', 'capture_runtime_failed',
  'capture_device_permission', 'capture_device_lost', 'capture_recovery_failed', 'export_failed', 'network_request_blocked',
] as const;
export type DiagnosticKind = typeof DIAGNOSTIC_KINDS[number];
const events = new Set<string>(DIAGNOSTIC_KINDS);
const codes = new Set(['EACCES','EPERM','ENOENT','ENOSPC','EBUSY','EIO','EEXIST','permission','detached','unsupported']);
const MAX = 128 * 1024;

function safeCode(error: unknown): string | undefined {
  const value = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : error;
  return typeof value === 'string' && codes.has(value) ? value : undefined;
}
export function diagnosticLine(kind: DiagnosticKind, error: unknown, timestamp = new Date()): string | undefined {
  if (!events.has(kind)) return undefined;
  const code = safeCode(error);
  return JSON.stringify({ at: timestamp.toISOString(), kind, ...(code ? { code } : {}) }) + '\n';
}
export function createDiagnostics(file: string, now = () => new Date()) {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    report(kind: DiagnosticKind, error?: unknown): void {
      const line = diagnosticLine(kind, error, now());
      if (!line) return;
      queue = queue.then(async () => {
        await mkdir(dirname(file), { recursive: true });
        if (((await stat(file).catch(() => undefined))?.size ?? 0) > MAX) {
          await rename(file, file + '.1').catch(() => undefined);
        }
        await appendFile(file, line, { encoding: 'utf8', mode: 0o600 });
      }).catch(() => undefined);
    },
    async flush(): Promise<void> { await queue; },
  };
}
