import { startupModules } from './page-modules.mjs';
// Own-action observations. No ambient "last action", writing, or awaited report.
const copy = value => structuredClone(value);
const realTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) };
const finite = value => Number.isFinite(value) && value >= 0 ? Math.min(value, 3600000) : 0;
const reportMs = value => Math.round(value * 1000) / 1000;
const editSample = kind => kind === 'edit_open' || kind === 'edit_save';
const terminalSamples = new Set(['agents_open', 'wiki_open', 'fold', 'star', 'choose', 'edit_open', 'edit_save']);
// Only recorder-generated request IDs correlate these phases. The command
// operation, submission and message identifiers stay off the timing record.
const privateCommand = kind => kind === 'star' || kind === 'choose' || editSample(kind);
const editCommands = new Set(['message.edit', 'message.edit_draft', 'message.edit_close', 'message.edit_open']);
const burdenKeys = ['loaded_messages', 'retained_messages', 'rendered_cards', 'window_limit'];
const id = () => crypto.randomUUID();
const endpointPhase = name => name.endsWith('_dom') || ['input', 'reply_focused', 'edit_focused', 'edit_prior_draft', 'edit_shown', 'edit_confirmed', 'edit_closed', 'edit_read', 'edit_draft_wait', 'composer_settled', 'action_end', 'frame1', 'frame2'].includes(name);
const sendDetailPriority = 5;
const admissionPriority = 7;
const requestPriority = 8;
const callIdentifier = /^[a-z][a-z0-9_.-]{0,63}$/;

// Journal and queue detail can fill a trace before its final request starts.
// Keep request milestones and paint while either limit still has room for them.
function phasePriority(name, request, phases) {
  if (name.startsWith('journal_')) return 0;
  switch (name) {
    case 'api_queue': return 1;
    // Keep the start of the post-send interval ahead of diagnostic spans,
    // even when a later placement read adds another response.
    case 'response_decoded': return request && phases.some(phase =>
      phase.name === 'fetch_dispatch' && phase.request === request && phase.call === 'message.send') ? 6 : 2;
    case 'session_queue': return 3;
    case 'server_admission': return admissionPriority;
    case 'fetch_dispatch':
    case 'response_headers':
    case 'server_store': return requestPriority;
    default: return endpointPhase(name) ? 9 : name.startsWith('send_') ? sendDetailPriority : 4;
  }
}

function phaseToDrop(phases, below = Infinity) {
  let drop = -1;
  for (const [index, phase] of phases.entries()) {
    const priority = phasePriority(phase.name, phase.request, phases);
    if (priority < below) {
      drop = index;
      below = priority;
      if (priority === 0) break;
    }
  }
  return drop;
}

function trimReportPhases(row, tooLarge, below) {
  while (tooLarge(row)) {
    const drop = phaseToDrop(row.phases, below);
    if (drop < 0) return;
    row.phases.splice(drop, 1);
    row.dropped_phases++;
  }
}

function compactRequestOperations(row) {
  const operations = new Map();
  for (const phase of row.phases) {
    if (phase.name === 'fetch_dispatch' && phase.request && phase.operation) {
      operations.set(phase.request, phase.operation);
    }
  }
  // The dispatch still correlates the operation with every milestone sharing its request ID.
  const phases = row.phases.map(phase =>
    phase.name !== 'fetch_dispatch' && operations.get(phase.request) === phase.operation
      ? { ...phase, operation: null } : phase);
  return { ...row, phases };
}

// Use the same notTaken kind as the card, without reporting its error text.
export function timingFailure(kind) {
  return kind === 'unconfirmed' ? 'unknown' : kind === 'unreached' ? 'transport' : 'refused';
}

export function timingCall(timing, method, ...args) {
  try { return timing?.[method]?.(...args); } catch { return undefined; }
}

export function finishPaint(timing, phase) {
  if (!timing || timingCall(timing, 'hasEndpoint', phase)) return;
  timingCall(timing, 'endpoint', phase);
  timingCall(timing, 'finish');
}

export function finishUnpainted(timing, phase) {
  if (timing && !timingCall(timing, 'hasEndpoint', phase)) timingCall(timing, 'finish', 'incomplete');
}

export function loadTimedModule(timing, load) {
  const end = timingCall(timing, 'span', 'module_load');
  const loading = load();
  return end ? loading.finally(() => timingCall(end, 'call')) : loading;
}

// A shared view can already be dispatched when the first timed reader joins.
// Retain its bounded phase offsets until the readers receive the answer.
export class SharedReadTiming {
  constructor() { this.phases = []; this.counts = new Map(); }

  requestId() { return id(); }
  wantsResourceTag() { return false; }

  mark(name, fields) {
    if (this.phases.length >= 32) return;
    const at = performance.now();
    if (name === 'response_headers' && fields?.request) {
      // A later reader can join after dispatch. Keep the transport's full duration
      // even when that reader's action-relative offsets begin at zero.
      const dispatch = this.phases.find(phase => phase.name === 'fetch_dispatch' && phase.fields.request === fields.request);
      if (dispatch) fields = { ...fields, duration_ms: at - dispatch.at };
    }
    this.phases.push({ name, fields, at });
  }

