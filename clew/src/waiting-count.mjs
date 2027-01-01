// The panel can report a global count only in Everywhere. An answer in
// either scope needs a fresh global snapshot, even if Live got there first.
export function waitingCount(signal, read, paint) {
  let revision = 0, pending;

  function show(count) {
    if (signal.aborted || !Number.isSafeInteger(count) || count < 0) return;
    paint(count);
  }

  async function refresh(readClass = 'background') {
    const foreground = readClass === 'foreground';
    if (signal.aborted) return;
    if (!foreground && pending?.foreground) {
      pending.again = true;
      return;
    }
    if (foreground) revision++;
    pending?.controller.abort();
    const controller = new AbortController();
    const current = pending = { controller, foreground };
    const request = AbortSignal.any([signal, controller.signal]);
    try {
      // A busy foreground count must eventually yield to healthy Live reads.
      const count = await read({ signal: request, readClass,
        ...(!foreground && { whileBusy: () => !request.aborted }) });
      if (!request.aborted) show(count);
    } catch {
      // Keep the last confirmed count. Give a refused answer one passive retry.
      if (foreground && !request.aborted) current.again = true;
    } finally {
      if (pending === current) {
        pending = null;
        if (current.again) void refresh();
      }
    }
  }

  function panelRead() {
    const started = revision;
    return count => {
      if (started !== revision) return;
      if (pending?.foreground) {
        pending.again = true;
        return;
      }
      pending?.controller.abort();
      show(count);
    };
  }
  return { refresh, panelRead };
}
