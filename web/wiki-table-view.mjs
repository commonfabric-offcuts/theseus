import { factGroup, wikiFactControl, wikiFactParts } from './wiki-fact-words.mjs';

const statusStyles = new Map([
  ['shortlisted', 'shortlisted'],
  ['quote requested', 'quote-requested'],
  ['over budget', 'over-budget'],
]);
const listStatusStyles = new Map([
  ['open', 'open'], ['being built', 'building'], ['proposed', 'proposed'], ['closed', 'closed'],
]);
export { createControls } from './wiki-table-controls.mjs';
const styled = new WeakMap();
const recordTables = new WeakMap();
const recordLists = new WeakMap();

export function preparePreview(doc) {
  if (styled.has(doc)) return styled.get(doc);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./wiki-table-view.css', import.meta.url).href;
  const ready = new Promise(resolve => {
    link.onload = resolve;
    link.onerror = () => { link.remove(); styled.delete(doc); resolve(); };
  });
  styled.set(doc, ready);
  doc.head.append(link);
  return ready;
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
    values.append(wikiFactControl(doc, button, wikiFactParts(doc, value), 'wiki-table-value'));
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
    row.dataset.wikiPictureRow = item.name;
    link.append(node(doc, 'span', item.name, 'wiki-record-name'));
    const detailColumn = columns.find(column => column.toLowerCase() !== 'status');
    const detail = cells.get(detailColumn)?.values.map(({ value }) => value).join(' · ');
    if (detail) {
      const words = detailColumn.toLowerCase() === 'from' ? 'From ' + detail : detail;
      const summary = node(doc, 'span', '', 'wiki-record-mobile-detail');
      summary.append(...wikiFactParts(doc, words));
      if (summary.querySelector('a')) name.append(factGroup(doc, summary, link));
      else link.append(summary);
    }
    link.dataset.recordSubject = item.subject_key;
    const first = item.cells.find(cell => cell.values.length)?.values[0];
    link.onclick = () => openFact(first?.fact_id ?? item.fact_id, link, item.cells);
  } else {
    link.dataset.pageId = item.page_id;
    link.onclick = () => openPage(item.page_id);
  }
  name.prepend(link);
  row.append(name);
  for (const column of columns) row.append(renderCell(doc, column, cells.get(column), openFact, records));
  return row;
}