  count(name) { this.counts.set(name, (this.counts.get(name) ?? 0) + 1); }

  apply(trace) {
    for (const { name, fields, at } of this.phases) timingCall(trace, 'observedMark', name, at, fields);
    for (const [name, count] of this.counts) timingCall(trace, 'count', name, count);
  }
}

// One pending diagnostic envelope, including its original authority, survives an
// uncertain report. Session/token renewal does not change that fingerprint.
export function actionReporter({ instanceId, send, authority }) {
  let saved = null;
  return (records, operation) => {
    if (saved?.operation_id !== operation) {
      const { authority_id, authority_epoch } = authority();
      saved = { v: 1, instance_id: instanceId, operation_id: operation, kind: 'performance.record', target: {},
        expected: { authority: { authority_id, authority_epoch } }, args: { records: copy(records) } };
    }
    return send(copy(saved));
  };
}

function confirmedActionReport(answer, instanceId, operation) {
  return answer?.instance_id === instanceId && answer.operation_id === operation && answer.kind === 'performance.record' &&
    answer.recorded === true && answer.status === 'committed';
}

export class ActionTimings {
  constructor({ instanceId, build, report, burden = () => ({}), now = () => performance.now(), wall = () => Date.now(),
    frame = globalThis.requestAnimationFrame?.bind(globalThis), cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis),
    timers = realTimers, uuid = id, Observer = globalThis.PerformanceObserver, flushDelayMs = 10000, actionTimeoutMs = 60000 } = {}) {
    Object.assign(this, { instanceId, build, report, burden, now, wall, frame, cancelFrame, timers, uuid, Observer, flushDelayMs, actionTimeoutMs });
    this.tab = uuid(); this.records = new Map(); this.dirty = new Set(); this.localDropped = 0; this.failedReports = 0;
    this.support = { long_tasks: false, resource_timing: Boolean(globalThis.performance?.getEntriesByName), frames: Boolean(frame) };
    this.disposed = false; this.flight = null; this.reporting = null; this.demand = false; this.pendingActions = new Map();
  }

  begin(kind, event = null) {
    if (this.disposed) return null;
    const start = this.now(), values = this.burden() ?? {};
    const row = { v: 1, id: this.uuid(), tab: this.tab, sequence: 1, kind, build: this.build, started_ms: this.wall(),
      elapsed_ms: 0, outcome: 'running', operations: [], submission: null,
      burden: Object.fromEntries(burdenKeys.map(key => [key, Math.max(0, Math.min(10000000, Number.isSafeInteger(values[key]) ? values[key] : 0))])),
      phases: [], support: { ...this.support }, overhead_ms: 0, dropped_phases: 0, lost_records: this.localDropped,
      report_failures: this.failedReports, counts: { backend_puts: 0, journal_writes: 0, journal_transactions: 0, requests: 0, retries: 0 }, long_tasks: { count: 0, duration_ms: 0 }, idle: { samples: 0, maximum_gap_ms: null }, failure: null };
    const trace = new ActionTrace(this, row, start);
    this.records.set(row.id, trace); this.dirty.add(row.id);
    if (kind !== 'idle') trace.timeout = this.timers.setTimeout(() => trace.finish('incomplete', 'timeout'), this.actionTimeoutMs);
    if (kind !== 'idle') trace.mark('input');
    while (this.records.size > 128) {
      const oldest = [...this.records].find(([, trace]) => trace.row.kind !== 'idle')?.[0] ?? this.records.keys().next().value, gone = this.records.get(oldest);
      const covered = this.flight?.records.some(row => row.id === oldest && row.sequence === gone.row.sequence);
      const lost = this.dirty.has(oldest) && !covered;
      gone.retire(false); this.records.delete(oldest); this.dirty.delete(oldest); this.pendingActions.delete(oldest);
      if (lost) this.localDropped++;
    }
    this.schedule();
    row.overhead_ms += finite(this.now() - start);
    return trace;
  }

  completed(trace) {
    if (trace.row.kind === 'idle') return;
    this.pendingActions.set(trace.row.id, trace.row.sequence);
    this.schedule(true);
  }
  schedule(trigger = false) {
    if (trigger) this.demand = true;
    if (this.disposed || !this.demand || this.reporting || this.flushTimer !== undefined) return;
    this.flushTimer = this.timers.setTimeout(() => { this.flushTimer = undefined; void this.flush(); }, this.flushDelayMs);
  }

  async flush() {
    if (this.reporting) return this.reporting;
    this.timers.clearTimeout(this.flushTimer); this.flushTimer = undefined; this.demand = false;
    if (!this.flight) {
      const actions = [...this.dirty].map(key => this.records.get(key)).filter(trace =>
        trace && trace.row.kind !== 'idle' && (!terminalSamples.has(trace.row.kind) || trace.terminalAt !== undefined));
      actions.sort((a, b) => Number(this.pendingActions.has(b.row.id)) - Number(this.pendingActions.has(a.row.id)));
      const idle = this.idleTrace && !this.idleTrace.retired ? this.idleTrace : null;
      const traces = actions.slice(0, idle ? 15 : 16);
      if (traces.length && idle) traces.push(idle);
      if (!traces.length) return false;
      const began = this.now(), records = traces.map(trace => {
        const row = trace.snapshot();
        if (row.kind === 'idle') { row.outcome = 'complete'; row.elapsed_ms = finite(this.now() - trace.start); }
        return row;
      });
      const overhead = finite(this.now() - began) / records.length;
      for (const [index, row] of records.entries()) {
        row.overhead_ms = finite(row.overhead_ms + overhead);
        // The idle interval and amortized cost can widen the encoding after snapshot().
        // Freeze the fitted copy once so retries keep exactly the same batch.
        if (row.kind === 'idle' || (overhead && nearLimit.has(row))) records[index] = fitReport(row);
      }
      this.flight = { id: this.uuid(), records };
    }
    const batch = this.flight;
    let confirmed = false;
    const work = async () => {
      try {
        const answer = await this.report(copy(batch.records), batch.id);
        if (!confirmedActionReport(answer, this.instanceId, batch.id)) throw Error('Observation not confirmed');
        for (const row of batch.records) {
          if (this.records.get(row.id)?.row.sequence === row.sequence) this.dirty.delete(row.id);
          if ((this.pendingActions.get(row.id) ?? Infinity) <= row.sequence) this.pendingActions.delete(row.id);
        }
        confirmed = true;
        if (this.flight === batch) this.flight = null;
        return true;
      } catch { this.failedReports++; return false; }
      finally { this.reporting = null; if (confirmed && this.pendingActions.size) this.demand = true; this.schedule(); }
    };
    this.reporting = Promise.resolve().then(work);
    return this.reporting;
  }

  async reportOpening(row, send) {
    try {
      if (confirmedActionReport(await send(row), this.instanceId, row.id)) return true;
    } catch {
      // Transport retries are complete by the time the upload rejects.
    }
    this.failedReports++;
    return false;
  }

  observe() {
    if (this.disposed || this.observing) return;
    this.observing = true;
    // Some browsers silently ignore an unsupported entry type.
    if (this.Observer && this.Observer.supportedEntryTypes?.includes('longtask') !== false) {
      try {
        this.observer = new this.Observer(list => {
          const began = this.now();
          for (const entry of list.getEntries()) for (const trace of this.records.values()) {
            const end = trace.row.outcome === 'running' ? this.now() : trace.start + trace.row.elapsed_ms;
            const overlap = Math.min(end, entry.startTime + entry.duration) - Math.max(trace.start, entry.startTime);
            if (trace.retired || !(overlap > 0) ||
                (terminalSamples.has(trace.row.kind) && trace.terminalAt !== undefined)) continue;
            trace.change(() => {
              trace.row.long_tasks.count++;
              trace.row.long_tasks.duration_ms += finite(overlap);
              // Delivery can follow either paint. Clip to this send's own
              // pending window using entry times, never observer delivery time.
              const window = trace.pendingFrame;
              if (window) {
                const busy = Math.min(window.end, entry.startTime + entry.duration) - Math.max(window.start, entry.startTime);
                if (busy > 0) window.busy += busy;
              }
            });
          }
          const overhead = finite(this.now() - began);
          for (const trace of this.records.values()) if (!trace.retired && trace.row.outcome === 'running') trace.row.overhead_ms += overhead;
        });
        this.observer.observe({ type: 'longtask', buffered: false }); this.support.long_tasks = true;
      } catch { this.observer?.disconnect(); this.observer = null; }
    }
    let last = this.now(); const window = this.idleTrace = this.begin('idle');
    const sample = () => {
      if (this.disposed) return;
      const now = this.now(), gap = finite(Math.max(0, now - last - 5000)); last = now;
      window?.change(() => { window.row.idle.samples++; window.row.idle.maximum_gap_ms = Math.max(window.row.idle.maximum_gap_ms ?? 0, gap); });
      if (window && now - window.start >= 60000) window.change(() => {
        window.start = now; window.row.started_ms = this.wall();
        window.row.idle = { samples: 0, maximum_gap_ms: null }; window.row.long_tasks = { count: 0, duration_ms: 0 };
      });
      this.idleTimer = this.timers.setTimeout(sample, 5000);
    };
    this.idleTimer = this.timers.setTimeout(sample, 5000);
  }

  dispose({ departing = false } = {}) {
    if (this.disposed) return;
    const active = [...this.records.values()].filter(trace => trace.row.kind !== 'idle' && trace.row.outcome === 'running');
    const shouldFlush = this.demand || active.length > 0;
    for (const trace of this.records.values()) if (trace.row.outcome === 'running') trace.retire();
    this.disposed = true; this.observer?.disconnect();
    this.timers.clearTimeout(this.idleTimer); this.timers.clearTimeout(this.flushTimer); this.flushTimer = undefined;
    // An in-place switch can still report. A document leaving the browser
    // cannot reliably start a fetch here, and WebKit reports it as a page error.
    if (shouldFlush && !departing) void this.flush();
  }
}

