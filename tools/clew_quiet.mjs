// All logical CPUs share one denominator. Reading os.cpus() spawns no helper.
import assert from 'node:assert/strict';
import {cpus} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

const sampleSeconds = 3;
const sampleMs = sampleSeconds * 1000;
// A timer can wake a fraction of a millisecond early. A stalled timer
// averages over old idle time and cannot establish a quiet start.
export const validWindow = ms => Number.isFinite(ms) && ms >= sampleMs && ms <= sampleMs + 500;
export function quietSettings(maxBusyPercent = 15, waitSeconds = 60) {
  maxBusyPercent = Number(maxBusyPercent);
  waitSeconds = Number(waitSeconds);
  assert(maxBusyPercent > 0 && maxBusyPercent <= 100, 'Expected --max-busy-percent in (0, 100]');
  assert(Number.isSafeInteger(waitSeconds) && waitSeconds >= sampleSeconds, 'Expected --wait-seconds of at least 3');
  return {maxBusyPercent, waitSeconds, sampleSeconds};
}

export function busyPercent(start, end) {
  assert(start.length && start.length === end.length, 'Missing or changed CPU set');
  let busy = 0, idle = 0;
  for (let i = 0; i < start.length; i++) {
    for (const key of ['user','nice','sys','irq','idle']) {
      const delta = end[i].times[key] - start[i].times[key];
      assert(Number.isFinite(delta) && delta >= 0, 'Invalid CPU counter change');
      if (key === 'idle') idle += delta;
      else busy += delta;
    }
  }
  assert(busy + idle > 0, 'CPU counters did not advance');
  return 100 * busy / (busy + idle);
}

// The admission sample is separate from every case. A busy sample can
// only delay a start. A case that has already begun is never repeated.
export async function waitForQuiet(settings, record, {
  read = cpus, sleep = delay, now = () => performance.now(),
} = {}) {
  const {maxBusyPercent, waitSeconds} = settings;
  const started = now();
  let start = read(), previous = started;
  for (;;) {
    await sleep(sampleMs);
    const end = read(), tick = now();
    record.busyPercent = busyPercent(start, end);
    record.sampleMs = tick - previous;
    record.waitedMs = tick - started;
    record.samples = (record.samples ?? 0) + 1;
    const valid = validWindow(record.sampleMs);
    if (!valid) (record.discardedMs ??= []).push(record.sampleMs);
    const remaining = waitSeconds * 1000 - record.waitedMs;
    if (valid && remaining >= 0 && record.busyPercent < maxBusyPercent) return end;
    if (remaining < sampleMs) {
      throw Error('Machine not quiet: ' + record.busyPercent.toFixed(3) +
        '% busy, need under ' + maxBusyPercent + '% within ' + waitSeconds + ' seconds');
    }
    previous = tick;
    start = end;
  }
}
