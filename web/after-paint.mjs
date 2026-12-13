// Run geometry reads in a task after the browser has laid out the frame.
export function afterPaint(win, callback) {
  if (!win?.requestAnimationFrame || !win.setTimeout) {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) callback(); });
    return () => { cancelled = true; };
  }
  let task;
  const frame = win.requestAnimationFrame(() => { task = win.setTimeout(callback, 0); });
  return () => {
    win.cancelAnimationFrame(frame);
    if (task !== undefined) win.clearTimeout(task);
  };
}