class ActionTrace {
  constructor(owner, row, start) { Object.assign(this, { owner, row, start, frames: new Set(), endpoints: new Set(), retired: false, desired: null }); }
  change(work) {
    if (this.retired || !this.owner.records.has(this.row.id)) return;
    const began = this.owner.now();
    try { work(); this.row.sequence++; this.row.elapsed_ms = finite((this.terminalAt ?? this.owner.now()) - this.start); this.owner.dirty.add(this.row.id); this.owner.schedule(); }
    finally { this.row.overhead_ms = finite(this.row.overhead_ms + finite(this.owner.now() - began)); }
  }
  mark(name, { at_ms = finite(this.owner.now() - this.start), duration_ms = null, request = null, operation = null, clock = 'browser', call } = {}) {
    if (this.terminalAt !== undefined) return;
    // A pending edit can repaint on each state change. Keep only the first
    // visible frame, without completing the save or starting another clock.
    if (name === 'edit_shown' && (this.row.kind !== 'edit_save' || clock !== 'browser' ||
        request !== null || duration_ms !== null || this.row.phases.some(p => p.name === name))) return;
    this.change(() => {
      if (this.row.phases.length >= 32) {
        this.row.dropped_phases++;
        const index = phaseToDrop(this.row.phases, phasePriority(name, request, this.row.phases));
        if (index < 0) return;
        this.row.phases.splice(index, 1);
      }
      if (privateCommand(this.row.kind)) operation = null;
      const phase = { name, at_ms: finite(at_ms), duration_ms: duration_ms === null ? null : finite(duration_ms), request, operation, clock };
      if (name === 'fetch_dispatch' && request && typeof call === 'string' &&
          (editSample(this.row.kind) ? editCommands.has(call) : callIdentifier.test(call))) phase.call = call;
      this.row.phases.push(phase);
    });
  }
  span(name, fields = {}) {
    const start = this.owner.now(), at_ms = finite(start - this.start); let ended = false;
    return () => { if (!ended) { ended = true; this.mark(name, { ...fields, at_ms, duration_ms: finite(this.owner.now() - start) }); } };
  }
  link(operation, submission = null) {
    if (this.terminalAt !== undefined || privateCommand(this.row.kind)) return;
    this.change(() => {
      if (operation && !this.row.operations.includes(operation) && this.row.operations.length < 8) this.row.operations.push(operation);
      if (submission) this.row.submission = submission;
    });
  }
  requestId() { return this.owner.uuid(); }
  wantsResourceTag() { return !terminalSamples.has(this.row.kind); }
  observedMark(name, at, fields) {
    if (this.row.kind === 'edit_save' && at < this.start && fields?.clock !== 'server') {
      // A draft can already be in flight. Don't invent a dispatch at Done.
      if (name === 'fetch_dispatch') this.mark('edit_prior_draft', { at_ms: 0, request: fields.request });
      return;
    }
    this.mark(name, { at_ms: finite(at - this.start), ...fields });
  }
  count(name, by = 1) {
    if (this.terminalAt !== undefined) return;
    this.change(() => { if (Object.hasOwn(this.row.counts, name)) this.row.counts[name] += by; });
  }
  hasEndpoint(name) { return this.endpoints.has(name); }
  endpoint(name) {
    if (this.endpoints.has(name) || this.retired || this.terminalAt !== undefined) return;
    this.endpoints.add(name);
    this.mark(name);
    if (!this.owner.frame || this.retired) return;
    if (name === 'send_pending_dom' && this.row.support.long_tasks) {
      const pending = this.row.phases.find(phase => phase.name === name);
      if (pending) this.pendingFrame = { start: this.start + pending.at_ms, end: Infinity, busy: 0 };
    }
    const schedule = (phase, next) => {
      const token = this.owner.frame(() => {
        this.frames.delete(token);
        if (this.retired) return;
        this.mark(phase, { request: name });
        if (name === 'send_pending_dom' && phase === 'frame1' && this.pendingFrame) {
          const frame = this.row.phases.find(p => p.name === phase && p.request === name);
          if (frame) {
            this.pendingFrame.end = this.start + frame.at_ms;
            this.mark('send_pending_busy', { at_ms: this.pendingFrame.start - this.start });
          }
        }
        if (next) next(); else this.settle();
      });
      this.frames.add(token);
    };
    schedule('frame1', () => schedule('frame2'));
  }
  finish(outcome = 'complete', failure = null) {
    if (this.terminalAt !== undefined) return;
    // A switch can interrupt the optional frames after focus or redraw.
    // It cannot undo an endpoint that was already observed while visible.
    if (outcome === 'incomplete' && editSample(this.row.kind) && this.desired === 'complete' && this.endpoints.size) {
      for (const token of this.frames) this.owner.cancelFrame?.(token);
      this.frames.clear();
      this.settle();
      return;
    }
    this.desired = outcome;
    this.change(() => { this.row.failure = failure; this.row.outcome = outcome === 'complete' && this.frames.size ? 'running' : outcome; });
    this.mark('action_end');
    if (this.row.outcome !== 'running') this.seal();
    if (outcome !== 'complete' || !this.frames.size) this.owner.timers.clearTimeout(this.timeout);
  }
  seal() {
    if (this.terminalAt !== undefined) return;
    this.terminalAt = this.owner.now();
    // Frames describe later opportunities to paint. Keep the edit's reported
    // duration at actual focus or redraw, even when a frame is delayed.
    const end = editSample(this.row.kind) && this.row.outcome === 'complete'
      ? this.row.phases.find(p => this.endpoints.has(p.name)) : null;
    this.row.elapsed_ms = end?.at_ms ?? finite(this.terminalAt - this.start);
    this.owner.completed(this);
    this.releaseObserver();
  }
  settle() { if (this.terminalAt === undefined && !this.frames.size && this.desired === 'complete') { this.change(() => { this.row.outcome = 'complete'; }); this.seal(); this.owner.timers.clearTimeout(this.timeout); } }
  releaseObserver() {
    const done = this.onEnd;
    if (!done) return;
    this.onEnd = null;
    timingCall(done, 'call');
  }
  retire(report = true) {
    if (this.retired) return;
    if (report && this.row.outcome === 'running') this.finish('incomplete', 'retired');
    this.releaseObserver();
    this.retired = true; this.owner.timers.clearTimeout(this.timeout);
    for (const token of this.frames) this.owner.cancelFrame?.(token);
    this.frames.clear();
  }
  snapshot() {
    const row = copy(this.row); row.lost_records = this.owner.localDropped; row.report_failures = this.owner.failedReports;
    if (this.pendingFrame) {
      const pending = row.phases.find(phase => phase.name === 'send_pending_busy');
      if (pending) pending.duration_ms = finite(this.pendingFrame.busy);
    }
    return fitReport(row);
  }
}

