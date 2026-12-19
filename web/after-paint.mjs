const pending = new WeakMap();
const flights = new WeakMap();

// The center is already drawn. Its post-paint reads (including those
// triggered by scroll and resize observers) belong to the landing frame.
export function holdAfterPaint(win, landing) {
  const previous = flights.get(win);
  if (previous) landing = Promise.all([previous, landing]);
  flights.set(win, landing);
  landing.then(() => {
    if (flights.get(win) === landing) flights.delete(win);
  });
}

export function swipeLanding(win) {
  return flights.get(win);
}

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
      const landing = flights.get(win);
      if (landing) { landing.then(finish); return; }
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
    batch.frame = win.requestAnimationFrame(() => {
      // Later enqueues can follow writes that still need their own paint.
      pending.delete(win);
      batch.task = win.setTimeout(finish, 0);
    });
  }
  const job = { read };
  batch.jobs.add(job);
  return () => {
    if (!batch.jobs.delete(job) || batch.jobs.size) return;
    if (pending.get(win) === batch) pending.delete(win);
    win.cancelAnimationFrame(batch.frame);
    if (batch.task !== undefined) win.clearTimeout(batch.task);
  };
}
