// Advance refusal backoff and the warning threshold explicitly. Keep live
// delivery, rendering, transport deadlines and session renewal on real time.
export function installClock({ longOnly = false } = {}) {
  const schedule = window.setTimeout, cancel = window.clearTimeout;
  const timers = new Map();
  let id = 0, now = 0;
  window.setTimeout = (fn, ms, ...args) => {
    const backoff = ms >= 3000 && ms < 4000 || !longOnly && [250, 750, 1500].includes(ms);
    if (!backoff && ms !== 30000) return schedule(fn, ms, ...args);
    timers.set(--id, { at: now + Math.floor(ms), ms, run: () => fn(...args) });
    return id;
  };
  window.clearTimeout = key => { if (!timers.delete(key)) cancel(key); };
  window.refusals = {
    delays: () => [...timers.values()].filter(row => row.ms !== 30000).map(row => row.at - now),
    pending: () => timers.size,
    advance(ms) {
      now += ms;
      for (const [key, row] of timers) {
        if (row.at <= now && timers.delete(key)) row.run();
      }
    },
  };
}