// One bounded JS duration can grow by less than 32 bytes. Avoid encoding
// ordinary snapshots twice when adding their share of the recording cost.
const nearLimit = new WeakSet();
// Account for Python's two-digit negative exponents when validating a timing row.
// Other fields use the existing ASCII identifiers and bounded numeric values.
function fitReport(row) {
  const encoder = new TextEncoder();
  const tooLarge = record => {
    const wire = JSON.stringify(record);
    const bytes = encoder.encode(wire).length + (wire.match(/e-[789](?=[,}])/g)?.length ?? 0);
    if (bytes > 4096 - 32) nearLimit.add(record);
    return bytes > 4096;
  };
  if (!tooLarge(row)) return row;
  // Round only the oversized snapshot, keeping microsecond resolution.
  for (const phase of row.phases) {
    phase.at_ms = reportMs(phase.at_ms);
    if (phase.duration_ms !== null) phase.duration_ms = reportMs(phase.duration_ms);
  }
  if (row.kind === 'send') {
    trimReportPhases(row, tooLarge, sendDetailPriority);
    if (!tooLarge(row)) return row;
    const compact = compactRequestOperations(row);
    trimReportPhases(compact, tooLarge, requestPriority);
    if (!tooLarge(compact)) return compact;
    // If the required milestones still cannot fit, retain the original links for survivors.
  }
  trimReportPhases(row, tooLarge);
  return row;
}

