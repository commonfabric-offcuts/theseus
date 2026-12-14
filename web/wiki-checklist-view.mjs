import { wikiReceipt } from './wiki-new-page.mjs';

const dates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const localDates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const styled = new WeakSet();

function stylesheet(doc) {
  if (styled.has(doc)) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./wiki-checklist-view.css', import.meta.url).href;
  link.onerror = () => { link.remove(); styled.delete(doc); };
  doc.head.append(link);
  styled.add(doc);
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
  retry.hidden = !controls.pendingTick?.(task.fact_id);
  // Keep a held row in place, and let readers change their mind before Core replies.
  const saving = make(doc, 'span', 'wiki-task-saving');
  saving.setAttribute('role', 'status');
  let busy = false;
  let requested;
  const show = checked => {
    checkbox.checked = checked;
    row.toggleAttribute('data-done', checked);
  };
  const save = async (checked, retrying = false) => {
    if (!controls.setDone || checked === undefined) return;
    const pending = controls.pendingTick?.(task.fact_id);
    // The receipt can be lost after Core commits. A refresh may then rebuild the row
    // before Retry, so keep any reversal with the operation whose receipt is still due.
    if (retrying) requested = pending?.desiredDone ?? checked;
    else {
      requested = checked;
      if (pending) pending.desiredDone = checked;
    }
    show(requested);
    if (busy) return;
    const focused = doc.activeElement === checkbox;
    busy = retry.disabled = true;
    status.textContent = '';
    const slow = setTimeout(() => {
      saving.textContent = 'Saving…';
      metadata.append(saving);
    }, 800);
    try {
      let next = checked;
      while (true) {
        const result = await controls.setDone(task, next);
        task = { ...task, done_ms: result.done_ms, fact_revision: result.fact_revision };
        if (!row.isConnected) return;
        if (requested === (task.done_ms != null)) break;
        next = requested;
      }
      requested = undefined;
      show(task.done_ms != null);
      const label = dateLabel(doc, task, Date.now());
      if (date && label) date.replaceWith(label);
      else if (date) date.remove();
      else if (label) metadata.append(label);
      date = label;
    } catch (error) {
      if (row.isConnected) {
        show(task.done_ms != null);
        status.textContent = error.message || 'Couldn’t update the task.';
      }
    } finally {
      clearTimeout(slow);
      saving.remove();
      busy = retry.disabled = false;
      if (row.isConnected) {
        retry.hidden = !controls.pendingTick?.(task.fact_id);
        checkbox.disabled = !retry.hidden;
        if (retry.hidden) requested = undefined;
        if (focused && doc.activeElement === doc.body) (retry.hidden ? checkbox : retry).focus({ preventScroll: true });
      }
    }
  };
  checkbox.onchange = () => save(checkbox.checked);
  if (!retry.hidden) checkbox.disabled = true;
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
  setDone, addTask, pendingTick, showHeading = true, now = Date.now() }) {
  const doc = host.ownerDocument;
  stylesheet(doc);
  const list = make(doc, 'ul', 'wiki-checklist');
  for (const item of items) list.append(taskRow(doc, item, { openFact, openSource, actorName, setDone, pendingTick, now }));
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
  const keyOf = name => JSON.stringify(['wiki-task', scope.instance_id, scope.expected.authority, page.id, section, name]);

  async function write(key, kind, target, args, expected = {}) {
    const pending = pendingActions.get(key);
    const same = pending && JSON.stringify(pending.command.args) === JSON.stringify(args);
    if (pending && (!same || pending.sending)) {
      throw Error('Retry the previous task change first.');
    }
    const attempt = pending ?? {
      command: envelope({ operation_id: doc.defaultView.crypto.randomUUID(), kind, target, args, expected }),
      desiredDone: args.done,
    };
    pendingActions.set(key, attempt);
    attempt.sending = true;
    try {
      const result = await wikiReceipt(send, attempt.command);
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
    saves += 1;
    const settle = () => {
      saves -= 1;
      if (!saves && current()) void refresh();
    };
    try {
      const result = await write(keyOf(task.fact_id), 'knowledge.task_done_set', { fact_id: task.fact_id },
        { done }, { fact_revision: task.fact_revision });
      // Done rows drop to the bottom. Wait for a pause, or the next tick lands on the row that moved up.
      doc.defaultView.setTimeout(settle, 2000);
      return result;
    } catch (error) {
      settle();
      throw error;
    }
  };
  renderProps.pendingTick = id => pendingActions.get(keyOf(id));
  const addKey = keyOf('add');
  const add = taskEntry(doc, async words => {
    const result = await write(addKey, 'knowledge.task_add', { page_id: page.id },
      { section, subject: words, words, sources: [] });
    if (current()) void refresh();
    return result;
  }, () => pendingActions.get(addKey)?.command.args.words);
  host.append(add);
  return { heading, holding, renderProps };
}
