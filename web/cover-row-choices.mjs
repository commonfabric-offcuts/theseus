import { inheritSourceSpan, markSourceDecoration } from './message-format.mjs';

const tables = new WeakMap();

export const coverRowChoiceCount = node => tables.get(node)?.rows.length ?? 0;

const element = (doc, tag, className) => {
  const node = doc.createElement(tag);
  node.className = className;
  return node;
};

function rowOptions(cell) {
  const labels = cell?.text.trim().split(/\s+\/\s+/) ?? [];
  return labels.length >= 2 && labels.every(Boolean) && new Set(labels).size === labels.length ? labels : null;
}

export function coverRowChoiceText(picks) {
  const groups = new Map();
  for (const [row, label] of [...picks].sort(([a], [b]) => a - b)) {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(String(row));
  }
  const list = new Intl.ListFormat('en', { type: 'conjunction' });
  return [...groups].map(([label, rows]) => {
    // A label starting with @ is a choice, not the composer's address line.
    const action = label.startsWith('@') ? `“${label}”` : label;
    return `${action} ${rows.length === 1 ? 'row' : 'rows'} ${list.format(rows)}`;
  }).join(', ') + '.';
}

// Keep the authored words in each cell. The generated controls come and go
// independently as the active Ask changes or someone makes a selection.
export function prepareCoverRowChoices(doc, wrapper, block) {
  const column = block?.kind === 'table' ? block.head.cells.findIndex(cell => cell.text.trim() === 'Do') : -1;
  if (column < 0 || !wrapper.classList.contains('md-table-wrap')) return;
  const rendered = wrapper.querySelector('tbody').children;
  const rows = [];
  for (const [index, parsed] of block.rows.entries()) {
    const labels = rowOptions(parsed.cells[column]);
    if (!labels) continue;
    const cell = rendered[index]?.children[column]?.querySelector('.md-cell');
    if (!cell) continue;
    const words = inheritSourceSpan(element(doc, 'span', 'cover-row-choice-words'), cell);
    words.append(...cell.childNodes);
    const group = markSourceDecoration(element(doc, 'span', 'cover-row-choice-group'));
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Row ${index + 1}`);
    group.hidden = true;
    const buttons = labels.map(label => {
      const button = element(doc, 'button', 'cover-row-choice');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-pressed', 'false');
      button.toggleAttribute('data-destructive', label.toLowerCase() === 'delete');
      group.append(button);
      return { button, label };
    });
    cell.append(words, group);
    rows.push({ number: index + 1, words, group, buttons });
  }
  if (!rows.length) return;
  const actions = markSourceDecoration(element(doc, 'span', 'cover-row-choice-actions'));
  const send = element(doc, 'button', 'cover-answer cover-row-choice-send');
  send.type = 'button';
  send.textContent = 'Send choices';
  const preview = element(doc, 'span', 'cover-row-choice-preview');
  const status = element(doc, 'span', 'cover-row-choice-status');
  status.setAttribute('role', 'status');
  actions.hidden = true;
  actions.append(send, preview, status);
  wrapper.classList.add('cover-row-choice-table');
  wrapper.append(actions);
  tables.set(wrapper, { rows, actions, send, preview, status, picks: new Map(), ask: null, busy: false });
}

export function refreshCoverRowChoices(sheet, scope, sendReply) {
  const key = scope ? JSON.stringify([scope.wait.ask_id, scope.wait.revision, scope.topicId]) : null;
  for (const node of sheet.querySelectorAll('.cover-row-choice-table')) {
    const table = tables.get(node);
    if (!table) continue;
    const { rows, actions, send, preview, status, picks } = table;
    if (table.ask !== key) { table.ask = key; picks.clear(); status.textContent = ''; }
    const enabled = Boolean(key && sendReply);
    const paint = () => {
      const active = enabled && table.ask === key;
      actions.hidden = !active;
      send.disabled = !active || table.busy || !picks.size;
      preview.textContent = active && picks.size ? `Posts “${coverRowChoiceText(picks)}” as your reply.` : '';
      for (const { number, words, group, buttons } of rows) {
        words.hidden = active;
        group.hidden = !active;
        for (const { button, label } of buttons) {
          button.disabled = table.busy;
          button.setAttribute('aria-pressed', String(picks.get(number) === label));
        }
      }
    };
    table.paint = paint;
    for (const { number, buttons } of rows) {
      for (const { button, label } of buttons) {
        button.onclick = event => {
          event.stopPropagation();
          if (!enabled || table.ask !== key || table.busy) return;
          if (picks.get(number) === label) picks.delete(number); else picks.set(number, label);
          paint();
        };
        button.onkeydown = event => event.stopPropagation();
      }
    }
    send.onclick = async event => {
      event.stopPropagation();
      if (send.disabled || table.ask !== key) return;
      table.busy = true;
      status.textContent = '';
      paint();
      try {
        await sendReply(scope, coverRowChoiceText(picks), send, () => node.isConnected && table.ask === key);
      } catch (error) {
        if (table.ask === key) status.textContent = error.message;
      } finally {
        table.busy = false;
        table.paint();
      }
    };
    send.onkeydown = event => event.stopPropagation();
    paint();
  }
}
