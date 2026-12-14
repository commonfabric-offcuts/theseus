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
  if (owner) metadata.append(make(doc, 'span', 'wiki-task-owner', owner));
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
  const retry = button(doc, 'wiki-control', 'Retry task change', () => save(controls.pendingDone(task.fact_id)));
  retry.hidden = controls.pendingDone?.(task.fact_id) === undefined;
  const save = async checked => {
    if (!controls.setDone || checked === undefined) return;
    const focused = doc.activeElement === checkbox;
    const before = row.getAttribute('data-done') !== null;
    checkbox.disabled = retry.disabled = true;
    checkbox.checked = before;
    status.textContent = 'Saving…';
    try {
      const result = await controls.setDone(task, checked);
      if (!row.isConnected) return;
      checkbox.checked = result.done_ms != null;
      row.toggleAttribute('data-done', checkbox.checked);
      const label = dateLabel(doc, { ...task, done_ms: result.done_ms }, Date.now());
      if (date && label) date.replaceWith(label);
      else if (date) date.remove();
      else if (label) metadata.append(label);
      date = label;
      status.textContent = '';
    } catch (error) {
      if (row.isConnected) status.textContent = error.message || 'Couldn’t update the task.';
    } finally {
      if (row.isConnected) {
        retry.disabled = false;
        retry.hidden = controls.pendingDone?.(task.fact_id) === undefined;
        checkbox.disabled = !retry.hidden;
        if (focused && doc.activeElement === doc.body) (retry.hidden ? checkbox : retry).focus({ preventScroll: true });
      }
    }
  };
  checkbox.onchange = () => save(checkbox.checked);
  if (!retry.hidden) checkbox.disabled = true;
  content.append(open, metadata, status, retry);
  row.append(checkbox, content);
  return row;
}

function taskEntry(doc, addTask, initialWords = '') {
  const form = make(doc, 'form', 'wiki-task-entry');
  const input = make(doc, 'input', 'wiki-task-input');
  input.type = 'text';
  input.required = true;
  input.setAttribute('aria-label', 'New task');
  const add = button(doc, 'wiki-control', '＋ Add task', () => {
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
    if (event.key !== 'Escape' || input.disabled) return;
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
    input.disabled = true;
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
        input.disabled = false;
        if (doc.activeElement === doc.body || doc.activeElement === input) input.focus();
      }
    }
  };
  form.append(add, input, status);
  return form;
}

function heading(items, hasMore) {
  const count = items.filter(item => item.done_ms == null).length;
  return 'Tasks · ' + count.toLocaleString() + ' open' + (hasMore ? ' shown' : '');
}

export function renderView({ host, items, hasMore, openFact, openSource, actorName = () => '',
  setDone, addTask, pendingDone, showHeading = true, now = Date.now() }) {
  const doc = host.ownerDocument;
  stylesheet(doc);
  const list = make(doc, 'ul', 'wiki-checklist');
  for (const item of items) list.append(taskRow(doc, item, { openFact, openSource, actorName, setDone, pendingDone, now }));
  const title = showHeading ? [make(doc, 'h4', 'knowledge-small-caps wiki-checklist-count', heading(items, hasMore))] : [];
  host.replaceChildren(...title, list);
  if (addTask) host.append(taskEntry(doc, addTask));
}

export function createControls({ host, page, section, writing, envelope, send, pendingActions, current, refresh, actorName }) {
  const renderProps = { actorName, showHeading: false };
  let hold = false;
  if (!writing || !envelope || !pendingActions) return { heading, holding: () => hold, renderProps };
  const doc = host.ownerDocument;
  const scope = envelope({ expected: {} });
  const keyOf = name => JSON.stringify(['wiki-task', scope.instance_id, scope.expected.authority, page.id, section, name]);

  async function write(key, kind, target, args, expected = {}) {
    const pending = pendingActions.get(key);
    const same = pending && JSON.stringify(pending.command.args) === JSON.stringify(args);
    if (pending && (!same || pending.sending)) {
      throw Error('Retry the previous task change first.');
    }
    const attempt = pending ?? { command: envelope({
      operation_id: doc.defaultView.crypto.randomUUID(), kind, target, args, expected,
    }) };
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
    if (hold || !current()) throw Error('The task list is updating. Try again.');
    hold = true;
    try {
      const result = await write(keyOf(task.fact_id), 'knowledge.task_done_set', { fact_id: task.fact_id },
        { done }, { fact_revision: task.fact_revision });
      doc.defaultView.setTimeout(() => {
        hold = false;
        if (current()) void refresh();
      }, 250);
      return result;
    } catch (error) {
      hold = false;
      if ((error.code ?? error.details?.error?.code) === 'REVISION_CONFLICT' && current()) void refresh();
      throw error;
    }
  };
  renderProps.pendingDone = id => pendingActions.get(keyOf(id))?.command.args.done;
  const addKey = keyOf('add');
  const pending = pendingActions.get(addKey);
  const add = taskEntry(doc, async words => {
    const result = await write(addKey, 'knowledge.task_add', { page_id: page.id },
      { section, subject: words, words, sources: [] });
    if (current()) void refresh();
    return result;
  }, pending?.command.args.words);
  host.append(add);
  return { heading, holding: () => hold, renderProps };
}
