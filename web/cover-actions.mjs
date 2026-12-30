// Core projects at most four actions and ten completions per action. Only
// the result we're actually showing needs its reply, by exact source ID.
import { linkNode } from './links.mjs';
import { inlineNodes, inlineWords, markSourceDecoration } from './message-format.mjs';
import { replyWords } from './reply-basis.mjs';
import { runHistory } from './cover-history.mjs';
import { scheduleControl } from './cover-schedule.mjs';
import { clock } from './times.mjs';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const sections = new WeakMap();
const displayedReplies = new WeakMap();

// A pinned cover can show a reply that has no card in the loaded feed.
// Only mounted result spans need to hear about edits. With a gap in the
// changes cursor, recheck all of them.
export function refreshRunReplies(root, changes = null) {
  const edited = new Set(), removed = new Set();
  for (const { resource_kind, resource_id } of changes ?? []) {
    if (resource_kind === 'edit') edited.add(resource_id);
    if (resource_kind === 'removal' || resource_kind === 'withdrawal') removed.add(resource_id);
  }
  if (changes && !edited.size && !removed.size) return;
  for (const host of root.querySelectorAll('.cover-action-reply')) {
    const entry = displayedReplies.get(host);
    if (!entry) continue;
    if (removed.has(entry.id)) entry.reload(true);
    else if (!changes || edited.has(entry.id)) entry.reload();
  }
}

function age(ms) {
  if (ms < minute) return 'just now';
  if (ms < hour) return Math.floor(ms / minute) + ' min ago';
  if (ms < day) return Math.floor(ms / hour) + ' h ago';
  return Math.floor(ms / day) + ' d ago';
}

// Older covers arrive in completion order. Newer ones start with the latest
// entry and can include skipped slots and timeouts without a reply.
function runStatus(action) {
  const history = action.runs.slice().sort((a, b) => b.at_ms - a.at_ms).slice(0, 10);
  const results = history.filter(run => run.run_message_id && (run.outcome === 'no_result' ||
    ((run.outcome === 'done' || run.outcome === 'failed') && run.reply_message_id && run.reply_source)));
  // On older servers a timed-out run remained open. Keep its own notice
  // link until a newer result or active run takes its place.
  const last = results[0];
  const open = action.open ?? (last?.outcome === 'no_result'
    ? { ...last, at_ms: last.started_ms ?? last.at_ms - hour } : null);
  return { ...action, open, history, runs: results.filter(run => run.outcome !== 'no_result') };
}

function runPhase(action, now) {
  if (action.open) return now - action.open.at_ms < hour ? 'running' : 'silent';
  const last = action.runs[0];
  if (last?.outcome === 'failed') return 'failed';
  return last && now - last.at_ms < hour ? 'done' : 'ready';
}

export function runReplyKey(action, services) {
  const { open, runs } = runStatus(action);
  const last = !open && runs[0];
  if (!last) return null;
  const reply = services?.knownReply?.(last.reply_message_id);
  return reply && [reply.revision, reply.current_revision, reply.preview, !!reply.withheld, !!reply.removal, !!reply.withdrawal];
}

// Only the local writing check can delay an otherwise eligible action. Use
// its real controls for layout, including wrapping and the clock suffix.
export function runServices({ api, binding, changed, canRun, writingReady = () => true,
  canSchedule = () => true, knownReply, readReply }) {
  return {
    canRun: topicId => writingReady() && canRun(topicId),
    preparingRun: topicId => !writingReady() && canRun(topicId),
    canSchedule, knownReply, readReply,
    request(root, id, revision) {
      const { instance_id, authority: { authority_id, authority_epoch } } = binding();
      return { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'action.run',
        target: { message_id: root }, args: { action_id: id },
        expected: { cover_revision: revision, authority: { authority_id, authority_epoch } } };
    },
    schedule(root, id, revision, schedule) {
      return { ...this.request(root, id, revision), kind: 'action.schedule', args: { action_id: id, schedule } };
    },
    async send(request, accept) {
      const checked = receipt => {
        const code = receipt?.error?.code;
        const rejected = receipt?.status === 'rejected' && receipt.recorded === false &&
          receipt.error?.retryable === false && code && code !== 'REQUEST_UNCONFIRMED';
        // A different instance can only report a mismatch. Never adopt its
        // result or change the captured binding of an uncertain operation.
        const mismatch = rejected && code === 'INSTANCE_MISMATCH';
        if (receipt?.operation_id !== request.operation_id || receipt.kind !== request.kind ||
            (receipt.instance_id !== request.instance_id && !mismatch) ||
            (receipt.recorded !== true && !rejected)) throw Error('Unconfirmed run');
        accept(receipt);
        changed();
      };
      checked(await api.command(structuredClone(request), { describe: () => request.kind === 'action.schedule'
        ? 'changing a cover schedule' : 'running a cover action', onChecked: checked }));
    },
  };
}

