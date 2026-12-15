/**
 * Crash-safe file replacement (Requirement 5.3): write `<target>.tmp` in the same folder, fsync
 * it, close it, then rename it over `<target>`. A failure at any step leaves `<target>` as it was
 * and removes the temporary file.
 */

export interface WritableFileHandle {
  writeFile(data: string, encoding: 'utf8'): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The file system calls the writer needs; `node:fs/promises` satisfies it. */
export interface AtomicWriteFs {
  open(file: string, flags: 'w'): Promise<WritableFileHandle>;
  rename(from: string, to: string): Promise<void>;
  rm(target: string, options: { force: boolean }): Promise<void>;
}

export interface AtomicWriteOptions {
  /** Total rename attempts when Windows reports the target as locked. Default 5. */
  readonly renameAttempts?: number;
  /** Delay before the second attempt; doubles after each failure. Default 25 ms. */
  readonly renameRetryDelayMs?: number;
  /** Injectable for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Error codes Windows returns while another process (antivirus, search indexer, backup tools)
 * briefly holds the target open without FILE_SHARE_DELETE. Retrying usually succeeds.
 */
const TRANSIENT_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code: unknown = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export async function writeFileAtomic(
  fs: AtomicWriteFs,
  target: string,
  data: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const tmp = `${target}.tmp`;
  try {
    await writeAndSync(fs, tmp, data);
    await renameWithRetry(fs, tmp, target, options);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeAndSync(fs: AtomicWriteFs, file: string, data: string): Promise<void> {
  const handle = await fs.open(file, 'w');
  let failure: { error: unknown } | undefined;
  try {
    await handle.writeFile(data, 'utf8');
    // Flush to disk before the rename makes the new content visible, so a power cut cannot
    // leave a renamed but empty project.json behind.
    await handle.sync();
  } catch (error) {
    failure = { error };
  }
  try {
    await handle.close();
  } catch (error) {
    failure ??= { error };
  }
  if (failure !== undefined) throw failure.error;
}

async function renameWithRetry(
  fs: AtomicWriteFs,
  from: string,
  to: string,
  options: AtomicWriteOptions,
): Promise<void> {
  const attempts = Math.max(1, options.renameAttempts ?? 5);
  const sleep = options.sleep ?? defaultSleep;
  let delay = options.renameRetryDelayMs ?? 25;
  for (let attempt = 1; ; attempt++) {
    try {
      // On Windows, Node's rename uses MoveFileEx with MOVEFILE_REPLACE_EXISTING.
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = errorCode(error);
      if (attempt >= attempts || code === undefined || !TRANSIENT_RENAME_ERRORS.has(code)) throw error;
      await sleep(delay);
      delay *= 2;
    }
  }
}
