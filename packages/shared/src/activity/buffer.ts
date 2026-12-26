export function createActivityBuffer<T extends { workspaceId: string }>(
  insert: (workspaceId: string, events: T[]) => Promise<number>,
  report: (count: number) => void,
  options: { capacity?: number; batchSize?: number; intervalMs?: number } = {},
) {
  const capacity = options.capacity ?? 1000;
  const size = options.batchSize ?? 60;
  const pending: T[] = [];
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let written = 0,
    dropped = 0,
    insertFailures = 0,
    closing = false;
  const metrics = () => ({ written, dropped, insertFailures, buffered: pending.length });
  function schedule(delay: number) {
    if (timer || running || closing) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, delay);
    if (typeof timer === 'object' && 'unref' in timer) (timer as { unref: () => void }).unref();
  }
  function flush() {
    if (running) return running;
    if (timer) clearTimeout(timer);
    timer = undefined;
    const batch = pending.splice(0, size);
    if (!batch.length) return Promise.resolve();
    const groups = new Map<string, T[]>();
    for (const entry of batch) {
      const group = groups.get(entry.workspaceId) ?? [];
      group.push(entry);
      groups.set(entry.workspaceId, group);
    }
    running = Promise.resolve()
      .then(async () => {
        for (const [id, group] of groups) {
          try {
            written += await insert(id, group);
          } catch {
            dropped += group.length;
            insertFailures++;
            report(group.length);
          }
        }
      })
      .finally(() => {
        running = undefined;
        if (pending.length) schedule(0);
      });
    return running;
  }
  return {
    emit(entry: T) {
      if (closing || pending.length >= capacity) {
        dropped++;
        return;
      }
      pending.push(entry);
      if (pending.length >= size && timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      schedule(pending.length >= size ? 0 : (options.intervalMs ?? 120));
    },
    metrics,
    flush,
    async shutdown() {
      closing = true;
      await flush();
      while (pending.length) await flush();
    },
  };
}
