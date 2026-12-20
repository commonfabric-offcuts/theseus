const pinReads = new WeakMap();
// A linked answer can change while the question and its discussion stay in place.
const factKey = ({ thread_count, message_count, unread_count, answer, answer_options, ...fact }) => JSON.stringify(fact);
const hasOpenEnd = words => !/[.!?…:;]["”’)]*$/.test(words.trim());
const figureLimit = 4;
const shortValue = value => Boolean(value) && !/[\r\n]/u.test(value) && [...value].length <= 14;
const sourceNames = { message: 'Message', page: 'Notebook page', file: 'File' };
const escapePattern = text => text.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');

function wikiNameControl(frame, name, text) {
  if (name.page_id) {
    const link = frame.button(text, () => frame.followFactName(name, link), 'wiki-fact-name-link');
    link.setAttribute('role', 'link');
    link.dataset.namedPage = name.page_id;
    return link;
  }
  const anchor = frame.node('span', 'wiki-fact-name-anchor');
  const trigger = frame.button(text, () => frame.openName(name.name, anchor, trigger), 'wiki-fact-name');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-haspopup', 'dialog');
  anchor.append(trigger);
  return anchor;
}

function factNameParts(frame, fact) {
  const names = (fact.names ?? []).filter(name => name.page_id || frame.writing)
    .sort((a, b) => b.name.length - a.name.length);
  if (!names.length) return null;
  const pattern = names.map(({ name }) => '(' + name.trim().split(/\s+/u).map(escapePattern).join('\\s+') + ')').join('|');
  const matches = [...fact.words.matchAll(new RegExp('(?<![\\p{L}\\p{M}\\p{N}])(?:' + pattern +
    ')(?![\\p{L}\\p{M}\\p{N}])', 'giu'))];
  if (!matches.length) return null;
  const parts = [], controls = [];
  let start = 0;
  let linked = false;
  for (const match of matches) {
    parts.push(fact.words.slice(start, match.index));
    const name = names[match.slice(1).findIndex(part => part !== undefined)];
    linked ||= Boolean(name.page_id);
    const control = wikiNameControl(frame, name, match[0]);
    controls.push(control);
    parts.push(control);
    start = match.index + match[0].length;
  }
  parts.push(fact.words.slice(start));
  return { parts, controls, linked };
}

export function wikiFactNames(frame, fact, opener, { className, end, prose }) {
  let words = opener;
  const marked = factNameParts(frame, fact);
  if (marked) {
    const { parts, controls, linked } = marked;
    const line = frame.node('span', 'wiki-fact-words ' + className);
    const actions = new Set([opener, ...controls]);
    const firstWords = parts.findIndex(part => typeof part === 'string' && /[\p{L}\p{N}]/u.test(part));
    opener.setAttribute('aria-label', prose && !linked ? fact.words : 'View fact: ' + fact.words);
    if (firstWords < 0) {
      opener.textContent = 'View fact';
      parts.push(' ', opener);
    } else {
      opener.textContent = parts[firstWords].trim();
      parts[firstWords] = [parts[firstWords].match(/^\s*/u)[0], opener, parts[firstWords].match(/\s*$/u)[0]];
    }
    line.append(...parts.flat());
    line.onclick = event => {
      // The offer action may remove its popup before this handler sees the click.
      if (!event.composedPath().some(element => actions.has(element)) &&
          frame.doc.getSelection()?.isCollapsed !== false) opener.click();
    };
    words = line;
  }
  if (end) words.append(frame.node('span', 'wiki-fact-period'));
  const status = fact.validation_status;
  const label = status === 'disputed' ? 'Disputed' : status === 'unchecked' ? fact.unchecked?.trim() : '';
  if (label) {
    words.dataset.wikiValidation = status;
    opener.setAttribute('aria-description', label);
    if (words === opener) opener.setAttribute('aria-label', fact.words);
    words.append(' ', frame.node('small', 'wiki-fact-status', label));
  }
  return words;
}

// A button is a solid box in a line: it drops the spaces at its edges and can't wrap. Pressable text keeps both.
export function wikiTextPress(frame, className, text, use) {
  const words = frame.node('span', className, text);
  words.tabIndex = 0;
  words.setAttribute('role', 'button');
  words.onclick = () => {
    if (frame.doc.getSelection()?.isCollapsed !== false) use(words);
  };
  words.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    use(words);
  };
  return words;
}

