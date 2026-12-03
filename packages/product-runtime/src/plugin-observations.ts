import type { Writable } from 'node:stream';

/** Keep a single write in flight even when the diagnostic destination is slow. */
export function createPluginObservationQueue(sink: Writable, capacity = 128) {
  const queue: string[] = [];
  let scheduled = false;
  let dropped = 0;
  let failed = false;
  let reportedDrops = false;
  function fail() {
    failed = true;
    queue.length = 0;
    dropped = 0;
  }
  sink.on('error', fail);
  function schedule() {
    if (failed || scheduled || (!queue.length && !dropped)) return;
    scheduled = true;
    setImmediate(() => {
      if (failed) return;
      const reportDrops = dropped > 0 && (!reportedDrops || !queue.length);
      const line = reportDrops
        ? JSON.stringify({ kind: 'plugin-tool-observations-dropped', count: dropped })
        : queue.shift()!;
      if (reportDrops) dropped = 0;
      reportedDrops = reportDrops;
      function finished(error?: Error | null) {
        scheduled = false;
        if (error) fail();
        else schedule();
      }
      try { sink.write(line + '\n', finished); }
      catch { finished(new Error('plugin-observation-write-failed')); }
    });
  }
  return (event: object) => {
    if (failed || sink.destroyed || !sink.writable) return;
    if (queue.length >= capacity) dropped++;
    else queue.push(JSON.stringify(event));
    schedule();
  };
}
