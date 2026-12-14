const pinReads = new WeakMap();
const factKey = ({ thread_count, ...fact }) => JSON.stringify(fact);
const hasOpenEnd = words => !/[.!?…:;]["”’)]*$/.test(words.trim());
const validationLabels = { unchecked: 'Not checked', disputed: 'Disputed' };
const escapePattern = text => text.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');

function markWikiFact(words, fact, opener = words) {
  const label = validationLabels[fact.validation_status];
  if (!label) return;
  words.dataset.wikiValidation = fact.validation_status;
  opener.setAttribute('aria-description', label);
}

export function wikiFactNames(frame, fact, opener) {
  const names = (fact.names ?? []).filter(name => name.page_id).sort((a, b) => b.name.length - a.name.length);
  if (names.length) {
    const pattern = names.map(({ name }) => '(' + name.trim().split(/\s+/u).map(escapePattern).join('\\s+') + ')').join('|');
    const matches = [...fact.words.matchAll(new RegExp('(?<![\\p{L}\\p{M}\\p{N}])(?:' + pattern +
      ')(?![\\p{L}\\p{M}\\p{N}])', 'giu'))];
    if (matches.length) {
      const line = frame.node('span', 'wiki-fact-with-names');
      const parts = [];
      let start = 0;
      for (const match of matches) {
        parts.push(fact.words.slice(start, match.index));
        const name = names[match.slice(1).findIndex(part => part !== undefined)];
        const link = frame.button(match[0], () => frame.followFactName(name, link), 'wiki-fact-name-link');
        link.setAttribute('role', 'link');
        link.dataset.namedPage = name.page_id;
        parts.push(link);
        start = match.index + match[0].length;
      }
      parts.push(fact.words.slice(start));
      const firstWords = parts.findIndex(part => typeof part === 'string' && /[\p{L}\p{N}]/u.test(part));
      opener.setAttribute('aria-label', 'View fact: ' + fact.words);
      if (firstWords < 0) {
        opener.textContent = 'View fact';
        parts.push(' ', opener);
      } else {
        opener.textContent = parts[firstWords].trim();
        parts[firstWords] = [parts[firstWords].match(/^\s*/u)[0], opener, parts[firstWords].match(/\s*$/u)[0]];
      }
      line.append(...parts.flat());
      line.onclick = event => {
        if (event.target === line && frame.doc.getSelection()?.isCollapsed !== false) opener.click();
      };
      markWikiFact(line, fact, opener);
      return line;
    }
  }
  markWikiFact(opener, fact);
  return opener;
}

export function updateWikiValidationKey(frame, list) {
  const reading = frame.fieldMode ? '.wiki-section-fields' : '.wiki-section-reading';
  const visible = list.querySelector(':scope > ' + reading);
  let key = list.querySelector(':scope > .wiki-validation-key');
  if (!visible?.querySelector('[data-wiki-validation]')) {
    key?.remove();
    return;
  }
  if (!key) {
    key = frame.node('p', 'wiki-validation-key');
    for (const [status, label] of Object.entries(validationLabels)) {
      const sample = frame.node('span', '', label);
      sample.dataset.wikiValidation = status;
      key.append(sample);
    }
  }
  if (key !== list.lastElementChild) list.append(key);
}

// A button is a solid box in a line: it drops the spaces at its edges and can't wrap. Pressable text keeps both.
function pressableWords(frame, fact, className, text) {
  const words = frame.node('span', className, text);
  words.tabIndex = 0;
  words.setAttribute('role', 'button');
  words.setAttribute('aria-controls', frame.card.card.id);
  words.dataset.factId = fact.fact_id;
  words.onclick = () => {
    if (frame.doc.getSelection()?.isCollapsed !== false) frame.card.showCard(fact.fact_id, words);
  };
  words.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    frame.card.showCard(fact.fact_id, words);
  };
  return words;
}

// Facts read as one paragraph, and each sentence still opens its card.
function addSentence(frame, fact, prose, mark = false) {
  const ownLines = fact.words.includes('\n');
  let paragraph = prose.lastElementChild;
  if (ownLines || !paragraph?.matches('.wiki-prose-paragraph:not([data-own-lines])')) {
    paragraph = frame.node('p', 'wiki-prose-paragraph');
    paragraph.toggleAttribute('data-own-lines', ownLines);
    prose.append(paragraph);
  }
  const words = pressableWords(frame, fact, 'wiki-prose-sentence', fact.words);
  const sentence = mark ? wikiFactNames(frame, fact, words) : words;
  sentence.toggleAttribute('data-open-end', hasOpenEnd(fact.words));
  paragraph.append(sentence, ' ');
}