const openingReadLimit = 96;
const openingStarViews = new Set(['stars', 'memory_stars', 'image_stars', 'outline_star_pages']);
const openingStarQuietMs = 350;
const openingStarLimitMs = 1500;
const openingNow = () => performance.now();
const openingFrame = callback => requestAnimationFrame(callback);

function browserKind(agent) {
  if (/Firefox|FxiOS/.test(agent)) return 'firefox';
  if (/Edg|Chrome|CriOS|Chromium/.test(agent)) return 'chromium';
  if (/Safari|WebKit/.test(agent)) return 'webkit';
  return 'other';
}

function deviceKind(agent) {
  if (/iPad|Tablet/.test(agent) || /Android/.test(agent) && !/Mobile/.test(agent)) return 'tablet';
  return /Mobile|iPhone|Android/.test(agent) ? 'phone' : 'desktop';
}

function taskTime(start, end, Observer, later) {
  const supported = Observer?.supportedEntryTypes ?? [];
  const kind = supported.includes('long-animation-frame') ? 'long-animation-frame'
    : supported.includes('longtask') ? 'longtask' : null;
  const task = { source: kind, busy_ms: kind ? 0 : null, script_ms: null, layout_ms: null };
  if (!kind) return Promise.resolve(task);
  return new Promise(resolve => {
    let observer;
    const entries = [];
    try {
      observer = new Observer(list => entries.push(...list.getEntries()));
      observer.observe({ type: kind, buffered: true });
    } catch {
      observer?.disconnect();
      resolve({ ...task, source: null, busy_ms: null });
      return;
    }
    later(() => {
      entries.push(...(observer.takeRecords?.() ?? []));
      observer.disconnect();
      for (const entry of entries) {
        const overlap = Math.min(end, entry.startTime + entry.duration) - Math.max(start, entry.startTime);
        if (!(overlap > 0)) continue;
        task.busy_ms += overlap;
        if (Array.isArray(entry.scripts)) {
          task.script_ms ??= 0;
          task.layout_ms ??= 0;
          for (const script of entry.scripts) {
            const from = script.startTime;
            const elapsed = Math.min(end, from + script.duration) - Math.max(start, from);
            if (!(elapsed > 0)) continue;
            const layout = Math.min(elapsed, script.forcedStyleAndLayoutDuration || 0);
            task.script_ms += elapsed - layout;
            task.layout_ms += layout;
          }
        }
      }
      resolve(task);
    });
  });
}

