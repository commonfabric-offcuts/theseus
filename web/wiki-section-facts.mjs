import { replaceChanged } from './replace-changed.mjs';

const pinReads = new WeakMap();

// Facts read as one paragraph, and each sentence still opens its card. A button can't wrap inside a line.
function addSentence(frame, fact, prose) {
  const ownLines = fact.words.includes('\n');
  let paragraph = prose.lastElementChild;
  if (ownLines || !paragraph?.matches('.wiki-prose-paragraph:not([data-own-lines])')) {
    paragraph = frame.node('p', 'wiki-prose-paragraph');
    paragraph.toggleAttribute('data-own-lines', ownLines);
    prose.append(paragraph);
  }
  const sentence = frame.node('span', 'wiki-prose-sentence', fact.words);
  sentence.tabIndex = 0;
  sentence.setAttribute('role', 'button');
  sentence.setAttribute('aria-controls', frame.card.card.id);
  sentence.dataset.factId = fact.fact_id;
  sentence.toggleAttribute('data-open-end', !/[.!?…:;]["”’)]*$/.test(fact.words.trim()));
  sentence.onclick = () => {
    if (frame.doc.getSelection()?.isCollapsed !== false) frame.card.showCard(fact.fact_id, sentence);
  };
  sentence.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    frame.card.showCard(fact.fact_id, sentence);
  };
  paragraph.append(sentence, ' ');
}

function mountQuestion(frame, fact, parent, mode) {
  if (!fact.answer_options) return;
  let host = parent.querySelector(':scope > .wiki-question-host');
  if (!host) {
    host = frame.node('div', 'wiki-question-host');
    host.dataset.questionFact = fact.fact_id;
    host.dataset.questionMode = mode;
    parent.append(host);
  }
  const action = frame.questionAction(fact);
  if (action && frame.fieldMode === (mode === 'fields') && !host.contains(action)) host.append(action);
}

function addFact(frame, fact, prose, fields) {
  if (!fact.pinned && fact.answer_options) {
    const sentence = frame.node('div', 'wiki-section-fact wiki-prose-fact');
    sentence.append(frame.card.factButton(fact));
    mountQuestion(frame, fact, sentence, 'read');
    prose.append(sentence);
  } else if (!fact.pinned) addSentence(frame, fact, prose);

  const row = frame.node('div', 'wiki-section-fact wiki-field-row');
  const field = frame.node('dt', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
  const entry = frame.node('dd');
  entry.append(frame.card.factButton({ ...fact, words: fact.value ?? fact.words }));
  mountQuestion(frame, fact, entry, 'fields');
  row.append(field, entry);
  fields.append(row);
}

function sectionReading(frame, list, section) {
  let reading = list.querySelector(':scope > .wiki-section-reading');
  if (!reading) {
    reading = frame.node('div', 'wiki-section-reading');
    reading.dataset.section = section;
    const panel = frame.node('section', 'wiki-pinned-facts');
    panel.setAttribute('aria-label', section + ' pinned facts');
    panel.hidden = true;
    const header = frame.node('header', 'wiki-pinned-header');
    header.append(frame.node('h3', 'knowledge-small-caps', section),
      frame.button('All fields ›', () => {
        frame.setFields(true);
        frame.fieldsMode.focus();
      }, 'knowledge-link'));
    panel.append(header, frame.node('dl', 'wiki-pinned-values'));
    const prose = frame.node('div', 'wiki-section-prose');
    reading.append(panel, prose);
    list.append(reading, frame.node('dl', 'wiki-section-fields'));
  }
  return reading;
}

export function appendWikiSectionFacts(frame, list, section, facts) {
  const reading = sectionReading(frame, list, section);
  const prose = reading.querySelector('.wiki-section-prose');
  const fields = list.querySelector(':scope > .wiki-section-fields');
  for (const fact of facts) addFact(frame, fact, prose, fields);
}

export function resetWikiSectionFacts(list, section) {
  const reading = list.querySelector(':scope > .wiki-section-reading');
  const fields = list.querySelector(':scope > .wiki-section-fields');
  if (!reading || reading.dataset.section !== section) {
    list.replaceChildren();
    return;
  }
  reading.querySelector('.wiki-section-prose').replaceChildren();
  fields.replaceChildren();
  for (const child of [...list.children]) {
    if (child !== reading && child !== fields) child.remove();
  }
}

export async function loadWikiPinnedFacts(frame, list, args, read = null, cursor = null) {
  const panel = sectionReading(frame, list, args.section).querySelector('.wiki-pinned-facts');
  const request = {};
  pinReads.set(panel, request);
  const values = panel.querySelector('.wiki-pinned-values');
  // A refresh can interrupt this read, so ask for the next page before waiting.
  if (cursor !== null) panel.wantedPages = (panel.pages ?? 1) + 1;
  const previous = panel.querySelector(':scope > button');
  if (previous && !read) previous.disabled = true;
  const signal = frame.pageAbort.signal;
  const current = () => frame.active() && !signal.aborted && panel.isConnected
    && frame.section === args.section && pinReads.get(panel) === request;
  const input = { ...args, pinned: true, ...(cursor !== null && { cursor }) };
  try {
    const readPage = async at => {
      const page = await (read ? read('knowledge_page', { ...input, ...(at && { cursor: at }) })
        : frame.view('knowledge_page', { ...input, ...(at && { cursor: at }) }, signal, current));
      if (current() && (page.page.id !== args.page_id || (at && JSON.stringify(page.next_cursor) === JSON.stringify(at)))) {
        throw Error('Couldn’t read the requested pinned facts.');
      }
      return page;
    };
    let answer = await readPage(cursor);
    const items = [...answer.items];
    // A refresh reads every page the person had open.
    let pages = cursor === null ? 1 : panel.wantedPages;
    for (; cursor === null && pages < (panel.wantedPages ?? 1) && answer.next_cursor && current(); pages += 1) {
      answer = await readPage(answer.next_cursor);
      items.push(...answer.items);
    }
    if (!current()) return;
    if (read && !await frame.canPaintWikiList(panel, current)) return;
    panel.pages = pages;
    const oldQuestions = new Map([...values.children]
      .filter(row => row.dataset.questionKey)
      .map(row => [row.dataset.questionKey, row]));
    const questions = [];
    const rows = items.map(fact => {
      const questionKey = fact.answer_options ? JSON.stringify([fact.fact_id, fact.fact_revision]) : null;
      if (questionKey && oldQuestions.has(questionKey)) {
        const row = oldQuestions.get(questionKey);
        questions.push([row, fact]);
        return row;
      }
      const row = frame.node('div', 'wiki-pinned-row');
      const mark = frame.node('span', 'wiki-pin-mark');
      mark.setAttribute('aria-hidden', 'true');
      const key = frame.node('dt', 'knowledge-small-caps', fact.field ?? fact.subject);
      key.prepend(mark);
      const entry = frame.node('dd');
      entry.append(frame.card.factButton({ ...fact, words: fact.value ?? fact.words }));
      row.append(key, entry);
      if (questionKey) {
        row.classList.add('wiki-section-fact');
        row.dataset.questionKey = questionKey;
        questions.push([row, fact]);
      }
      return row;
    });
    if (cursor !== null) values.append(...rows);
    else replaceChanged(values, rows);
    for (const [row, fact] of questions) {
      mountQuestion(frame, fact, row.lastElementChild, 'read');
    }
    frame.recoverQuestionActions(list);
    panel.hidden = !values.childElementCount && answer.next_cursor === null;
    if (read && previous?.isConnected && !previous.disabled && JSON.stringify(panel.nextPage) === JSON.stringify(answer.next_cursor)) return;
    previous?.remove();
    panel.nextPage = answer.next_cursor;
    if (answer.next_cursor !== null) panel.append(frame.button('More pinned facts',
      () => loadWikiPinnedFacts(frame, list, args, null, answer.next_cursor), 'knowledge-link'));
  } catch (error) {
    if (!current()) return;
    if (error.details?.error?.code === 'FORBIDDEN') {
      frame.pageUnavailable();
      return;
    }
    if (cursor === null) values.replaceChildren();
    previous?.remove();
    panel.hidden = false;
    panel.append(frame.button('Retry pinned facts', () => loadWikiPinnedFacts(frame, list, args, null, cursor), 'knowledge-link'));
  }
}
