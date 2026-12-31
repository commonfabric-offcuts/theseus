import { styleUrl } from './page-modules.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

const dates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const localDates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const styled = new WeakMap();

export function preparePreview(doc) {
  if (styled.has(doc)) return styled.get(doc);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = styleUrl(doc, './wiki-checklist-view.css', import.meta.url);
  const ready = new Promise(resolve => {
    link.onload = resolve;
    link.onerror = () => { link.remove(); styled.delete(doc); resolve(); };
  });
  styled.set(doc, ready);
  doc.head.append(link);
  return ready;
}

function make(doc, tag, className = '', words = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = words;
  return node;
}

function button(doc, className, words, action) {
  const node = make(doc, 'button', className, words);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function dateLabel(doc, task, now) {
  const done = task.done_ms != null;
  const ms = done ? task.done_ms : task.date_ms;
  if (ms == null || !Number.isFinite(new Date(ms).getTime())) return null;
  const date = make(doc, 'time', 'wiki-task-date');
  const timestamp = new Date(ms).toISOString();
  date.dateTime = done ? timestamp : timestamp.slice(0, 10);
  const today = new Date(ms).toDateString() === new Date(now).toDateString();
  date.textContent = done && today ? 'done today' : (done ? 'done ' + localDates.format(ms) : 'due ' + dates.format(ms));
  return date;
}

function taskRow(doc, task, controls) {
  const row = make(doc, 'li', 'wiki-task-row');
  const checkbox = make(doc, 'input', 'wiki-task-checkbox');
  checkbox.type = 'checkbox';
  checkbox.checked = task.done_ms != null;
  checkbox.dataset.factId = task.fact_id;
  const words = task.value ?? task.words;
  checkbox.setAttribute('aria-label', words);
  checkbox.disabled = !controls.setDone;
  const content = make(doc, 'div', 'wiki-task-content');
  const open = button(doc, 'wiki-task-words', words, () => controls.openFact(task.fact_id, open));
  open.dataset.factId = task.fact_id;
  row.toggleAttribute('data-done', checkbox.checked);
  const metadata = make(doc, 'div', 'wiki-task-metadata');
  const owner = task.owner_id && controls.actorName(task.owner_id);
  metadata.append(owner ? make(doc, 'span', 'wiki-task-owner', owner) : make(doc, 'span', 'wiki-task-unowned', 'no owner'));
  let date = dateLabel(doc, task, controls.now);
  if (date) metadata.append(date);
  for (const source of task.sources ?? []) {
    const label = source.kind === 'message' ? 'from this message ↗' : source.kind === 'page' ? 'from Notes ↗' : '';
    if (!label) continue;
    const sourceButton = button(doc, 'wiki-task-source', label,
      () => controls.openSource(source, sourceButton));
    metadata.append(sourceButton);
  }
  const status = make(doc, 'p', 'knowledge-status wiki-task-status');
  status.setAttribute('role', 'status');
  const retry = button(doc, 'wiki-control', 'Retry task change',
    () => save(controls.pendingTick?.(task.fact_id)?.command.args.done, true));
  // Keep a held row in place, and let readers change their mind before Core replies.
  const saving = make(doc, 'span', 'wiki-task-saving');
  saving.setAttribute('role', 'status');
  const show = checked => {
    checkbox.checked = checked;
    row.toggleAttribute('data-done', checked);
  };
  const showReceipt = receipt => {
    if (receipt.fact_revision >= task.fact_revision) {
      task = { ...task, done_ms: receipt.done_ms, fact_revision: receipt.fact_revision };
    }
    show(task.done_ms != null);
    const label = dateLabel(doc, task, Date.now());
    if (date && label) date.replaceWith(label);
    else if (date) date.remove();
    else if (label) metadata.append(label);
    date = label;
  };
  const updatePending = () => {
    const pending = controls.pendingTick?.(task.fact_id);
    retry.hidden = !pending || pending.sending;
    checkbox.disabled = !controls.setDone || !retry.hidden;
    if (pending?.sending) show(pending.desiredDone);
  };
  const save = async (checked, retrying = false) => {
    if (!controls.setDone || checked === undefined) return;
    const pending = controls.pendingTick?.(task.fact_id);
    if (pending?.sending) {
      if (!retrying) {
        pending.desiredDone = checked;
        show(checked);
      }
      return;
    }
    show(retrying ? pending.desiredDone : checked);
    const focused = doc.activeElement === checkbox;
    retry.disabled = true;
    status.textContent = '';
    const slow = setTimeout(() => {
      saving.textContent = 'Saving…';
      metadata.append(saving);
    }, 800);
    try {
      const result = await controls.setDone(task, checked);
      if (row.isConnected) showReceipt(result);
    } catch (error) {
      if (row.isConnected) {
        show(task.done_ms != null);
        status.textContent = error.message || 'Couldn’t update the task.';
      }
    } finally {
      clearTimeout(slow);
      saving.remove();
      retry.disabled = false;
      if (row.isConnected) {
        updatePending();
        if (focused && doc.activeElement === doc.body) (retry.hidden ? checkbox : retry).focus({ preventScroll: true });
      }
    }
  };
  checkbox.onchange = () => save(checkbox.checked);
  const inFlight = controls.pendingTick?.(task.fact_id);
  if (inFlight?.sending) {
    void inFlight.flight.then(
      receipt => {
        if (!row.isConnected) return;
        showReceipt(receipt);
        updatePending();
      },
      error => {
        if (!row.isConnected) return;
        showReceipt(inFlight.task);
        status.textContent = error.message || 'Couldn’t update the task.';
        updatePending();
      },
    );
  }
  updatePending();
  const hit = make(doc, 'label', 'wiki-task-hit');
  hit.append(checkbox);
  content.append(open, metadata, status, retry);
  row.append(hit, content);
  return row;
}

function taskEntry(doc, addTask, unconfirmed = () => undefined) {
  const initialWords = unconfirmed() ?? '';
  const form = make(doc, 'form', 'wiki-task-entry');
  const input = make(doc, 'input', 'wiki-task-input');
  input.type = 'text';
  input.required = true;
  input.setAttribute('aria-label', 'New task');
  input.placeholder = 'What needs doing?';
  const add = button(doc, 'wiki-task-add', '＋ Add task', () => {
    input.hidden = false;
    add.hidden = true;
    input.focus();
  });
  input.value = initialWords;
  input.hidden = !initialWords;
  add.hidden = Boolean(initialWords);
  const status = make(doc, 'p', 'knowledge-status wiki-task-status');
  status.setAttribute('role', 'status');
  input.onkeydown = event => {
    if (event.key !== 'Escape' || input.disabled || input.readOnly) return;
    event.preventDefault();
    event.stopPropagation();
    input.hidden = true;
    add.hidden = false;
    add.focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const words = input.value.trim();
    if (!words || input.disabled) return;
    input.disabled = retry.disabled = true;
    status.textContent = 'Adding task…';
    try {
      await addTask(words);
      if (!form.isConnected) return;
      input.value = '';
      status.textContent = '';
    } catch (error) {
      if (form.isConnected) status.textContent = error.message || 'Couldn’t add the task.';
    } finally {
      if (form.isConnected) {
        input.disabled = retry.disabled = false;
        settle();
        if (doc.activeElement === doc.body || doc.activeElement === input || doc.activeElement === retry) {
          (retry.hidden ? input : retry).focus();
        }
      }
    }
  };
  // An unconfirmed task may already be saved, so its words stay as sent until a retry settles it.
  const retry = button(doc, 'wiki-control', 'Retry adding', () => form.requestSubmit());
  const settle = () => {
    input.readOnly = unconfirmed() !== undefined;
    retry.hidden = !input.readOnly;
  };
  settle();
  form.append(add, input, status, retry);
  return form;
}

function heading(items, hasMore) {
  const count = items.filter(item => item.done_ms == null).length;
  return 'Tasks · ' + count.toLocaleString() + ' open' + (hasMore ? ' shown' : '');
}

export function renderView({ host, items, hasMore, openFact, openSource, actorName = () => '',
  setDone, addTask, pendingTick, pendingRows, showHeading = true, now = Date.now() }) {
  const doc = host.ownerDocument;
  void preparePreview(doc);
  const list = make(doc, 'ul', 'wiki-checklist');
  const visible = new Set(items.map(task => task.fact_id));
  const waiting = (pendingRows?.() ?? []).filter(task => !visible.has(task.fact_id));
  for (const task of [...items, ...waiting]) {
    list.append(taskRow(doc, task, { openFact, openSource, actorName, setDone, pendingTick, now }));
  }
  const title = showHeading ? [make(doc, 'h4', 'knowledge-small-caps wiki-checklist-count', heading(items, hasMore))] : [];
  host.replaceChildren(...title, list);
  if (addTask) host.append(taskEntry(doc, addTask));
}

export function createControls({ host, page, section, writing, envelope, send, pendingActions, current, refresh, actorName }) {
  const renderProps = { actorName, showHeading: false };
  // Ticks can come quickly. The list is drawn again once the last one has settled.
  let saves = 0;
  const holding = () => saves > 0;
  if (!writing || !envelope || !pendingActions) return { heading, holding, renderProps };
  const doc = host.ownerDocument;
  const scope = envelope({ expected: {} });
  const scopeParts = ['wiki-task', scope.instance_id, writing.bootstrap.actor, scope.expected.authority, page.id, section];
  const scopeKey = JSON.stringify(scopeParts);
  const keyOf = name => JSON.stringify([...scopeParts, name]);
  const makeCommand = (kind, target, args, expected = {}) => ({
    ...scope, operation_id: doc.defaultView.crypto.randomUUID(), kind, target, args,
    expected: { ...scope.expected, ...expected },
  });
  const tickCommand = (task, done) => makeCommand('knowledge.task_done_set', { fact_id: task.fact_id },
    { done }, { fact_revision: task.fact_revision });
  const pendingTicks = () => [...pendingActions.values()].filter(attempt => attempt.taskScope === scopeKey);
  const snapshot = () => pendingTicks().map(attempt => [attempt.command.operation_id, attempt.sending]);
  const observed = new WeakSet();

  async function write(key, attempt, sendOperation) {
    pendingActions.set(key, attempt);
    attempt.sending = true;
    try {
      const result = await sendOperation();
      pendingActions.delete(key);
      return result;
    } catch (error) {
      if (error.recorded || error.details?.recorded) pendingActions.delete(key);
      throw error;
    } finally {
      attempt.sending = false;
    }
  }

  renderProps.setDone = async (task, done) => {
    if (!current()) throw Error('This list has closed. Open it again to change a task.');
    const key = keyOf(task.fact_id);
    const attempt = pendingActions.get(key) ?? {
      command: tickCommand(task, done), task, taskScope: scopeKey, desiredDone: done,
    };
    if (attempt.sending) throw Error('The task change is still saving.');
    saves += 1;
    let settled;
    attempt.settled = new Promise(resolve => { settled = resolve; });
    const settle = () => {
      saves -= 1;
      settled();
      if (!saves && current()) void refresh();
    };
    try {
      attempt.flight = write(key, attempt, async () => {
        // The reader may already be on another tab when a receipt comes back.
        // Use that receipt's revision for the queued press against the same authority.
        for (;;) {
          const receipt = await wikiReceipt(command => writing.api.command(command), attempt.command);
          attempt.task = { ...attempt.task, done_ms: receipt.done_ms, fact_revision: receipt.fact_revision };
          if (attempt.desiredDone === (receipt.done_ms != null)) return receipt;
          attempt.command = tickCommand(attempt.task, attempt.desiredDone);
        }
      });
      const result = await attempt.flight;
      // Done rows drop to the bottom. Wait for a pause, or the next tick lands on the row that moved up.
      doc.defaultView.setTimeout(settle, 2000);
      return result;
    } catch (error) {
      settle();
      throw error;
    }
  };
  renderProps.pendingTick = id => pendingActions.get(keyOf(id));
  renderProps.pendingRows = () => pendingTicks().map(attempt => {
    if (attempt.sending && !observed.has(attempt.settled)) {
      observed.add(attempt.settled);
      void attempt.settled.then(() => { if (current()) void refresh(); });
    }
    return attempt.task;
  });
  const addKey = keyOf('add');
  const add = taskEntry(doc, async words => {
    const attempt = pendingActions.get(addKey) ?? {
      command: makeCommand('knowledge.task_add', { page_id: page.id }, { section, subject: words, words, sources: [] }),
    };
    if (attempt.sending || attempt.command.args.words !== words) throw Error('Retry the previous task change first.');
    const result = await write(addKey, attempt, () => wikiReceipt(send, attempt.command));
    if (current()) void refresh();
    return result;
  }, () => pendingActions.get(addKey)?.command.args.words);
  host.append(add);
  return { heading, holding, renderProps, snapshot };
}
