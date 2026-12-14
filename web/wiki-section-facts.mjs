function addFact(frame, fact, panel, prose, fields) {
  const label = fact.field ?? fact.subject;
  const value = fact.value ?? fact.words;
  if (fact.pinned && fact.kind !== 'question') {
    const row = frame.node('div', 'wiki-pinned-row');
    const mark = frame.node('span', 'wiki-pin-mark');
    mark.setAttribute('aria-hidden', 'true');
    const key = frame.node('dt', 'knowledge-small-caps', label);
    key.prepend(mark);
    const entry = frame.node('dd');
    entry.append(frame.card.factButton({ ...fact, words: value }));
    row.append(key, entry);
    panel.append(row);
    panel.parentElement.hidden = false;
  }

  const sentence = frame.node('div', 'wiki-section-fact wiki-prose-fact');
  sentence.append(frame.card.factButton(fact));
  if (fact.kind === 'question') {
    const actions = frame.node('div', 'wiki-question-controls');
    const ask = frame.button('Ask archivist', frame.tellArchivist && (() =>
      frame.tellArchivist(frame.page, { prefill: fact.words, opener: ask })));
    actions.append(frame.node('span', '', 'Not known yet'), ' · ', ask);
    sentence.append(actions);
  }
  prose.append(sentence);

  const row = frame.node('div', 'wiki-section-fact wiki-field-row');
  const field = frame.node('dt', 'wiki-field-label knowledge-small-caps', label);
  const entry = frame.node('dd');
  entry.append(frame.card.factButton({ ...fact, words: value }));
  row.append(field, entry);
  fields.append(row);
}

export function appendWikiSectionFacts(frame, list, section, facts) {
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
  const panel = reading.querySelector('.wiki-pinned-values');
  const prose = reading.querySelector('.wiki-section-prose');
  const fields = list.querySelector(':scope > .wiki-section-fields');
  for (const fact of facts) addFact(frame, fact, panel, prose, fields);
}