export function appendWikiSentences(frame, prose, facts) {
  for (const fact of facts) addSentence(frame, fact, prose);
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

function fieldRow(frame, fact) {
  const row = frame.node('div', 'wiki-section-fact wiki-field-row');
  row.dataset.factRow = fact.fact_id;
  row.dataset.factKey = factKey(fact);
  const field = frame.node('dt', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
  const entry = frame.node('dd');
  entry.append(frame.factWords({ ...fact, words: fact.value ?? fact.words }, 'wiki-value-words'));
  mountQuestion(frame, fact, entry, 'fields');
  frame.attachFactDiscussion(entry, fact);
  row.append(field, entry);
  return row;
}

export function revealWikiFieldFact(frame, list, section, fact) {
  sectionReading(frame, list, section);
  const row = fieldRow(frame, fact);
  list.querySelector(':scope > .wiki-section-fields').prepend(row);
  updateWikiValidationKey(frame, list);
  return row;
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

export function appendWikiSectionFacts(frame, list, section, facts, countedAt, retained) {
  const reading = sectionReading(frame, list, section);
  const prose = reading.querySelector('.wiki-section-prose');
  const fields = list.querySelector(':scope > .wiki-section-fields');
  const present = new Set([...fields.children].map(row => row.dataset.factRow));
  let before = retained ?? null;
  for (const fact of facts) {
    if (!fact.pinned && fact.answer_options) {
      const sentence = frame.node('div', 'wiki-section-fact wiki-prose-fact');
      sentence.append(frame.factWords(fact, 'wiki-question-words'));
      mountQuestion(frame, fact, sentence, 'read');
      prose.append(sentence);
    } else if (!fact.pinned) addSentence(frame, fact, prose, true);
    if (present.has(fact.fact_id)) {
      if (fact.fact_id === retained?.dataset.factRow) before = null;
      frame.updateFactDiscussion(fact, countedAt);
    } else fields.insertBefore(fieldRow(frame, fact), before);
  }
}

export function resetWikiSectionFacts(frame, list, section, facts) {
  const reading = list.querySelector(':scope > .wiki-section-reading');
  const fields = list.querySelector(':scope > .wiki-section-fields');
  if (!reading || reading.dataset.section !== section) {
    frame.discussions?.closeIn(list);
    list.replaceChildren();
    return null;
  }
  reading.querySelector('.wiki-section-prose').replaceChildren();
  const row = frame.discussions?.active?.button.closest('.wiki-field-row');
  const keep = fields.contains(row) && facts.some(fact => factKey(fact) === row.dataset.factKey);
  if (!keep) {
    frame.discussions?.closeIn(fields);
    fields.replaceChildren();
  } else {
    for (const child of [...fields.children]) {
      if (child !== row) child.remove();
    }
  }
  for (const child of [...list.children]) {
    if (child !== reading && child !== fields && !child.matches('.wiki-inline-offers')) child.remove();
  }
  return keep ? row : null;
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
  const countedAt = frame.discussions?.nextCountRead();
  const discussionRefresh = frame.discussionRefresh;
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
    if (!await frame.canPaintWikiList(list, current) || !current()) return;
    if (read && frame.discussions?.unprotected) return;
    panel.pages = pages;
    const shown = new Map([...values.children].map(row => [row.dataset.factKey, row]));
    const rows = items.map(fact => {
      const signature = factKey(fact);
      const existing = shown.get(signature);
      if (existing) return existing;
      const row = frame.node('div', 'wiki-pinned-row');
      row.dataset.factKey = signature;
      row.dataset.factRow = fact.fact_id;
      const mark = frame.node('span', 'wiki-pin-mark');
      mark.setAttribute('aria-hidden', 'true');
      const key = frame.node('dt', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
      key.prepend(mark);
      const entry = frame.node('dd');
      entry.append(frame.factWords({ ...fact, words: fact.value ?? fact.words }, 'wiki-value-words'));
      frame.attachFactDiscussion(entry, fact);
      row.append(key, entry);
      if (fact.answer_options) row.classList.add('wiki-section-fact');
      return row;
    });
    if (cursor !== null) values.append(...rows);
    else {
      const active = frame.discussions?.active;
      const opener = frame.card.cardOpener;
      if (active && values.contains(active.host) && !rows.some(row => row.contains(active.host))) {
        frame.discussions.close();
      }
      const kept = new Set(rows);
      for (const child of [...values.children]) {
        if (!kept.has(child)) child.remove();
      }
      let next = values.firstElementChild;
      for (const row of rows) {
        if (row === next) next = next.nextElementSibling;
        else values.insertBefore(row, next);
      }
      frame.restoreFactOpener(values, opener);
    }
    for (const [index, fact] of items.entries()) {
      mountQuestion(frame, fact, rows[index].lastElementChild, 'read');
      if (shown.get(rows[index].dataset.factKey) === rows[index]) frame.updateFactDiscussion(fact, countedAt);
    }
    if (frame.discussions && discussionRefresh !== frame.discussionRefresh && items.length) {
      frame.discussions.controls.refreshCounts?.();
    }
    frame.recoverQuestionActions(list);
    panel.hidden = !values.childElementCount && answer.next_cursor === null;
    updateWikiValidationKey(frame, list);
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
    if (!await frame.canPaintWikiList(list, current) || !current()) return;
    if (cursor === null && frame.discussions?.closeIn(values) !== false) {
      values.replaceChildren();
      updateWikiValidationKey(frame, list);
    }
    previous?.remove();
    panel.hidden = false;
    panel.append(frame.button('Retry pinned facts', () => loadWikiPinnedFacts(frame, list, args, null, cursor), 'knowledge-link'));
  }
}