function pressableWords(frame, fact, className) {
  const words = wikiTextPress(frame, className, fact.words, opener => frame.card.showCard(fact.fact_id, opener));
  words.setAttribute('aria-controls', frame.card.card.id);
  words.dataset.factId = fact.fact_id;
  words.dataset.wikiPictureRow = fact.subject;
  return words;
}

const proseThread = '.wiki-prose-thread';

function attachReadDiscussion(frame, fact, words, thread) {
  const button = frame.attachFactDiscussion(thread, fact);
  words.after(button);
  const { active } = frame.discussions;
  if (!active || active.host.parentElement !== thread) return;
  active.button = button;
  button.setAttribute('aria-expanded', 'true');
  if (thread.dataset.focus || frame.doc.activeElement === active.offPageClose) button.focus({ preventScroll: true });
  active.offPageClose?.remove();
  delete thread.dataset.focus;
}

export function appendWikiSentences(frame, prose, facts,
  { readPage = false, inlineDiscussions = readPage, openQuestionsLast = false } = {}) {
  let held = prose.querySelector(':scope > [data-held]');
  if (held?.matches(':empty')) {
    held.remove();
    held = null;
  }
  let paragraph = held ? held.previousElementSibling : prose.lastElementChild;
  while (paragraph?.matches(proseThread)) paragraph = paragraph.previousElementSibling;
  for (const fact of facts) {
    if (readPage && fact.pinned) continue;
    let words;
    if (inlineDiscussions && (fact.answer || fact.answer_options)) {
      const question = frame.node('div', 'wiki-section-fact wiki-prose-fact');
      question.toggleAttribute('data-wiki-open-question', openQuestionsLast && !fact.answer);
      question.dataset.wikiPictureRow = fact.subject;
      words = frame.factWords(fact, 'wiki-question-words');
      question.append(words);
      if (readPage) mountQuestion(frame, fact, question, 'read');
      prose.insertBefore(question, held);
      paragraph = null;
    } else {
      const ownLines = fact.words.includes('\n');
      if (ownLines || !paragraph?.matches('.wiki-prose-paragraph:not([data-own-lines])')) {
        paragraph = frame.node('p', 'wiki-prose-paragraph');
        paragraph.toggleAttribute('data-own-lines', ownLines);
        prose.insertBefore(paragraph, held);
      }
      words = frame.factWords(fact, 'wiki-prose-sentence',
        () => pressableWords(frame, fact, 'wiki-prose-sentence'), hasOpenEnd(fact.words));
      paragraph.append(words, ' ');
    }
    if (!inlineDiscussions || !frame.discussions) continue;
    let thread = held;
    if (held?.dataset.thread === fact.fact_id) {
      delete held.dataset.held;
      held = null;
    } else {
      thread = frame.node('div', 'wiki-prose-thread');
      thread.dataset.thread = fact.fact_id;
      prose.insertBefore(thread, held);
    }
    attachReadDiscussion(frame, fact, words, thread);
  }
  if (openQuestionsLast) {
    const firstQuestion = prose.querySelector(':scope > [data-wiki-open-question]');
    let keepThread = Boolean(firstQuestion);
    for (let row = firstQuestion?.nextElementSibling; row;) {
      const next = row.nextElementSibling;
      const question = row.hasAttribute('data-wiki-open-question');
      if (!question && !(keepThread && row.matches(proseThread))) prose.insertBefore(row, firstQuestion);
      keepThread = question;
      row = next;
    }
  }
}

function mountQuestion(frame, fact, parent, mode) {
  if (!fact.answer && !fact.answer_options) return;
  let host = parent.querySelector(':scope > .wiki-question-host');
  if (!host) {
    host = frame.node('div', 'wiki-question-host');
    host.dataset.questionFact = fact.fact_id;
    host.dataset.questionMode = mode;
    parent.append(host);
  }
  const action = frame.questionAction(fact);
  if (action && frame.fieldQuestionId !== fact.fact_id && frame.fieldMode === (mode === 'fields') &&
      !host.contains(action)) host.append(action);
}

