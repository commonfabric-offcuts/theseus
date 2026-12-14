const statusStyles = new Map([
  ['shortlisted', 'shortlisted'],
  ['quote requested', 'quote-requested'],
  ['over budget', 'over-budget'],
]);
export { createControls } from './wiki-table-controls.mjs';
const styled = new WeakSet();

function loadStyle(doc) {
  if (styled.has(doc)) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./wiki-table-view.css', import.meta.url).href;
  link.onerror = () => { link.remove(); styled.delete(doc); };
  doc.head.append(link);
  styled.add(doc);
}

function node(doc, tag, text = '', className = '') {
  const element = doc.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

export function createTable(doc, label, columns) {
  loadStyle(doc);
  const scroller = node(doc, 'div', '', 'wiki-table-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', label);
  const table = node(doc, 'table');
  const head = node(doc, 'thead'), headings = node(doc, 'tr');
  for (const label of columns) {
    const heading = node(doc, 'th', label);
    heading.scope = 'col';
    headings.append(heading);
  }
  head.append(headings);
  const body = node(doc, 'tbody');
  table.append(head, body);
  scroller.append(table);
  return { scroller, body };
}

function renderCell(doc, column, cell, openFact) {
  const td = node(doc, 'td');
  if (!cell?.values.length) {
    td.textContent = '—';
    return td;
  }
  const values = node(doc, 'div', '', 'wiki-table-values');
  for (const { fact_id, value } of cell.values) {
    const style = column.toLowerCase() === 'status' && statusStyles.get(value.trim().toLowerCase());
    const button = node(doc, 'button', value, style ? 'wiki-table-status' : 'wiki-table-fact');
    button.type = 'button';
    button.dataset.factId = fact_id;
    if (style) button.dataset.status = style;
    button.onclick = () => openFact(fact_id, button);
    values.append(button);
  }
  if (cell.more) values.append(node(doc, 'span', 'More values', 'wiki-table-more-values'));
  td.append(values);
  return td;
}

export function renderView({ host, view, items, hasMore, openFact, openPage }) {
  const doc = host.ownerDocument;
  const records = view.rows === 'records';
  const section = node(doc, 'div', '', 'wiki-table-view');
  const noun = records ? 'record' : 'option';
  const count = items.length.toLocaleString() + ' ' + noun + (items.length === 1 ? '' : 's') + (hasMore ? ' shown' : '');
  section.append(node(doc, 'p', count, 'wiki-table-count'));
  const { scroller, body } = createTable(doc, 'Wiki table',
    [records ? 'Record' : view.filter?.page_kind || 'Page', ...view.columns]);
  for (const item of items) {
    const row = node(doc, 'tr');
    const name = node(doc, 'th', '', 'wiki-table-page');
    name.scope = 'row';
    if (records) name.textContent = item.name;
    else {
      const link = node(doc, 'button', item.name, 'wiki-table-link');
      link.type = 'button';
      link.dataset.pageId = item.page_id;
      link.onclick = () => openPage(item.page_id);
      name.append(link);
    }
    row.append(name);
    const cells = new Map(item.cells.map(cell => [cell.column, cell]));
    for (const column of view.columns) row.append(renderCell(doc, column, cells.get(column), openFact));
    body.append(row);
  }
  if (!items.length) {
    const empty = node(doc, 'td', records ? 'No records match this view.' : 'No pages match this view.');
    empty.colSpan = view.columns.length + 1;
    const row = node(doc, 'tr');
    row.append(empty);
    body.append(row);
  }
  section.append(scroller);
  host.querySelector(':scope > .wiki-table-view')?.remove();
  host.append(section);
  return section;
}
