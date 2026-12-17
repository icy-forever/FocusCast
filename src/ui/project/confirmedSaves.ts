/** A renderer submission is only accepted into the main process's debounce, not yet on disk. */
export function createConfirmedSaves<T>(
  write: (snapshot: T) => Promise<string | undefined>,
  flush: () => Promise<string | undefined>,
  report: (error: string) => void,
  delayMs = 2000,
) {
  let requested = 0;
  let accepted = 0;
  let persisted = 0;
  let tail = Promise.resolve();
  let disk = Promise.resolve(true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelScheduled = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  async function errorFrom(operation: () => Promise<string | undefined>): Promise<string | undefined> {
    try { return await operation(); }
    catch { return '工程尚未写入磁盘。请重试保存。'; }
  }
  function persist(revision: number): Promise<boolean> {
    disk = disk.then(async () => {
      if (revision !== requested || revision !== accepted) return false;
      if (revision === persisted) return true;
      const error = await errorFrom(flush);
      if (error === undefined) persisted = revision;
      // A delayed response for an older edit cannot change the status of a newer edit.
      if (revision === requested) report(error ?? '');
      return error === undefined;
    });
    return disk;
  }
  function enqueue(snapshot: T): Promise<void> {
    cancelScheduled();
    const revision = ++requested;
    tail = tail.then(async () => {
      const error = await errorFrom(() => write(snapshot));
      if (error === undefined) accepted = revision;
      if (revision !== requested) return;
      if (error !== undefined) { report(error); return; }
      // Observe the normal write after the quiet window. Main still owns debounce,
      // atomic replacement and shutdown flushing if the renderer disappears.
      timer = setTimeout(() => { timer = undefined; void persist(revision); }, delayMs);
    });
    return tail;
  }
  async function settled(): Promise<boolean> {
    for (;;) {
      cancelScheduled();
      const revision = requested;
      await tail;
      if (revision !== requested) continue;
      cancelScheduled();
      if (accepted !== revision) return false;
      const ok = await persist(revision);
      if (revision === requested) return ok;
    }
  }
  return {
    enqueue,
    settled,
    async retry(snapshot: T) {
      // If main already accepted the project, retry just the disk write.
      if (accepted !== requested) await enqueue(snapshot);
      return settled();
    },
    cancelScheduled,
  };
}
