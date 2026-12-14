const pinReads = new WeakMap();

function addFact(frame, fact, prose, fields) {
  const sentence = frame.node('div', 'wiki-section-fact wiki-prose-fact');
  sentence.append(frame.card.factButton(fact));
  if (fact.open_question) {
    const actions = frame.node('div', 'wiki-question-controls');
    const canAsk = frame.tellArchivist && !frame.tellButton?.disabled;
    const ask = frame.button('Ask archivist', canAsk && (() =>
      frame.tellArchivist(frame.page, { prefill: fact.words, opener: ask })));
    actions.append(frame.node('span', '', 'Not known yet'), ' · ', ask);
    sentence.append(actions);
  }
  prose.append(sentence);

  const row = frame.node('div', 'wiki-section-fact wiki-field-row');
  const field = frame.node('dt', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
  const entry = frame.node('dd');
  entry.append(frame.card.factButton({ ...fact, words: fact.value ?? fact.words }));
  row.append(field, entry);
  fields.append(row);
}

function sectionReading(frame, list, section) {
  let reading = list.querySelector(':scope > .wiki-section-reading');
  if (!reading) {
    reading = frame.node('div', 'wiki-section-reading');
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

export async function loadWikiPinnedFacts(frame, list, args, read = null, cursor = null) {
  const panel = sectionReading(frame, list, args.section).querySelector('.wiki-pinned-facts');
  const request = {};
  pinReads.set(panel, request);
  const values = panel.querySelector('.wiki-pinned-values');
  const previous = panel.querySelector(':scope > button');
  if (previous) previous.disabled = true;
  const signal = frame.pageAbort.signal;
  const current = () => frame.active() && !signal.aborted && panel.isConnected
    && frame.section === args.section && pinReads.get(panel) === request;
  const input = { ...args, pinned: true, ...(cursor !== null && { cursor }) };
  try {
    const answer = await (read ? read('knowledge_page', input) : frame.view('knowledge_page', input, signal, current));
    if (!current()) return;
    if (answer.page.id !== args.page_id || (cursor !== null && JSON.stringify(answer.next_cursor) === JSON.stringify(cursor))) {
      throw Error('Couldn’t read the requested pinned facts.');
    }
    if (cursor === null) values.replaceChildren();
    else frame.sectionHasLaterPage = true;
    for (const fact of answer.items) {
      const row = frame.node('div', 'wiki-pinned-row');
      const mark = frame.node('span', 'wiki-pin-mark');
      mark.setAttribute('aria-hidden', 'true');
      const key = frame.node('dt', 'knowledge-small-caps', fact.field ?? fact.subject);
      key.prepend(mark);
      const entry = frame.node('dd');
      entry.append(frame.card.factButton({ ...fact, words: fact.value ?? fact.words }));
      row.append(key, entry);
      values.append(row);
    }
    previous?.remove();
    panel.hidden = !values.childElementCount && answer.next_cursor === null;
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