// A quiet feed may never repaint after the journal opens. Recheck only
// mounted rows waiting on it, without reading history or changing focus.
export function finishCoverRecovery(root) {
  for (const host of root.querySelectorAll('.cover-actions')) {
    for (const item of sections.get(host)?.values() ?? []) item.writingReady();
  }
}

function createRow(doc) {
  const make = (tag, name, text) => {
    const node = doc.createElement(tag);
    node.className = name;
    if (text !== undefined) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  };
  const row = make('div', 'cover-action');
  const schedule = scheduleControl(doc);
  const words = make('div', 'cover-action-words'), label = make('strong', 'cover-action-label');
  const status = make('div', 'cover-action-status'), controls = make('div', 'cover-action-controls');
  const run = make('button', 'cover-action-run', 'Run'), cancel = make('button', 'cover-action-cancel', 'Cancel');
  const prompt = make('strong', 'cover-action-prompt', 'Run now?');
  const why = make('button', 'cover-action-why'), detail = make('div', 'cover-action-detail');
  const error = make('div', 'cover-action-error');
  status.setAttribute('aria-live', 'polite');
  error.setAttribute('role', 'status');
  words.append(label, status);
  row.append(words, controls);
  let action, ctx, services, revision, timer, request, confirmed;
  let busy = false, confirming = false, expanded = false, notice = '', painted;
  const eligible = () => ctx.viewer && !ctx.readOnly && ctx.rootId && Number.isSafeInteger(revision);
  const permitted = () => !!(eligible() && services?.canRun(ctx.topicId));
  const writable = () => permitted() && ctx.current?.() !== false;
  const current = () => confirmed ? { ...action, open: confirmed } : action;
  const openRun = (result, text = 'Open the run ›') => linkNode(doc, text, {
    route: { kind: 'topic', id: ctx.topicId, message: result.run_message_id }, written: true,
  });

  function showReply(host, last, credit = null) {
    const id = last.reply_message_id;
    const fill = reply => {
      const body = reply && (reply.source_ref?.id ?? reply.id) === id && reply.topic_id === ctx.topicId &&
        !reply.withheld && !reply.removal && !reply.withdrawal && replyWords(reply.body ?? '', reply.reply_basis, true).trim();
      if (!body) {
        if (credit) credit.textContent = '';
        host.replaceChildren('Reply unavailable');
        return;
      }
      // A retained action ID can change owners after this reply.
      if (credit) credit.textContent = ctx.nameOf(reply.author_id ?? reply.author ?? action.owner) + ': ';
      const words = credit ? body : body.split(/\r?\n/, 1)[0];
      // The whole history excerpt links to its reply. Never nest another link.
      if (host.tagName === 'A') host.replaceChildren(inlineWords(words));
      else host.replaceChildren(...inlineNodes(words, { doc }));
    };
    const known = services?.knownReply?.(id);
    if (!services?.readReply) return fill(known);
    let generation = 0;
    const reload = (removed = false) => {
      const read = ++generation;
      const current = () => read === generation && row.contains(host);
      if (removed) fill(null);
      const finish = reply => { if (current()) fill(reply); };
      services.readReply(last.reply_source, current).then(finish, () => finish(null));
    };
    displayedReplies.set(host, { id, reload });
    if (known && !known.preview) fill(known);
    else {
      host.append('Loading reply…');
      reload();
    }
  }

  const history = runHistory(doc, row, make, showReply, openRun);

  function paintStatus(phase, last, owner, when, showControls) {
    status.replaceChildren();
    detail.remove();
    const time = make('time', 'cover-action-time', when);
    if (last) time.dateTime = new Date(last.at_ms).toISOString();
    if (phase === 'confirm') status.append(action.risky);
    else if (phase === 'sending') status.append('Starting…');
    else if (phase === 'running') status.append((showControls ? '' : 'Running… · ') + owner + ' is on it · started ', time);
    else if (phase === 'silent') status.append("No result yet · " + owner + " didn't reply within an hour · ", openRun(last));
    else if (phase === 'done') {
      const first = make('span', 'cover-action-reply');
      status.append('✓ Done ', time, ' · ', first, ' · ', openRun(last));
      showReply(first, last);
    } else if (phase === 'failed') {
      const failed = make('span', 'cover-action-failed', '✗ Failed ');
      failed.append(time);
      why.textContent = expanded ? 'Hide why' : 'Show why';
      why.setAttribute('aria-expanded', String(expanded));
      status.append(failed, ' · ', why);
      if (expanded) {
        const reply = make('span', 'cover-action-reply'), credit = make('strong', '');
        detail.replaceChildren(credit, reply, openRun(last));
        row.append(detail);
        showReply(reply, last, credit);
      }
    } else {
      status.append(owner);
    }
    history.update(action, ctx, status, phase === 'ready' && last, time);
  }

  function paint() {
    clock.clearTimeout(timer);
    const now = clock.now(), value = current(), last = value.open ?? value.runs[0];
    const state = runPhase(value, now), running = state === 'running';
    const live = ctx.current?.() !== false, ready = permitted(), write = live && ready;
    // A stale source can keep its mounted controls inert until refreshed.
    // Revocation still removes them, even if the journal has just opened.
    const showControls = (live || controls.contains(run)) &&
      (ready || !!(eligible() && services?.preparingRun?.(ctx.topicId)));
    if (!write || running) confirming = false;
    const phase = busy ? 'sending' : confirming ? 'confirm' : state;
    const owner = ctx.nameOf(action.owner);
    const active = doc.activeElement;
    const showingReply = phase === 'done' || (phase === 'failed' && expanded);
    const key = JSON.stringify([phase, action, showControls, owner, expanded, showingReply && runReplyKey(value, services)]);
    row.dataset.phase = phase;
    if (key !== painted) {
      painted = key;
      paintStatus(phase, last, owner, last && age(now - last.at_ms), showControls);
      if (active === why && row.contains(why)) why.focus({ preventScroll: true });
    }
    run.disabled = showControls && !write;
    if (showControls) {
      if (!controls.contains(run)) controls.append(run);
      if (confirming) {
        if (!controls.contains(cancel)) { controls.insertBefore(prompt, run); controls.append(cancel); }
      } else { prompt.remove(); cancel.remove(); }
      run.textContent = busy ? 'Starting…' : running ? 'Running…' : 'Run';
      run.setAttribute('aria-label', (confirming ? 'Run now' : run.textContent) + ' · ' + action.text);
      if (run.disabled && !busy && !running) run.removeAttribute('aria-disabled');
      else run.setAttribute('aria-disabled', String(busy || running));
    } else controls.replaceChildren();
    schedule(action, ctx, services, revision, writable, controls, run, run.disabled);
    if (notice) { error.textContent = notice; if (!row.contains(error)) row.append(error); }
    else error.remove();
    if (active === cancel && !confirming && write) run.focus({ preventScroll: true });
    const time = status.querySelector('time');
    if (!time) return;
    // Tick relative words in place. Only a phase boundary replaces the line.
    time.textContent = age(now - last.at_ms);
    const unit = now - last.at_ms < hour ? minute : now - last.at_ms < day ? hour : day;
    const ref = new WeakRef(update);
    timer = clock.setTimeout(() => ref.deref()?.tick(), unit - Math.max(0, now - last.at_ms) % unit);
    timer?.unref?.();
  }

  function cancelRun() {
    confirming = false;
    paint();
    run.focus({ preventScroll: true });
  }
  cancel.onclick = event => { event.stopPropagation(); cancelRun(); };
  controls.onkeydown = event => {
    if (event.key === 'Escape' && confirming) { event.stopPropagation(); event.preventDefault(); cancelRun(); }
    if (['Enter', ' '].includes(event.key)) {
      event.stopPropagation();
      if (event.repeat) event.preventDefault();
    }
  };
  why.onclick = event => { event.stopPropagation(); expanded = !expanded; paint(); };
  run.onclick = async event => {
    event.stopPropagation();
    if (!run.isConnected || run.disabled || busy || !writable() ||
        runPhase(current(), clock.now()) === 'running' || event.detail > 1) return;
    notice = '';
    if (action.risky && !confirming) { confirming = true; paint(); run.focus({ preventScroll: true }); return; }
    confirming = false;
    busy = true;
    paint();
    const sent = request ??= services.request(ctx.rootId, action.id, revision);
    try {
      await services.send(sent, receipt => {
        if (request !== sent) return; // Core's newer cover already arrived.
        request = null;
        busy = false;
        if (receipt.status === 'committed') { confirmed = receipt.result; notice = ''; }
        else if (receipt.error?.code === 'AUTHORITY_CHANGED') notice = 'The session changed. Check the latest run before trying again.';
        else if (receipt.error?.code === 'INSTANCE_MISMATCH') notice = 'The instance changed. Reload this page to check the latest run.';
        else if (receipt.error?.code === 'ACTION_RUNNING') notice = 'This action is already running.';
        else if (receipt.error?.code === 'REVISION_CONFLICT') notice = 'The cover changed. Check the latest run.';
        else notice = receipt.error?.message ?? 'Couldn’t start this run.';
        paint();
      });
    } catch {
      if (request !== sent) return;
      busy = false;
      notice = 'Run unconfirmed. Press Run to retry the same request.';
      paint();
    }
  };

  const update = {
    row,
    tick() { if (row.isConnected) paint(); },
    writingReady() { if (run.disabled && row.isConnected) paint(); },
    focus(root, { act, choice }) {
      if (ctx.rootId !== root || !row.isConnected || !row.getClientRects().length) return false;
      let anchor = row;
      if (act === 'cover-failure') {
        anchor = history.showFailure(choice);
        if (!anchor) return false;
      } else {
        if (action.id !== choice) return false;
        if (act === 'schedule') {
          anchor = [...row.querySelectorAll('[data-schedule-action]')].find(chip =>
            chip.dataset.scheduleAction === choice && !chip.disabled && chip.getClientRects().length) ?? row;
        }
        if (act === 'cover-confirm' && action.risky && writable() && !busy &&
            runPhase(current(), clock.now()) !== 'running') {
          confirming = true;
          paint();
          anchor = run;
        }
      }
      if (anchor === row) anchor.tabIndex = -1;
      if (act === 'schedule') {
        anchor.focus({ preventScroll: true });
        anchor.scrollIntoView({ block: 'center', behavior: 'instant' });
      } else {
        anchor.scrollIntoView({ block: 'nearest' });
        anchor.focus({ preventScroll: true });
      }
      return true;
    },
    show(next, context, runtime, version) {
      next = runStatus(next);
      if (revision !== version) {
        request = confirmed = null;
        busy = false;
        notice = '';
      }
      if (action?.text !== next.text || action?.owner !== next.owner || action?.risky !== next.risky ||
          action?.open?.run_message_id !== next.open?.run_message_id ||
          action?.runs[0]?.run_message_id !== next.runs[0]?.run_message_id) {
        confirming = expanded = false;
      }
      action = next; ctx = context; services = runtime; revision = version;
      label.textContent = action.text;
      paint();
    },
  };
  return update;
}

