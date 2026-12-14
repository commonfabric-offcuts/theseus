const statusStyles = new Map([
  ['shortlisted', 'shortlisted'],
  ['quote requested', 'quote-requested'],
  ['over budget', 'over-budget'],
]);
export { createControls } from './wiki-table-controls.mjs';
const styled = new WeakSet();
const recordTables = new WeakMap();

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

function renderCell(doc, column, cell, openFact, records) {
  const statusColumn = column.toLowerCase() === 'status';
  const td = node(doc, 'td');
  td.setAttribute('role', 'cell');
  if (records && statusColumn) td.classList.add('wiki-record-status-column');
  if (!cell?.values.length) {
    td.classList.add('wiki-table-missing');
    td.textContent = '—';
    return td;
  }
  const values = node(doc, 'div', '', 'wiki-table-values');
  for (const { fact_id, value } of cell.values) {
    const key = value.trim().toLowerCase();
    let style = statusColumn && statusStyles.get(key);
    if (records && statusColumn && !style) {
      style = /^(awaiting|asked|needs|not here)( |$)/.test(key) ? 'quote-requested' : 'record-status';
    }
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

function renderRow(doc, columns, item, records, openFact, openPage) {
  const row = node(doc, 'tr');
  row.setAttribute('role', 'row');
  const name = node(doc, 'th', '', 'wiki-table-page');
  name.scope = 'row';
  name.setAttribute('role', 'rowheader');
  const link = node(doc, 'button', records ? '' : item.name, 'wiki-table-link');
  link.type = 'button';
  const cells = new Map(item.cells.map(cell => [cell.column, cell]));
  if (records) {
    link.append(node(doc, 'span', item.name, 'wiki-record-name'));
    const detailColumn = columns.find(column => column.toLowerCase() !== 'status');
    const detail = cells.get(detailColumn)?.values.map(({ value }) => value).join(' · ');
    if (detail) {
      const words = detailColumn.toLowerCase() === 'from' ? 'From ' + detail : detail;
      link.append(node(doc, 'span', words, 'wiki-record-mobile-detail'));
    }
    link.dataset.recordSubject = item.subject_key;
    const first = item.cells.find(cell => cell.values.length)?.values[0];
    link.onclick = () => openFact(first?.fact_id ?? item.fact_id, link, item.cells);
  } else {
    link.dataset.pageId = item.page_id;
    link.onclick = () => openPage(item.page_id);
  }
  name.append(link);
  row.append(name);
  for (const column of columns) row.append(renderCell(doc, column, cells.get(column), openFact, records));
  return row;
}

export function createTable(doc, label, labels) {
  loadStyle(doc);
  const scroller = node(doc, 'div', '', 'wiki-table-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', label);
  const table = node(doc, 'table');
  const head = node(doc, 'thead'), headings = node(doc, 'tr');
  table.setAttribute('role', 'table');
  head.setAttribute('role', 'rowgroup');
  headings.setAttribute('role', 'row');
  for (const column of labels) {
    const heading = node(doc, 'th', column);
    heading.scope = 'col';
    heading.setAttribute('role', 'columnheader');
    headings.append(heading);
  }
  head.append(headings);
  const body = node(doc, 'tbody');
  body.setAttribute('role', 'rowgroup');
  table.append(head, body);
  scroller.append(table);
  return { scroller, headings, body };
}

function createView(doc, labels, records) {
  const section = node(doc, 'div', '', records ? 'wiki-table-view wiki-records-table' : 'wiki-table-view');
  const count = node(doc, 'p', '', 'wiki-table-count');
  const { scroller, headings, body } = createTable(doc, 'Wiki table', labels);
  if (records) {
    for (const [index, label] of labels.entries()) {
      if (index === 0 || label.toLowerCase() !== 'status') continue;
      headings.children[index].classList.add('wiki-record-status-column');
      section.classList.add('wiki-records-with-status');
    }
  }
  const empty = node(doc, 'td', records ? 'No records match this view.' : 'No pages match this view.', 'wiki-table-empty');
  empty.colSpan = labels.length;
  empty.setAttribute('role', 'cell');
  const emptyRow = node(doc, 'tr');
  emptyRow.setAttribute('role', 'row');
  emptyRow.append(empty);
  section.append(count, scroller);
  return { section, count, body, emptyRow, rows: new Map() };
}

export function renderView({ host, view, items, hasMore, openFact, openPage }) {
  const doc = host.ownerDocument;
  loadStyle(doc);
  const records = view.rows === 'records';
  const labels = [records ? 'Record' : view.filter?.page_kind || 'Page', ...view.columns];
  const shape = JSON.stringify(labels);
  const prior = records && recordTables.get(host);
  const reuse = prior?.shape === shape && prior.section.isConnected;
  const table = reuse ? prior : createView(doc, labels, records);
  const { section, count, body, emptyRow, rows } = table;
  const noun = records ? 'record' : 'option';
  count.textContent = items.length.toLocaleString() + ' ' + noun + (items.length === 1 ? '' : 's') + (hasMore ? ' shown' : '');
  const next = new Map();
  const newRows = items.map(item => {
    if (!records) return renderRow(doc, view.columns, item, records, openFact, openPage);
    const signature = JSON.stringify([item.name, item.fact_id, item.cells]);
    const previous = rows.get(item.subject_key);
    const row = previous?.signature === signature ? previous : {
      signature, element: renderRow(doc, view.columns, item, records, openFact, openPage),
    };
    next.set(item.subject_key, row);
    return row.element;
  });
  if (!newRows.length) newRows.push(emptyRow);
  const retained = new Set(newRows);
  for (const row of [...body.children]) if (!retained.has(row)) row.remove();
  newRows.forEach((row, index) => {
    if (body.children[index] !== row) body.insertBefore(row, body.children[index] ?? null);
  });
  table.rows = next;
  table.shape = shape;
  if (records) recordTables.set(host, table);
  else recordTables.delete(host);
  if (!reuse) {
    host.querySelector(':scope > .wiki-table-view')?.remove();
    host.append(section);
  }
  return section;
}

export function createSentences({ host, page, section, wiki, pressHold, renderSentences, readPage, unavailable }) {
  const doc = host.ownerDocument;
  const prose = node(doc, 'div', '', 'wiki-section-prose wiki-table-sentences');
  const more = node(doc, 'button', 'More sentences', 'wiki-control');
  const status = node(doc, 'p', '', 'knowledge-status');
  status.setAttribute('role', 'status');
  more.type = 'button';
  host.hidden = true;
  host.append(prose, status, more);
  let request, cursor, signature;
  let facts = [];
  let pages = 0, wanted = 1;
  let active = false;
  const scope = { wiki_id: wiki.id, page_id: page.id, section, page_subject: true };

  async function load(append, read = readPage) {
    const ticket = request = {};
    const allowed = () => active && host.isConnected && request === ticket;
    if (!allowed()) return;
    if (append) {
      wanted = pages + 1;
      more.disabled = true;
    }
    try {
      const items = append ? [...facts] : [];
      const limit = append ? 1 : wanted;
      let next = append ? cursor : null;
      let loaded = 0;
      do {
        const answer = await read({ ...scope, ...(next && { cursor: next }) }, allowed);
        if (!allowed()) return;
        if (answer.page.id !== page.id) throw Error('The sentences belong to a different page.');
        items.push(...answer.items);
        next = answer.next_cursor;
        loaded += 1;
      } while (next && loaded < limit);
      while (pressHold?.within(host)) {
        await pressHold.over();
        if (!allowed()) return;
      }
      const nextSignature = JSON.stringify(items.map(({ fact_id, fact_revision }) => [fact_id, fact_revision]));
      if (signature !== nextSignature) {
        const focus = prose.contains(doc.activeElement) ? doc.activeElement.dataset.factId : null;
        prose.replaceChildren();
        renderSentences(prose, items);
        prose.hidden = !items.length;
        if (focus) [...prose.querySelectorAll('[data-fact-id]')].find(button => button.dataset.factId === focus)
          ?.focus({ preventScroll: true });
        signature = nextSignature;
      }
      cursor = next;
      facts = items;
      pages = append ? pages + loaded : loaded;
      wanted = pages;
      status.textContent = '';
      more.textContent = 'More sentences';
      more.hidden = !cursor;
      more.onclick = () => load(true);
    } catch (error) {
      if (!allowed()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        unavailable();
        return;
      }
      status.textContent = 'Couldn’t load the page sentences.';
      more.textContent = 'Retry';
      more.hidden = false;
      more.onclick = () => load(append);
    } finally {
      if (allowed()) more.disabled = false;
    }
  }

  return {
    update(answer, append, backgroundRead) {
      active = answer.view.rows === 'records';
      host.hidden = !active;
      if (!active) {
        request = cursor = signature = null;
        facts = [];
        pages = 0;
        wanted = 1;
        prose.replaceChildren();
        status.textContent = '';
        more.hidden = true;
      } else if (!append) {
        more.hidden = !cursor;
        const read = backgroundRead && (args => backgroundRead('knowledge_page', args));
        return load(false, read ?? readPage);
      }
    },
    dispose() { active = false; },
  };
}
