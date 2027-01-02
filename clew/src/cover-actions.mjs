// Load this with the menus. No schedule picker or action code on the startup path.
import { runServices } from '../../web/cover-actions.mjs';
import { scheduleControl } from '../../web/cover-schedule.mjs';
import { shownTime } from '../../web/times.mjs';

const hour = 3600000;
// A repaint or a trip to a different thread cannot turn Retry into a second Run.
// Keys are scoped to the authenticated API and the exact version Core will check.
const visits = new WeakMap();

function actionRow(host, action, context, services, visit) {
  const { revision, rows } = visit;
  const state = rows.get(action.id);
  // Run advances the entire cover revision. A sibling picker opened on
  // the previous version would vanish as soon as the new cover arrives.
  const blocked = () => Array.from(rows.values()).some(r => r.attempt?.busy || r.attempt?.result);
  const repaint = () => { for (const r of rows.values()) r.paint?.(); };
  const doc = host.ownerDocument;
  const row = doc.createElement('div');
  row.dataset.coverAction = action.id;
  const current = () => context.current() && row.isConnected;
  const writable = () => current() && services.canRun(context.topicId);
  const name = doc.createElement('span'), status = doc.createElement('div');
  const run = doc.createElement('button'), cancel = doc.createElement('button');
  const controls = doc.createElement('div'), warning = doc.createElement('div');
  const note = doc.createElement('div'), timing = doc.createElement('span');
  const schedule = scheduleControl(doc);
  row.className = 'cover-run';
  row.tabIndex = -1;
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', action.text);
  name.textContent = action.text;
  controls.className = 'cover-run-buttons';
  run.type = cancel.type = 'button';
  cancel.textContent = 'Cancel';
  warning.textContent = action.risky ?? '';
  warning.className = 'cover-warning';
  warning.id = 'cover-warning-' + action.id;
  status.className = 'cover-run-status';
  // Keep the two hit targets connected from pointer down to pointer up,
  // including when an activity poll moves the next scheduled run.
  const details = doc.createElement('span'), link = doc.createElement('a');
  const lead = doc.createTextNode(''), suffix = doc.createTextNode('');
  const time = doc.createElement('time');
  details.setAttribute('aria-live', 'polite');
  details.append(lead, time, suffix, link);
  status.append(details, timing);
  note.setAttribute('role', 'status');
  controls.append(run, cancel);
  row.append(name, controls, status, warning, note);
  host.append(row);

  const latest = () => (action.runs ?? []).filter(r => r.run_message_id &&
    (r.outcome === 'no_result' || r.reply_message_id && ['done', 'failed'].includes(r.outcome)))
    .sort((a, b) => b.at_ms - a.at_ms)[0];
  let last = latest(), confirming = false, timer;
  function active() {
    return state.attempt?.result ?? action.open ?? (last?.outcome === 'no_result'
      ? { ...last, at_ms: last.started_ms ?? last.at_ms - hour } : null);
  }
  const running = () => active() && Date.now() - active().at_ms < hour;

  function paint() {
    if (!current()) return;
    const attempt = state.attempt;
    const busy = attempt?.busy;
    const open = active();
    const owner = context.nameOf(action.owner);
    const working = running();
    const waiting = blocked();
    clearTimeout(timer);
    if (working) timer = setTimeout(paint, Math.max(0, open.at_ms + hour - Date.now()));
    if (working || waiting || !writable()) confirming = false;
    run.textContent = confirming ? 'Run now' : busy ? 'Starting…' : 'Run';
    run.setAttribute('aria-label', run.textContent + ' · ' + action.text);
    if ((waiting || working) && controls.contains(doc.activeElement)) row.focus({ preventScroll: true });
    run.disabled = Boolean(waiting || working);
    controls.hidden = !writable() || working;
    cancel.hidden = warning.hidden = !confirming;
    if (confirming) run.setAttribute('aria-describedby', warning.id);
    else run.removeAttribute('aria-describedby');
    note.textContent = attempt?.notice ?? '';
    const entry = open ?? last;
    const summary = (working ? 'Running · ' + owner : owner) +
      (open && !working ? ' · No result yet' : '') + (entry ? ' · ' : '');
    if (lead.data !== summary) lead.data = summary;
    time.hidden = !entry;
    if (entry) {
      const stamp = new Date(entry.at_ms).toISOString();
      if (time.dateTime !== stamp) time.dateTime = stamp;
      const label = shownTime(entry.at_ms);
      if (time.textContent !== label) time.textContent = label;
    }
    const result = !open && last;
    const failed = result && result.outcome === 'failed';
    const separator = result ? (failed ? ' · Failed · ' : ' · ') : '';
    if (suffix.data !== separator) suffix.data = separator;
    link.hidden = !result;
    if (result) {
      const url = '/clew/?' + new URLSearchParams({ topic: context.topicId, message: result.reply_message_id });
      if (link.getAttribute('href') !== url) link.href = url;
      const label = failed ? 'Show why' : 'Result';
      if (link.textContent !== label) link.textContent = label;
    }
    // Let the shared picker own confirmation defaults, time zones and retries.
    schedule(action, context, services, revision, writable, timing, null, waiting && writable());
    const icon = timing.querySelector('svg');
    if (icon) icon.replaceWith('Schedule');
    timing.hidden = confirming || Boolean(busy) || !timing.childElementCount;
  }

  function cancelRun() {
    confirming = false;
    paint();
    run.focus({ preventScroll: true });
  }
  cancel.onclick = cancelRun;
  controls.onkeydown = event => {
    if (event.key === 'Escape' && confirming) {
      event.preventDefault();
      event.stopPropagation();
      cancelRun();
    }
    if (event.repeat && ['Enter', ' '].includes(event.key)) event.preventDefault();
  };
  run.onclick = async event => {
    if (!writable() || running() || event.detail > 1 || blocked()) return;
    if (action.risky && !confirming) {
      confirming = true;
      paint();
      run.focus({ preventScroll: true });
      return;
    }
    const request = state.attempt?.request ?? services.request(context.rootId, action.id, revision);
    const attempt = { request, busy: true };
    state.attempt = attempt;
    repaint();
    try {
      await services.send(request, receipt => {
        if (state.attempt?.request !== request) return;
        state.attempt = receipt.status === 'committed' ? { result: receipt.result } :
          { notice: receipt.error?.message ?? 'Couldn’t start this run.' };
        repaint();
      });
    } catch {
      if (state.attempt !== attempt) return;
      attempt.busy = false;
      attempt.notice = 'Run unconfirmed. Press Run to retry the same request.';
      repaint();
      context.refresh();
    }
  };
  // A late receipt should update the row currently on screen, even after a redraw.
  state.paint = paint;
  context.signal.addEventListener('abort', () => {
    clearTimeout(timer);
    if (state.paint === paint) delete state.paint;
  }, { once: true });
  paint();
  return next => {
    action = next;
    last = latest();
    paint();
  };
}

export function drawRuns(host, cover, context) {
  const { api, bootstrap, topic, privateRoot, rootId } = context;
  const services = runServices({
    api, binding: () => bootstrap, changed: context.refresh,
    canRun: () => !api.peopleChecking && !api.signedOut && topic.reader_may_say === true &&
      !topic.archived && !topic.replaced_by && Number.isSafeInteger(cover.revision),
    canSchedule: () => !privateRoot && bootstrap.actor_kind === 'human',
  });
  if (!visits.has(api)) visits.set(api, new Map());
  const pending = visits.get(api);
  let visit = pending.get(rootId);
  if (visit?.revision !== cover.revision) {
    visit = { revision: cover.revision, rows: new Map() };
    pending.set(rootId, visit);
  }
  const update = cover.actions.map(action => {
    if (!visit.rows.has(action.id)) visit.rows.set(action.id, {});
    return actionRow(host, action, context, services, visit);
  });
  return actions => update.forEach((render, index) => render(actions[index]));
}