export function drawCoverActions(doc, host, cover, context, services) {
  let rows = sections.get(host);
  if (!rows) {
    markSourceDecoration(host);
    host.append(doc.createElement('strong'));
    host.children[0].className = 'cover-actions-heading';
    sections.set(host, rows = new Map());
  }
  host.children[0].textContent = '↻ ACTIONS · ' + cover.actions.length;
  const focused = doc.activeElement;
  for (const [id, item] of rows) {
    if (!cover.actions.some(a => a.id === id)) { item.row.remove(); rows.delete(id); }
  }
  cover.actions.forEach((action, index) => {
    const item = rows.get(action.id) ?? createRow(doc);
    rows.set(action.id, item);
    const next = host.children[index + 1];
    if (next !== item.row) host.insertBefore(item.row, next ?? null);
    item.show(action, context, services, cover.revision);
  });
  if (focused && host.contains(focused) && doc.activeElement !== focused) focused.focus({ preventScroll: true });
}

// Navigation can show the warning or the selected reply. It never runs a command.
export function focusCoverAction(section, root, route) {
  for (const host of section?.querySelectorAll('.cover-actions') ?? []) {
    for (const entry of sections.get(host)?.values() ?? []) {
      if (entry.focus(root, route)) return true;
    }
  }
  return false;
}