function fieldRow(frame, fact) {
  const row = frame.node('div', 'wiki-section-fact wiki-field-row');
  row.dataset.factRow = fact.fact_id;
  row.dataset.wikiPictureRow = fact.subject;
  row.dataset.factKey = factKey(fact);
  const field = frame.node('dt', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
  const entry = frame.node('dd');
  entry.append(frame.factWords({ ...fact, words: fact.value ?? fact.words }, 'wiki-value-words'));
  mountQuestion(frame, fact, entry, 'fields');
  frame.attachFactDiscussion(entry, fact);
  row.append(field, entry);
  return row;
}

function markFieldMatch(frame, node, filter, confirmed) {
  if (!filter) return;
  const matcher = new RegExp(escapePattern(filter), 'giu');
  const walker = frame.doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  let highlighted = false;
  for (const text of texts) {
    const matches = [...text.data.matchAll(matcher)];
    if (!matches.length) continue;
    highlighted = true;
    const marked = frame.doc.createDocumentFragment();
    let start = 0;
    for (const match of matches) {
      marked.append(text.data.slice(start, match.index), frame.node('mark', '', match[0]));
      start = match.index + match[0].length;
    }
    marked.append(text.data.slice(start));
    text.replaceWith(marked);
  }
  // Core applies full Unicode case folding. Keep the matching visible words
  // marked if folding expanded a character or crossed an inline control.
  if (confirmed && !highlighted) {
    for (const text of texts) {
      if (text.data.trim()) text.replaceWith(frame.node('mark', '', text.data));
    }
  }
}

function fieldTableRow(frame, fact, filter, key) {
  const row = frame.node('div', 'wiki-section-fact wiki-field-row wiki-fields-row');
  row.dataset.factRow = fact.fact_id;
  row.dataset.wikiPictureRow = fact.subject;
  row.dataset.fieldName = fact.field ?? fact.subject;
  row.dataset.fieldGroup = fact.field_group ?? row.dataset.fieldName.toLowerCase();
  row.dataset.fieldMany = String(Boolean(fact.field_many));
  row.dataset.factKey = key;
  row.setAttribute('role', 'row');
  const heading = frame.node('div', 'wiki-fields-label knowledge-small-caps', row.dataset.fieldName);
  const notKnown = fact.field_unknown;
  const status = fact.validation_status === 'disputed' ? 'Disputed' : notKnown ? 'Not known'
    : fact.validation_status === 'validated' ? 'Validated' : 'Not checked';
  // The dedicated status cell gives the validation words once.
  const value = frame.factWords({ ...fact, words: notKnown ? 'Not known yet' : fact.value ?? fact.words,
    names: notKnown ? [] : fact.names, validation_status: null }, 'wiki-value-words');
  // The text box needs to be separate from the native button for WebKit to clamp it.
  if (value.tagName === 'BUTTON') {
    const lines = frame.node('span', 'wiki-fields-lines');
    lines.append(...value.childNodes);
    value.append(lines);
  } else value.classList.add('wiki-fields-lines');
  const main = frame.node('div', 'wiki-fields-value');
  main.toggleAttribute('data-unknown', notKnown);
  main.append(heading, value);
  const source = frame.node('div', 'wiki-fields-source');
  const matchingSource = fact.matching_source;
  const primary = matchingSource?.ref === fact.source?.ref ? matchingSource : fact.source;
  for (const citation of [primary, matchingSource === primary ? null : matchingSource]) {
    if (!citation) continue;
    const label = citation.label?.trim() || sourceNames[citation.kind] || citation.ref;
    const control = frame.card.sourceControl(citation, label, 'wiki-control wiki-fields-citation');
    markFieldMatch(frame, control, filter, fact.field_match?.source && citation === (matchingSource ?? primary));
    source.append(control);
  }
  if (!primary) source.setAttribute('data-no-source', '');
  const validation = frame.node('div', 'wiki-fields-validation');
  const chip = frame.node('span', 'wiki-fields-chip', status);
  chip.dataset.status = status.toLowerCase().replace(' ', '-');
  validation.append(chip);
  const date = frame.node('time', 'wiki-fields-updated');
  const updated = fact.updated_ms ?? fact.created_ms;
  if (Number.isFinite(updated)) {
    date.dateTime = new Date(updated).toISOString();
    date.textContent = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(updated);
  }
  for (const cell of [main, source, validation, date]) cell.setAttribute('role', 'cell');
  row.append(main, source, validation, date);
  // Attach to the entire row, then put the opener beside its value. The thread
  // that it opens remains a full-width grid child at both widths.
  const discuss = frame.attachFactDiscussion(row, fact);
  if (discuss) main.append(discuss);
  mountQuestion(frame, fact, row, 'fields');
  markFieldMatch(frame, heading, filter, fact.field_match?.label);
  markFieldMatch(frame, value, filter, fact.field_match?.value);
  return row;
}

export function updateWikiFieldRows(frame, table, facts, { append, prepend, cursor, countedAt }) {
  const { rows, query } = table;
  const previous = new Map([...rows.children].map(row => [row.dataset.factRow, row]));
  const focused = rows.contains(frame.doc.activeElement) ? frame.doc.activeElement : null;
  const activeRow = frame.discussions?.active?.button.closest('.wiki-fields-row');
  const existing = new Set(facts.map(fact => fact.fact_id));
  if (!append && !prepend) {
    for (const [id, row] of previous) {
      if (existing.has(id)) continue;
      if (frame.discussions?.closeIn(row) === false) continue;
      frame.closeNameIn(row);
      row.remove();
      previous.delete(id);
    }
  }
  let next = append ? null : rows.firstElementChild;
  let first;
  for (const fact of facts) {
    let row = previous.get(fact.fact_id);
    const key = JSON.stringify([query.filter, Boolean(fact.answer), factKey(fact)]);
    if (!row || (row !== activeRow && row.dataset.factKey !== key)) {
      const replacement = fieldTableRow(frame, fact, query.filter, key);
      if (row) {
        frame.closeNameIn(row);
        row.replaceWith(replacement);
      }
      if (next === row) next = replacement;
      row = replacement;
    } else {
      mountQuestion(frame, fact, row, 'fields');
      frame.updateFactDiscussion(fact, countedAt);
    }
    first ??= row;
    if ((!append || !row.parentElement) && row !== next) rows.insertBefore(row, next);
    if (!append) next = row.nextElementSibling;
  }
  if (!prepend) table.nextPage = cursor;
  const grouped = query.sort === 'field';
  for (const row of rows.children) {
    const field = row.dataset.fieldGroup;
    row.toggleAttribute('data-continuation', grouped && !query.filter && row.previousElementSibling?.dataset.fieldGroup === field);
    const nextRow = row.nextElementSibling;
    const lastOfField = nextRow ? nextRow.dataset.fieldGroup !== field : !table.nextPage;
    const canAdd = table.canAdd() && grouped && !query.filter && lastOfField && row.dataset.fieldMany === 'true';
    const add = row.querySelector(':scope > .wiki-fields-more-value');
    if (canAdd && !add) {
      const fact = { field: row.dataset.fieldName, subject: row.dataset.wikiPictureRow };
      const label = '＋ Add another ' + row.dataset.fieldName.toLocaleLowerCase();
      const button = frame.button(label, () => table.openEditor(button, fact), 'wiki-control wiki-fields-more-value');
      row.append(button);
    } else if (!canAdd) add?.remove();
  }
  if (focused?.isConnected && frame.doc.activeElement !== focused) focused.focus({ preventScroll: true });
  return first;
}

function figureButton(frame, fact, label, words) {
  const shown = { ...fact, words };
  const marked = factNameParts(frame, shown);
  const button = frame.card.factButton(shown);
  const value = frame.node('span', 'wiki-figure-value');
  const source = fact.source;
  const sourceName = source?.label?.trim() || (source && (sourceNames[source.kind] ?? source.ref));
  let review;
  if (fact.validation_status === 'disputed') review = 'Disputed';
  if (fact.validation_status === 'unchecked') review = fact.unchecked?.trim();
  const from = frame.node('span', 'wiki-figure-source', review || sourceName || 'No source shown');
  from.id = 'wiki-figure-source-' + fact.fact_id;
  from.toggleAttribute('data-review', Boolean(review));
  button.setAttribute('aria-label', label + ' ' + words);
  button.setAttribute('aria-describedby', from.id);
  // The row uses display: contents. Picture pins land on the visible fact control.
  button.dataset.wikiPictureRow = fact.subject;
  if (!marked) {
    const name = frame.node('span', 'knowledge-small-caps wiki-figure-label', label);
    value.textContent = words;
    button.classList.add('wiki-figure-button');
    button.replaceChildren(name, value, from);
    return button;
  }

  // Marked-name buttons and the fact button are siblings. Placing them inside
  // the fact button would make the same tap both open an offer and open the card.
  const figure = frame.node('div', 'wiki-figure-with-name');
  button.classList.add('knowledge-small-caps', 'wiki-figure-label', 'wiki-figure-name-fact');
  button.textContent = label;
  value.append(...marked.parts);
  figure.append(button, value, from);
  figure.addEventListener('click', event => {
    if (!event.target.closest('button, a, .wiki-fact-name-popover')) button.click();
  });
  return figure;
}

function paintPinnedValue(frame, row, fact, words, figure) {
  const [label, entry] = row.children;
  const value = entry.firstElementChild;
  const name = fact.field ?? fact.subject;
  row.classList.toggle('wiki-pinned-figure', figure);
  label.classList.toggle('sr-only', figure);
  label.textContent = name;
  const previous = value.firstElementChild;
  const button = figure ? figureButton(frame, fact, name, words.trim())
    : frame.factWords({ ...fact, words }, 'wiki-value-words');
  if (!figure && button.tagName === 'BUTTON') {
    const text = frame.node('span');
    text.append(...button.childNodes);
    button.append(text);
  }
  if (previous) {
    frame.closeNameIn(previous);
    previous.replaceWith(button);
  } else value.prepend(button);
  if (figure) return;
  const pin = frame.node('span', 'wiki-pin-mark');
  pin.setAttribute('aria-hidden', 'true');
  label.prepend(pin);
}

export function revealWikiFieldFact(frame, list, section, fact) {
  sectionReading(frame, list, section);
  const row = fieldRow(frame, fact);
  list.querySelector(':scope > .wiki-section-fields').prepend(row);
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
  frame.firstTabPreviews?.mount(reading, section);
  return reading;
}

export function appendWikiSectionFacts(frame, list, section, facts, countedAt, retained) {
  const reading = sectionReading(frame, list, section);
  const prose = reading.querySelector('.wiki-section-prose');
  const descriptionId = section === 'About' && frame.aboutLineOnly ? null : frame.page?.description?.fact_id;
  appendWikiSentences(frame, prose, descriptionId ? facts.filter(fact => fact.fact_id !== descriptionId) : facts,
    { readPage: true, openQuestionsLast: Boolean(frame.firstTabPreviews?.isFirstTab(section)) });
  const fields = list.querySelector(':scope > .wiki-section-fields');
  const present = new Set([...fields.children].map(row => row.dataset.factRow));
  let before = retained ?? null;
  for (const fact of facts) {
    if (present.has(fact.fact_id)) {
      if (fact.fact_id === retained?.dataset.factRow) {
        before = null;
        mountQuestion(frame, fact, retained.lastElementChild, 'fields');
      }
      frame.updateFactDiscussion(fact, countedAt);
    } else fields.insertBefore(fieldRow(frame, fact), before);
  }
}

export function resetWikiProse(frame, prose, facts, nextCursor, includePinned = false) {
  const talk = frame.discussions?.active;
  const open = talk?.host.closest(proseThread);
  const present = open && facts.some(fact => (includePinned || !fact.pinned) && fact.fact_id === open.dataset.thread);
  const held = open?.parentElement === prose && (present || nextCursor) ? open : null;
  if (held) {
    held.dataset.held = held.dataset.thread;
    const restoreFocus = frame.doc.activeElement === talk.button;
    if (present) {
      if (restoreFocus) held.dataset.focus = 'true';
    } else {
      // A first-page refresh should leave the active discussion reachable while its fact is on a later page.
      talk.offPageClose ??= frame.button('Close discussion', () => frame.discussions.fold(), 'wiki-control');
      if (!talk.offPageClose.isConnected) talk.host.prepend(talk.offPageClose);
      if (restoreFocus) talk.offPageClose.focus({ preventScroll: true });
    }
  } else if (frame.discussions?.closeIn(prose) === false) return false;
  frame.closeNameIn(prose);
  for (const child of [...prose.children]) if (child !== held) child.remove();
  return true;
}

export function resetWikiSectionFacts(frame, list, section, facts, nextCursor) {
  const reading = list.querySelector(':scope > .wiki-section-reading');
  const fields = list.querySelector(':scope > .wiki-section-fields');
  if (!reading || reading.dataset.section !== section) {
    frame.discussions?.closeIn(list);
    frame.closeNameIn(list);
    list.replaceChildren();
    return null;
  }
  // Add a new preview while the sentences being read are still here to hold their place.
  frame.firstTabPreviews?.mount(reading, section);
  const prose = reading.querySelector('.wiki-section-prose');
  const offers = prose.querySelector('.wiki-inline-offers');
  const focused = frame.doc.activeElement;
  if (offers) {
    list.append(offers);
    if (offers.contains(focused)) focused.focus({ preventScroll: true });
  }
  resetWikiProse(frame, prose, facts, nextCursor);
  const row = frame.discussions?.active?.button.closest('.wiki-field-row');
  const keep = fields.contains(row) && facts.some(fact => factKey(fact) === row.dataset.factKey);
  if (!keep) {
    frame.discussions?.closeIn(fields);
    frame.closeNameIn(fields);
    fields.replaceChildren();
  } else {
    for (const child of [...fields.children]) {
      if (child === row) continue;
      frame.closeNameIn(child);
      child.remove();
    }
  }
  for (const child of [...list.children]) {
    if (child !== reading && child !== fields && !child.matches('.wiki-inline-offers')) child.remove();
  }
  return keep ? row : null;
}

export async function loadWikiPinnedFacts(frame, list, args, read = null, cursor = null, timing) {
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
  const input = { ...args, pinned: true, sources: true, disputed: true, ...(cursor !== null && { cursor }) };
  try {
    const readPage = async at => {
      const page = await (read ? read('knowledge_page', { ...input, ...(at && { cursor: at }) })
        : frame.view('knowledge_page', { ...input, ...(at && { cursor: at }) }, signal, current, undefined, timing));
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
    const opener = frame.card.cardOpener;
    const focus = frame.doc.activeElement;
    let figures = cursor === null ? 0 : values.querySelectorAll('.wiki-pinned-figure').length;
    const rows = items.map(fact => {
      const signature = factKey(fact);
      const existing = shown.get(signature);
      const words = fact.value?.trim() ? fact.value : fact.words;
      const figure = figures < figureLimit && shortValue(words.trim()) && fact.kind !== 'question';
      if (figure) figures += 1;
      if (existing) {
        if (existing.classList.contains('wiki-pinned-figure') !== figure) paintPinnedValue(frame, existing, fact, words, figure);
        return existing;
      }
      const row = frame.node('div', 'wiki-pinned-row');
      row.dataset.factKey = signature;
      row.dataset.factRow = fact.fact_id;
      row.dataset.wikiPictureRow = fact.subject;
      const key = frame.node('dt', 'wiki-field-label knowledge-small-caps');
      const entry = frame.node('dd');
      row.append(key, entry);
      // The thread follows the value and its discussion button without moving the figure cell.
      const value = frame.node('div', 'wiki-pinned-value');
      entry.append(value);
      paintPinnedValue(frame, row, fact, words, figure);
      const discuss = frame.attachFactDiscussion(entry, fact);
      if (discuss) value.append(discuss);
      if (fact.answer || fact.answer_options) row.classList.add('wiki-section-fact');
      return row;
    });
    const figureRows = rows.filter(row => row.classList.contains('wiki-pinned-figure'));
    const valueRows = rows.filter(row => !row.classList.contains('wiki-pinned-figure'));
    if (cursor !== null) {
      const firstValue = values.querySelector('.wiki-pinned-row:not(.wiki-pinned-figure)');
      for (const row of figureRows) values.insertBefore(row, firstValue);
      values.append(...valueRows);
    } else {
      const active = frame.discussions?.active;
      if (active && values.contains(active.host) && !rows.some(row => row.contains(active.host))) {
        frame.discussions.close();
      }
      const kept = new Set(rows);
      for (const child of [...values.children]) {
        if (kept.has(child)) continue;
        frame.closeNameIn(child);
        child.remove();
      }
      let next = values.firstElementChild;
      for (const row of [...figureRows, ...valueRows]) {
        if (row === next) next = next.nextElementSibling;
        else values.insertBefore(row, next);
      }
      frame.restoreFactOpener(values, opener);
      if (values.contains(focus) && frame.doc.activeElement !== focus) focus.focus({ preventScroll: true });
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
    if (read && previous?.isConnected && !previous.disabled &&
        JSON.stringify(panel.nextPage) === JSON.stringify(answer.next_cursor)) return true;
    previous?.remove();
    panel.nextPage = answer.next_cursor;
    if (answer.next_cursor !== null) panel.append(frame.button('More pinned facts',
      () => loadWikiPinnedFacts(frame, list, args, null, answer.next_cursor), 'knowledge-link'));
    return true;
  } catch (error) {
    if (!current()) return;
    if (error.details?.error?.code === 'FORBIDDEN') {
      frame.pageUnavailable();
      return;
    }
    if (!await frame.canPaintWikiList(list, current) || !current()) return;
    if (cursor === null && frame.discussions?.closeIn(values) !== false) {
      frame.closeNameIn(values);
      values.replaceChildren();
    }
    previous?.remove();
    panel.hidden = false;
    panel.append(frame.button('Retry pinned facts', () => loadWikiPinnedFacts(frame, list, args, null, cursor), 'knowledge-link'));
  }
}
