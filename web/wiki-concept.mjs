import { createTable } from './wiki-table-view.mjs';

const tabs = ['What it is', 'Evidence', 'Sources', 'Notes'];
const strength = { validated: 'Checked', disputed: 'Disputed', unchecked: 'Unchecked' };

export function conceptTabs(sections) {
  const ordinary = sections.filter(name => !tabs.includes(name) &&
    (name !== 'About' || sections.includes('What it is')));
  return [...tabs, ...ordinary];
}

export function conceptSection(section, sections) {
  return section === 'What it is' && !sections.includes(section) ? 'About' : section;
}

export function hasConceptView(section, fields) {
  return section === 'Sources' || (section === 'Evidence' && !fields);
}

export async function loadConceptView(frame, { page, section, list, cursor, read, current, status }) {
  const evidence = section === 'Evidence';
  const options = cursor ? { cursor } : {};
  const answer = evidence
    ? await read('knowledge_page', { wiki_id: frame.wiki.id, page_id: page.id, section,
      disputed: true, sources: true, ...options })
    : await read('knowledge_page_sources', { page_id: page.id, ...options });
  if ((answer.page?.id ?? answer.page_id) !== page.id) throw Error('The results belong to another page.');
  if (!await frame.canPaintWikiList(list, current)) return;
  const snapshot = JSON.stringify([answer.items, answer.next_cursor]);
  if (!cursor && list.dataset.conceptSnapshot === snapshot && !list.dataset.conceptPaged &&
      list.firstElementChild?.dataset.conceptView === section) {
    status.remove();
    return;
  }
  const focused = list.contains(frame.doc.activeElement);
  const opener = frame.card.cardOpener;
  let view = list.firstElementChild;
  if (!cursor || view?.dataset.conceptView !== section) {
    if (frame.discussions?.closeIn(list) === false) { status.remove(); return; }
    view = frame.node('div', 'wiki-concept-view');
    view.dataset.conceptView = section;
    list.replaceChildren(view);
    list.dataset.conceptSnapshot = snapshot;
    delete list.dataset.conceptPaged;
  } else list.dataset.conceptPaged = 'true';
  status.remove();
  view.querySelector(':scope > button')?.remove();
  if (evidence) appendEvidence(frame, view, answer.items);
  else appendSources(frame, view, answer.items);
  if (!view.childElementCount) {
    view.append(frame.node('p', 'knowledge-status', evidence ? 'No evidence recorded.' : 'No sources cited.'));
  }
  if (answer.next_cursor) {
    const more = frame.button(evidence ? 'More evidence' : 'More sources', () => {
      more.disabled = true;
      void frame.loadSection(answer.next_cursor).finally(() => { more.disabled = false; });
    });
    view.append(more);
  }
  frame.restoreFactOpener(list, opener);
  if (focused && frame.doc.activeElement === frame.doc.body) {
    (view.querySelector('button:not(:disabled),a') ?? frame.tabs.querySelector('[aria-selected=true]'))?.focus();
  }
}

function appendEvidence(frame, view, items) {
  if (!items.length) return;
  let body = view.querySelector('tbody');
  if (!body) {
    const table = createTable(frame.doc, 'Evidence', ['Claim', 'Strength', 'Source']);
    body = table.body;
    const host = frame.node('div', 'wiki-table-view');
    host.append(table.scroller);
    view.append(host);
  }
  for (const fact of items) {
    const row = frame.node('tr');
    const claim = frame.node('td', 'wiki-table-page');
    claim.append(frame.factWords(fact, 'wiki-table-fact'));
    const status = frame.node('td', '', strength[fact.validation_status] ?? strength.unchecked);
    const source = frame.node('td');
    if (fact.source) frame.card.addSources(source, [fact.source], false, fact.topic_id);
    else source.textContent = 'No source listed';
    row.append(claim, status, source);
    body.append(row);
  }
}

function appendSources(frame, view, items) {
  if (!items.length) return;
  let list = view.querySelector('ul');
  if (!list) {
    list = frame.node('ul', 'wiki-concept-sources');
    view.append(list);
  }
  for (const source of items) {
    const row = frame.node('li');
    frame.card.addSources(row, [source], false, frame.page.topic_id);
    const noun = source.count === 1 ? 'claim' : 'claims';
    row.append(frame.node('span', 'knowledge-status', `Cited by ${source.count.toLocaleString()} ${noun}`));
    list.append(row);
  }
}
