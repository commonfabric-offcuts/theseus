const pending = new WeakMap();
const flights = new WeakMap();
const layouts = new WeakMap();

function measureLayoutJobs(jobs) {
  const writes = [];
  const run = callback => {
    try { return callback(); }
    catch (error) { queueMicrotask(() => { throw error; }); }
  };
  for (const job of jobs) {
    const write = run(job.read);
    if (write) writes.push({ job, write });
  }
  return () => {
    for (const { job, write } of writes) if (jobs.has(job)) run(write);
    jobs.clear();
  };
}

// Read geometry after the browser lays out this frame, before it paints.
// Start observing in rAF so a resize triggered by a write cannot re-enter
// this batch. Observing a nonempty root gives one initial size notification
// even if the viewport didn't resize.
export function onLayout(win, read) {
  if (!win?.requestAnimationFrame) return afterPaint(win, read);
  let batch = layouts.get(win);
  if (!batch) {
    batch = { jobs: new Set() };
    layouts.set(win, batch);
    const measure = () => {
      batch.observer?.disconnect();
      layouts.delete(win);
      batch.write = measureLayoutJobs(batch.jobs);
    };
    const root = win.document?.documentElement;
    if (root && win.ResizeObserver) batch.observer = new win.ResizeObserver(measure);
    batch.frame = win.requestAnimationFrame(() => {
      if (!batch.observer) { measure(); batch.write(); return; }
      // Resize observers run in creation order. Let the roster and other
      // observers installed during opening read before writing Copy positions.
      batch.writer = new win.ResizeObserver(() => {
        batch.writer.disconnect();
        batch.write();
      });
      batch.observer.observe(root);
      batch.writer.observe(root);
    });
  }
  const job = { read };
  batch.jobs.add(job);
  return () => {
    if (!batch.jobs.delete(job) || batch.jobs.size) return;
    if (layouts.get(win) === batch) layouts.delete(win);
    win.cancelAnimationFrame(batch.frame);
    batch.observer?.disconnect();
    batch.writer?.disconnect();
  };
}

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
      measureLayoutJobs(batch.jobs)();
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
