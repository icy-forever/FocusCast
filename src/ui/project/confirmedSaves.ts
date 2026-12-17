/** Each confirmed edit is saved in order, using the existing update channel. Drafts never enter. */
export function createConfirmedSaves<T>(write: (snapshot: T) => Promise<string | undefined>, report: (error: string) => void) {
  let requested = 0;
  let saved = 0;
  let tail = Promise.resolve();
  return {
    enqueue(snapshot: T) {
      const revision = ++requested;
      tail = tail.then(async () => {
        let error: string | undefined;
        try { error = await write(snapshot); } catch { error = '此次编辑尚未保存。'; }
        if (error === undefined) saved = revision;
        // A result for an older queued edit cannot clear an error or mark the latest edit saved.
        if (revision === requested) report(error ?? '');
      });
      return tail;
    },
    async settled() {
      let wait;
      do { wait = tail; await wait; } while (wait !== tail);
      return requested === saved;
    },
  };
}
