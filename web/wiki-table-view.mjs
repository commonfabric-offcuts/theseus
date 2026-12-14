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

function renderCell(doc, column, cell, openFact) {
  const td = node(doc, 'td');
  td.setAttribute('role', 'cell');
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
  loadStyle(doc);
  const records = view.rows === 'records';
  const section = node(doc, 'div', '', records ? 'wiki-table-view wiki-records-table' : 'wiki-table-view');
  const noun = records ? 'record' : 'option';
  const count = items.length.toLocaleString() + ' ' + noun + (items.length === 1 ? '' : 's') + (hasMore ? ' shown' : '');
  section.append(node(doc, 'p', count, 'wiki-table-count'));
  const scroller = node(doc, 'div', '', 'wiki-table-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', 'Wiki table');
  const table = node(doc, 'table');
  const head = node(doc, 'thead'), headings = node(doc, 'tr');
  table.setAttribute('role', 'table');
  head.setAttribute('role', 'rowgroup');
  headings.setAttribute('role', 'row');
  for (const label of [records ? 'Record' : view.filter?.page_kind || 'Page', ...view.columns]) {
    const heading = node(doc, 'th', label);
    heading.scope = 'col';
    heading.setAttribute('role', 'columnheader');
    headings.append(heading);
  }
  head.append(headings);

  const body = node(doc, 'tbody');
  body.setAttribute('role', 'rowgroup');
  for (const item of items) {
    const row = node(doc, 'tr');
    row.setAttribute('role', 'row');
    const name = node(doc, 'th', '', 'wiki-table-page');
    name.scope = 'row';
    name.setAttribute('role', 'rowheader');
    const link = node(doc, 'button', item.name, 'wiki-table-link');
    link.type = 'button';
    if (records) {
      link.dataset.recordSubject = item.subject_key;
      link.onclick = () => openFact(item.fact_id, link);
    } else {
      link.dataset.pageId = item.page_id;
      link.onclick = () => openPage(item.page_id);
    }
    name.append(link);
    row.append(name);
    const cells = new Map(item.cells.map(cell => [cell.column, cell]));
    for (const column of view.columns) row.append(renderCell(doc, column, cells.get(column), openFact));
    body.append(row);
  }
  if (!items.length) {
    const empty = node(doc, 'td', records ? 'No records match this view.' : 'No pages match this view.', 'wiki-table-empty');
    empty.colSpan = view.columns.length + 1;
    empty.setAttribute('role', 'cell');
    const row = node(doc, 'tr');
    row.setAttribute('role', 'row');
    row.append(empty);
    body.append(row);
  }
  table.append(head, body);
  scroller.append(table);
  section.append(scroller);
  host.querySelector(':scope > .wiki-table-view')?.remove();
  host.append(section);
  return section;
}

export function createSentences({ host, page, section, wiki, pressHold, factButton, readPage }) {
  const doc = host.ownerDocument;
  const prose = node(doc, 'p', '', 'wiki-table-sentences');
  const more = node(doc, 'button', 'More sentences', 'wiki-control');
  const status = node(doc, 'p', '', 'knowledge-status');
  status.setAttribute('role', 'status');
  more.type = 'button';
  host.hidden = true;
  host.append(prose, status, more);
  let request, cursor, signature;
  let facts = [];
  let pages = 0;
  let active = false;
  const scope = { wiki_id: wiki.id, page_id: page.id, section, page_subject: true };

  async function load(append) {
    const ticket = request = {};
    const allowed = () => active && host.isConnected && request === ticket;
    if (!allowed()) return;
    more.disabled = true;
    try {
      const items = append ? [...facts] : [];
      const wanted = append ? 1 : Math.max(pages, 1);
      let next = append ? cursor : null;
      let loaded = 0;
      do {
        const answer = await readPage({ ...scope, ...(next && { cursor: next }) }, allowed);
        if (!allowed()) return;
        if (answer.page.id !== page.id) throw Error('The sentences belong to a different page.');
        items.push(...answer.items);
        next = answer.next_cursor;
        loaded += 1;
      } while (next && loaded < wanted);
      while (pressHold?.within(host)) {
        await pressHold.over();
        if (!allowed()) return;
      }
      const nextSignature = JSON.stringify(items.map(({ fact_id, fact_revision }) => [fact_id, fact_revision]));
      if (signature !== nextSignature) {
        const focus = prose.contains(doc.activeElement) ? doc.activeElement.dataset.factId : null;
        const buttons = items.map(factButton);
        prose.replaceChildren(...buttons.flatMap(button => [button, ' ']));
        prose.hidden = !items.length;
        buttons.find(button => button.dataset.factId === focus)?.focus({ preventScroll: true });
        signature = nextSignature;
      }
      cursor = next;
      facts = items;
      pages = append ? pages + loaded : loaded;
      status.textContent = '';
      more.textContent = 'More sentences';
      more.hidden = !cursor;
      more.onclick = () => load(true);
    } catch (error) {
      if (!allowed()) return;
      status.textContent = 'Couldn’t load the page sentences.';
      more.textContent = 'Retry';
      more.hidden = false;
      more.onclick = () => load(append);
    } finally {
      if (allowed()) more.disabled = false;
    }
  }

  return {
    update(answer, append) {
      active = answer.view.rows === 'records';
      host.hidden = !active;
      if (!active) {
        request = cursor = signature = null;
        facts = [];
        pages = 0;
        prose.replaceChildren();
        status.textContent = '';
        more.hidden = true;
      } else if (!append) {
        more.hidden = !cursor;
        void load(false);
      }
    },
    dispose() { active = false; },
  };
}
