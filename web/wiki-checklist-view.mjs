const dates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const day = 86_400_000;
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
  date.dateTime = new Date(ms).toISOString().slice(0, 10);
  const today = Math.floor(ms / day) === Math.floor(now / day);
  date.textContent = done && today ? 'done today' : (done ? 'done ' : 'due ') + dates.format(ms);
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
  row.toggleAttribute('data-done', checkbox.checked);
  const metadata = make(doc, 'div', 'wiki-task-metadata');
  const owner = task.owner_id && controls.actorName(task.owner_id);
  if (owner) metadata.append(make(doc, 'span', 'wiki-task-owner', owner));
  const date = dateLabel(doc, task, controls.now);
  if (date) metadata.append(date);
  for (const source of task.sources ?? []) {
    if (source.kind !== 'message') continue;
    const sourceButton = button(doc, 'wiki-task-source', 'from this message ↗',
      () => controls.openSource(source, sourceButton));
    metadata.append(sourceButton);
  }
  const status = make(doc, 'p', 'knowledge-status wiki-task-status');
  status.setAttribute('role', 'status');
  checkbox.onchange = async () => {
    const checked = checkbox.checked;
    checkbox.disabled = true;
    checkbox.checked = !checked;
    status.textContent = 'Saving…';
    try {
      await controls.setDone(task, checked);
      if (!row.isConnected) return;
      checkbox.checked = checked;
      row.toggleAttribute('data-done', checked);
      status.textContent = '';
    } catch (error) {
      if (row.isConnected) status.textContent = error.message || 'Couldn’t update the task.';
    } finally {
      if (row.isConnected) checkbox.disabled = false;
    }
  };
  content.append(open, metadata, status);
  row.append(checkbox, content);
  return row;
}

function taskEntry(doc, addTask) {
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
  input.hidden = true;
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
        input.focus();
      }
    }
  };
  form.append(add, input, status);
  return form;
}

export function renderView({ host, items, hasMore, openFact, openSource, actorName = () => '', setDone, addTask, now = Date.now() }) {
  const doc = host.ownerDocument;
  stylesheet(doc);
  const openCount = items.filter(item => item.done_ms == null).length;
  const heading = make(doc, 'h4', 'knowledge-small-caps wiki-checklist-count',
    'Tasks · ' + openCount.toLocaleString() + ' open' + (hasMore ? ' shown' : ''));
  const list = make(doc, 'ul', 'wiki-checklist');
  for (const item of items) list.append(taskRow(doc, item, { openFact, openSource, actorName, setDone, now }));
  host.replaceChildren(heading, list);
  if (addTask) host.append(taskEntry(doc, addTask));
}