class OpeningReadTransport {
  constructor(clock) {
    this.clock = clock;
    this.row = {
      tries: 0, aim_admission_ms: null, admission_samples: 0, aim_store_ms: null, store_samples: 0,
      busy: {}, busy_waits: 0, busy_wait_ms: 0, refused: 0, failed: 0,
    };
  }

  dispatch() { this.row.tries++; }

  openingCache(header) {
    if (typeof header !== 'string' || header.length > 27) return;
    const pairs = header.split(' ').map(value => value.split('/'));
    if (pairs.length > 2 || !pairs.every(pair => pair.length === 2 &&
        ['hit', 'miss', 'bypass'].includes(pair[0]) && ['hit', 'miss', 'mixed', 'bypass'].includes(pair[1]))) return;
    this.cachePasses = pairs.map(([front, exchange]) => ({ front, exchange }));
  }

  server(metric, ms) {
    const samples = metric === 'aim_admission' ? 'admission_samples' : 'store_samples';
    const duration = metric + '_ms';
    this.row[samples]++;
    this.row[duration] = reportMs(finite((this.row[duration] ?? 0) + ms));
  }

  busy(code) { this.row.busy[code] = (this.row.busy[code] ?? 0) + 1; }

  failure(kind) { this.row[kind]++; }

  wait() {
    const start = this.clock();
    this.row.busy_waits++;
    return () => {
      this.row.busy_wait_ms = reportMs(finite(this.row.busy_wait_ms + this.clock() - start));
    };
  }
}

function documentPhases(nav, elapsed) {
  const span = (start, end) => Number.isFinite(start) && Number.isFinite(end) &&
    start >= 0 && end >= start && end - start <= elapsed ? end - start : null;
  return {
    document_dns_ms: span(nav?.domainLookupStart, nav?.domainLookupEnd),
    document_connect_ms: span(nav?.connectStart, nav?.connectEnd),
    document_tls_ms: nav?.secureConnectionStart > 0 ? span(nav.secureConnectionStart, nav.connectEnd) : null,
    document_request_start_ms: span(nav?.startTime, nav?.requestStart),
    document_response_start_ms: span(nav?.startTime, nav?.responseStart),
    document_response_end_ms: span(nav?.startTime, nav?.responseEnd),
  };
}

// The first module in the document may be look.mjs. Use the exact immutable
// URLs from this navigation, never another build's hints or a later ?place run.
function startupTiming(timing, build, end) {
  if (!/^[0-9a-f]{20}$/.test(build)) return;
  let script;
  try { script = new URL(timing.scriptUrl); } catch { return; }
  const modules = startupModules(timing.head, build);
  if (!modules?.includes(script.pathname)) return;
  const bytes = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const entry = url => {
    const resource = timing.perf?.getEntriesByName?.(url, 'resource')?.[0];
    // A later fetch can reuse a missing startup URL while the report drains.
    for (const time of [resource?.startTime, resource?.responseEnd]) {
      if (Number.isFinite(time) && (time < timing.start || time > end)) return null;
    }
    return resource;
  };
  const finish = resource => {
    const time = resource?.responseEnd;
    return Number.isFinite(time) && time >= timing.start && time <= end ? time - timing.start : null;
  };
  const chunk = path => {
    const item = path && entry(script.origin + path);
    return { transfer_bytes: bytes(item?.transferSize), encoded_bytes: bytes(item?.encodedBodySize),
      response_end_ms: finish(item) };
  };
  const app = chunk(modules.app), parts = modules.parts.map(chunk);
  // A missing chunk is unknown, even when every other part hit cache.
  const total = key => parts.some(part => part[key] === null) ? null :
    bytes(parts.reduce((sum, part) => sum + part[key], 0));
  const ends = parts.map(part => part.response_end_ms);
  const startup_app = { transfer_bytes: total('transfer_bytes'), encoded_bytes: total('encoded_bytes'),
    response_end_ms: ends.includes(null) ? null : Math.max(...ends) };
  const marks = [app.response_end_ms, startup_app.response_end_ms];
  for (const url of timing.dependencies) {
    if (url.startsWith(script.origin + '/') && modules.includes(url.slice(script.origin.length))) marks.push(finish(entry(url)));
  }
  return { build, prefetch: timing.prefetch, app, startup_app,
    dependencies_end_ms: marks.includes(null) ? null : Math.max(...marks) };
}

const visibilityLimit = 64;