export function createTable(doc, label, labels) {
  void preparePreview(doc);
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

function drawRows(body, rows) {
  const retained = new Set(rows);
  for (const row of [...body.children]) if (!retained.has(row)) row.remove();
  rows.forEach((row, index) => {
    if (body.children[index] !== row) body.insertBefore(row, body.children[index] ?? null);
  });
}

function createList(doc, records) {
  const section = node(doc, 'div', '', 'wiki-table-view wiki-record-list');
  const body = node(doc, 'ul', '', 'wiki-record-list-rows');
  const emptyRow = node(doc, 'li', records ? 'No records match this view.' : 'No pages match this view.', 'wiki-table-empty');
  section.append(body);
  return { section, body, emptyRow, rows: new Map() };
}

function listRow(doc, item, openFact, openPage) {
  const row = node(doc, 'li');
  const button = node(doc, 'button', '', 'wiki-record-list-row');
  button.type = 'button';
  const title = node(doc, 'span', '', 'wiki-record-list-title');
  if (Number.isSafeInteger(item.pin_number) && item.pin_number > 0) {
    const pin = node(doc, 'span', String(item.pin_number), 'wiki-record-list-pin');
    pin.setAttribute('aria-label', `Pin ${item.pin_number}`);
    title.append(pin);
  }
  title.append(node(doc, 'span', item.name));
  button.append(title);
  const fields = [];
  const statusCell = item.cells.find(cell => cell.column.trim().toLowerCase() === 'status');
  const status = statusCell?.values.find(({ value }) => value.trim());
  if (status) {
    const chip = node(doc, 'span', '', 'wiki-record-list-chip');
    chip.append(...wikiFactParts(doc, status.value));
    chip.dataset.status = listStatusStyles.get(status.value.trim().toLowerCase()) ?? 'other';
    fields.push(chip);
  }
  const details = item.cells.filter(cell => cell !== statusCell)
    .flatMap(cell => cell.values.map(({ value }) => value.trim()).filter(Boolean));
  if (details.length) {
    const detail = node(doc, 'span', '', 'wiki-record-list-detail');
    details.forEach((text, i) => {
      if (i) detail.append(' · ');
      detail.append(...wikiFactParts(doc, text));
    });
    fields.push(detail);
  }
  for (const dispute of (item.disputed ?? []).slice(0, 2)) {
    const words = dispute.words?.trim() || dispute.value;
    if (!words) continue;
    const line = node(doc, 'span', '', 'wiki-record-list-disputed');
    line.append(node(doc, 'span', 'Disputed: ', 'sr-only'), ...wikiFactParts(doc, words));
    fields.push(line);
  }
  if (item.subject_key !== undefined) button.dataset.recordSubject = item.subject_key;
  if (item.page_id) {
    button.dataset.pageId = item.page_id;
    button.onclick = () => openPage(item.page_id);
  } else {
    const fact = status ?? item.cells.find(cell => cell.values.length)?.values[0];
    button.dataset.factId = fact?.fact_id ?? item.fact_id;
    button.onclick = () => openFact(button.dataset.factId, button, item.cells);
  }
  if (fields.some(field => field.querySelector('a'))) {
    const group = node(doc, 'span', '', button.className);
    button.className = 'wiki-record-title-opener';
    group.append(button, ...fields);
    row.append(factGroup(doc, group, button));
  } else {
    button.append(...fields);
    row.append(button);
  }
  return row;
}

function renderList(host, records, items, openFact, openPage) {
  const previous = recordLists.get(host);
  const reuse = previous?.records === records && previous.section.isConnected;
  const list = reuse ? previous : createList(host.ownerDocument, records);
  const main = items.findIndex(item => item.main_pin === true);
  const ordered = main > 0 ? [items[main], ...items.slice(0, main), ...items.slice(main + 1)] : items;
  const next = new Map();
  const newRows = ordered.map(item => {
    const key = records ? item.subject_key : item.page_id;
    const signature = JSON.stringify(item);
    const existing = list.rows.get(key);
    const row = existing?.signature === signature ? existing : {
      signature, element: listRow(host.ownerDocument, item, openFact, openPage),
    };
    next.set(key, row);
    return row.element;
  });
  drawRows(list.body, newRows.length ? newRows : [list.emptyRow]);
  list.rows = next;
  list.records = records;
  recordLists.set(host, list);
  recordTables.delete(host);
  if (!reuse) {
    host.querySelector(':scope > .wiki-table-view')?.remove();
    host.append(list.section);
  }
  return list.section;
}

export function renderView({ host, view, items, hasMore, openFact, openPage }) {
  const doc = host.ownerDocument;
  void preparePreview(doc);
  const records = view.rows === 'records';
  if (view.layout === 'list') return renderList(host, records, items, openFact, openPage);
  recordLists.delete(host);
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
  drawRows(body, newRows);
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

export function createSentences({ host, page, section, wiki, pressHold, renderSentences, closeNames, readPage, unavailable,
  visibilityChanged }) {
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
  let records, disposed = false;
  const scope = { wiki_id: wiki.id, page_id: page.id, section };

  async function load(append, read = readPage) {
    const ticket = request = {};
    const allowed = () => !disposed && host.isConnected && request === ticket;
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
        // A record table already displays facts for its row subjects. A
        // page table links to other pages, so include every direct section fact.
        const answer = await read({ ...scope, ...(records && { page_subject: true }), ...(next && { cursor: next }) }, allowed);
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
      const nextSignature = JSON.stringify(items.map(({ fact_id, fact_revision, names }) => [fact_id, fact_revision, names]));
      if (signature !== nextSignature) {
        const focus = prose.contains(doc.activeElement) ? doc.activeElement.dataset.factId : null;
        closeNames();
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
      host.hidden = !items.length && !next;
      // Research pages can check the deadline from this same unfiltered prefix.
      if (!records) return { page, items, next_cursor: next };
    } catch (error) {
      if (!allowed()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        unavailable();
        return;
      }
      host.hidden = false;
      status.textContent = 'Couldn’t load the page sentences.';
      more.textContent = 'Retry';
      more.hidden = false;
      more.onclick = () => load(append);
    } finally {
      if (allowed()) {
        more.disabled = false;
        // A retry or More sentences can remove the last visible item on Research Home.
        visibilityChanged?.(!host.hidden);
      }
    }
  }

  return {
    update(answer, append, backgroundRead) {
      const nextRecords = answer.view.rows === 'records';
      if (records !== undefined && records !== nextRecords) {
        host.hidden = true;
        request = cursor = signature = null;
        facts = [];
        pages = 0;
        wanted = 1;
        closeNames();
        prose.replaceChildren();
        status.textContent = '';
        more.hidden = true;
      }
      records = nextRecords;
      if (!append) {
        more.hidden = !cursor;
        const read = backgroundRead && (args => backgroundRead('knowledge_page', args));
        return load(false, read ?? readPage);
      }
    },
    dispose() {
      disposed = true;
      closeNames();
    },
  };
}
