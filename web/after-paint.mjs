const pending = new WeakMap();

// A read may return a write. Run all reads after layout, then apply the
// writes together so one callback's styling cannot force another's read.
export function afterPaint(win, read) {
  if (!win?.requestAnimationFrame || !win.setTimeout) {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) read()?.(); });
    return () => { cancelled = true; };
  }
  let batch = pending.get(win);
  if (!batch) {
    batch = { jobs: new Set() };
    pending.set(win, batch);
    const finish = () => {
      pending.delete(win);
      const writes = [];
      const run = callback => {
        try { return callback(); }
        catch (error) { queueMicrotask(() => { throw error; }); }
      };
      for (const job of batch.jobs) {
        const write = run(job.read);
        if (write) writes.push({ job, write });
      }
      for (const { job, write } of writes) if (batch.jobs.has(job)) run(write);
      batch.jobs.clear();
    };
    batch.frame = win.requestAnimationFrame(() => { batch.task = win.setTimeout(finish, 0); });
  }
  const job = { read };
  batch.jobs.add(job);
  return () => {
    batch.jobs.delete(job);
    if (batch.jobs.size || pending.get(win) !== batch) return;
    pending.delete(win);
    win.cancelAnimationFrame(batch.frame);
    if (batch.task !== undefined) win.clearTimeout(batch.task);
  };
}