// The shell already hears visibility changes, including while a switch waits
// for writing to settle. No opening registers a listener or needs to outlive
// its page. If the start has fallen outside this short history, leave it unknown.
export class OpeningVisibility {
  constructor(doc, win) {
    this.doc = doc;
    this.changes = [];
    const perf = win?.performance;
    try {
      if (win?.PerformanceObserver?.supportedEntryTypes?.includes('visibility-state')) {
        for (const entry of perf.getEntriesByType('visibility-state').slice(-visibilityLimit))
          this.record(entry.startTime, entry.name);
      }
    } catch { this.changes.length = 0; }
    // A current reading cannot fill in an unobserved part of a cold load.
    const at = perf?.now?.();
    if (this.changes.length && this.changes.at(-1).state !== doc.visibilityState) this.record(at, null);
    this.record(at, doc.visibilityState);
  }

  record(at, state) {
    if (!Number.isFinite(at) || at < 0) { this.changes.length = 0; return; }
    if (at < this.changes.at(-1)?.at) this.changes.length = 0;
    if (state !== 'visible' && state !== 'hidden') state = null;
    if (state === this.changes.at(-1)?.state) return;
    this.changes.push({ at, state });
    if (this.changes.length > visibilityLimit) this.changes.shift();
  }

  visibleAt(start) {
    const state = this.changes.findLast(change => change.at <= start)?.state;
    return state == null ? null : state === 'visible';
  }

  hiddenDuring(start, end) {
    let visible = this.visibleAt(start), from = start, hidden = 0;
    if (visible == null || end < start) return null;
    for (const { at, state } of this.changes) {
      if (at <= start || at > end) continue;
      if (state == null) return null;
      if (!visible) hidden += at - from;
      visible = state === 'visible';
      from = at;
    }
    if (this.doc.visibilityState !== (visible ? 'visible' : 'hidden')) return null;
    return Math.min(end - start, hidden + (visible ? 0 : end - from));
  }
}

export class TopicOpeningTiming {
  constructor(kind, { prefetch = null, doc, visibility, clock = openingNow, started = null, paint = openingFrame, later = callback => setTimeout(callback, 0),
    perf = globalThis.performance, Observer = globalThis.PerformanceObserver, agent = globalThis.navigator?.userAgent ?? '' } = {}) {
    Object.assign(this, { kind, clock, paint, later, perf, Observer, agent, prefetch });
    const modules = 'script[type="module"][src], link[rel="modulepreload"][href]';
    this.head = doc?.head;
    this.dependencies = Array.from(doc?.head?.querySelectorAll?.(modules) ?? [], node => node.src || node.href);
    this.start = kind === 'cold' ? (perf?.getEntriesByType('navigation')[0]?.startTime ?? 0) : started ?? clock();
    this.visibility = visibility;
    this.visibleAtStart = visibility?.visibleAt(this.start) ?? null;
    this.reads = [];
    this.waits = {};
    this.pending = 0;
    this.dropped = 0;
    this.starReads = 0;
    this.busyFallbacks = 0;
    this.pendingStars = 0;
  }

  starRequest(view) {
    if (openingStarViews.has(view)) return this.beginStarWork();
  }

  trackStarWork(work) {
    const finished = this.beginStarWork();
    if (finished) void work.then(finished, finished);
  }

  beginStarWork() {
    if (this.starsDone) return;
    this.pendingStars++;
    this.starActivity?.();
    return () => {
      this.pendingStars--;
      this.starActivity?.();
    };
  }

  starAttempt(view) {
    if (!this.starsDone && openingStarViews.has(view)) this.starReads++;
  }

  settleStars(started, current) {
    return new Promise(resolve => {
      let quiet;
      const finish = count => {
        clearTimeout(limit);
        clearTimeout(quiet);
        this.starsDone = true;
        this.starActivity = null;
        resolve(count);
      };
      const limit = setTimeout(() => finish(null), openingStarLimitMs);
      started.then(active => {
        if (this.starsDone) return;
        if (!active) { finish(null); return; }
        this.starActivity = () => {
          clearTimeout(quiet);
          if (!this.pendingStars) quiet = setTimeout(
            () => finish(current() ? this.starReads : null), openingStarQuietMs);
        };
        this.starActivity();
      }, () => finish(null));
    });
  }

  read(view, trigger = 'initial', transport, started = this.clock()) {
    if (this.finished) return;
    if (this.reads.length >= openingReadLimit) { this.dropped++; return; }
    const row = { view, trigger, start_ms: started - this.start, end_ms: null,
      ...(transport && { transport }) };
    if (this.reads.at(-1)?.start_ms > row.start_ms) {
      const before = this.reads.findLastIndex(each => each.start_ms <= row.start_ms);
      this.reads.splice(before + 1, 0, row);
    } else this.reads.push(row);
    this.pending++;
    return (ended = this.clock()) => {
      row.end_ms = ended - this.start;
      if (--this.pending === 0) this.drained?.();
    };
  }

  transportRead(view, trigger, foreground, openingRetry) {
    if (this.finished) return;
    const started = this.clock();
    const transport = new OpeningReadTransport(this.clock);
    let end, ended, captured = false;
    const capture = () => {
      if (captured) return;
      captured = true;
      end = this.read(view, trigger, transport.row, started);
      if (ended !== undefined) end?.(ended);
    };
    transport.observeRetry = retry => {
      if (!retry || this.finished) return;
      const ms = retry(this);
      if (ms === undefined || transport.row.display_retry_ms !== undefined) return;
      transport.row.display_retry_ms = reportMs(finite(ms));
      capture();
    };
    transport.end = () => {
      ended = this.clock();
      if (view === 'topic_opening' && transport.cachePasses &&
          transport.row.tries === 1 && transport.row.store_samples === 1) {
        transport.row.cache_passes = transport.cachePasses;
      }
      end?.(ended);
    };
    if (foreground) capture();
    transport.observeRetry(openingRetry);
    return captured && !end ? undefined : transport;
  }

  busyFallback() { if (!this.finished) this.busyFallbacks++; }

  modulesRan(scriptUrl, at = this.clock()) {
    this.scriptTime = at;
    this.scriptUrl = scriptUrl;
  }

  cardsShown(topicId) {
    if (this.firstCard) return;
    this.cardsTime = this.clock();
    this.firstCard = new Promise(resolve => this.paint(() => this.paint(() => {
      const at = this.clock();
      this.hiddenMs = this.visibleAtStart == null ? null : this.visibility.hiddenDuring(this.start, at);
      if (topicId) globalThis[Symbol.for('theseus.dossierMilestone')]?.(topicId, 'first_card', this.start, at);
      resolve(at);
    })));
  }

  burstAnswered() { this.burstTime ??= this.clock(); }

  span(name) {
    const start = this.clock();
    let ended = false;
    return () => {
      if (ended || this.finished) return;
      ended = true;
      this.waits[name] = (this.waits[name] ?? 0) + Math.max(0, this.clock() - start);
    };
  }

  finish({ topicId, messageCount, build, serverBuild, confirmedBuild, send, actions, current,
    starsStarted, starsCurrent = current, outcome }) {
    if (this.finished) return;
    this.finished = true;
    const ready = this.clock();
    if (!outcome && topicId) globalThis[Symbol.for('theseus.dossierMilestone')]?.(topicId, 'ready', this.start, ready);
    const stars = starsStarted ? this.settleStars(starsStarted, starsCurrent) : null;
    const publish = async () => {
      if (!current()) return;
      const firstCard = !outcome && this.firstCard ? await this.firstCard : null;
      if (!current()) return;
      const end = Math.max(ready, firstCard ?? ready);
      const elapsed = time => time == null ? null : Math.max(0, Math.min(end, time) - this.start);
      const nav = this.kind === 'cold' ? this.perf?.getEntriesByType('navigation')[0] : null;
      const script = this.scriptUrl ? this.perf?.getEntriesByName(this.scriptUrl, 'resource').at(-1) : null;
      const startup = this.kind === 'cold' && build === serverBuild ? startupTiming(this, build, ready) : null;
      const drained = this.pending ? new Promise(resolve => {
        const timer = setTimeout(resolve, 1500);
        this.drained = () => { clearTimeout(timer); resolve(); };
      }) : null;
      const [tasks, starReads] = await Promise.all([taskTime(this.start, end, this.Observer, this.later), stars, drained]);
      if (!current()) return;
      const row = {
        v: 1, kind: 'topic_open', opening: this.kind, id: crypto.randomUUID(),
        ...(outcome && { outcome }), topic_id: outcome ? null : topicId,
        messages: outcome ? 0 : messageCount, build, browser: browserKind(this.agent), device: deviceKind(this.agent),
        started_ms: Math.round((this.perf?.timeOrigin ?? Date.now() - this.clock()) + this.start),
        elapsed_ms: elapsed(end), document_ms: elapsed(nav?.responseEnd),
        script_loaded_ms: script?.responseEnd >= this.start ? elapsed(script.responseEnd) : null,
        script_ran_ms: elapsed(this.scriptTime), first_card_ms: elapsed(firstCard),
        burst_ms: outcome ? null : elapsed(this.burstTime), ready_ms: outcome ? null : elapsed(ready),
        reads: copy(this.reads), dropped_reads: this.dropped, tasks, waits_ms: { ...this.waits },
        star_reads: starReads, busy_fallbacks: this.busyFallbacks,
      };
      // Renewal can report a rollback while paint, reads or stars are pending.
      // Older Core rejects the whole report if any new keys are present.
      const cacheReads = row.reads.filter(read => read.transport?.cache_passes);
      const sameBuild = build && build !== 'unversioned' &&
        build === serverBuild && build === confirmedBuild?.();
      if (this.kind === 'cold' && sameBuild) {
        Object.assign(row, documentPhases(nav, row.elapsed_ms));
        if (startup) row.startup = startup;
      }
      // Reserve space for number formatting under Core's 48 KiB limit.
      const room = sameBuild && JSON.stringify(row).length <= 47 * 1024;
      if (cacheReads.length && (outcome || !room)) {
        for (const read of cacheReads) delete read.transport.cache_passes;
      }
      if (room) {
        row.visible_at_start = this.visibleAtStart;
        row.hidden_ms = firstCard == null ? null : this.hiddenMs;
        row.cards_shown_ms = firstCard == null ? null : elapsed(this.cardsTime);
      }
      if (actions) await actions.reportOpening(row, send);
      else await send(row);
    };
    this.later(() => publish().catch(() => {}));
  }
}
