import { outsideMark } from './outside-agent.mjs';
import { coverWithChoices, currentQuestionCover } from './question-state.mjs';
import { prepareCoverVisuals } from './cover-visuals.mjs';
import { foldCoverEvidence } from './cover-evidence-folds.mjs';
import { coverExampleControl } from './cover-example.mjs';
import { drawCoverAsk } from './cover-ask.mjs';
import { drawSettledEntries, refreshSettledCredit, settledParagraphParts } from './cover-settled.mjs';
// A dossier's cover (item 624, docs/dossier-covers.md): first in the folder,
// right under its tab and above its messages, saying where it stands, what
// waits on the outcome's owner (each with the default that holds if they say nothing),
// and its payload, proposed until the owner's own 👍 on the payload's message,
// or their reply to it that the cover names as the word, makes it done, said
// with how it was given.
// Core keeps the cover on the dossier's first message (acts.cover) and works
// out Done; this module only draws what Core holds. A message on its own takes
// no cover: what its cover says shows as small pills under who wrote it.
//
// Its look is web/stack-look.css's, from the page's semantic tokens.
import { refreshControl, coverRequestLine } from './cover-refresh.mjs';
import { answerInConversation, coverAnswers } from './cover-answers.mjs';
import { askReview, choiceControls } from './ask-choice-controls.mjs';
import { askCheckTier, checkDayLimit } from './ask-check-age.mjs';
import { drawChoiceMessage } from './choice-message.mjs';
import { glyph } from './glyphs.mjs';
import { linkNode, writtenLink } from './links.mjs';
import { clock, timeNode } from './times.mjs';
import { composeFormattedWords, firstSentenceEnd, formatNodes, inheritSourceSpan, inlineNodes, literalTextAt, literalWords, markSourceDecoration, parseBlocks, sourcePosition, splitInlineAt, splitInlineSentence, withoutInlineEmphasis } from './message-format.mjs';
import { literalHTMLNodes } from './interactive-html.mjs';
import { fenceOpen } from './fences.mjs';
import { releaseChart } from './release-chart.mjs';
import { coverChoiceSections, coverSectionNodes, coverDisclosure, coverShapeNodes, refreshCoverChoiceSections, refreshCoverItemStages, wrapCoverItemReferences } from './cover-sections.mjs';
import { refreshCoverRowChoices } from './cover-row-choices.mjs';
import { coverCredit, drawCoverLinks } from './cover-links.mjs';
import { sharedLinkAnchor, sharedLinkKey } from './topic-shared-links.mjs';
import { dossierKind } from './dossier-kind.mjs';
import { payloadShipment, pendingPayload } from './dossier-waits.mjs';
import { answerFeedback, waitingAnswered, watchAnswerFeedback } from './answer-feedback.mjs';

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
};
const SECTION_LABELS = { why: 'Why', what: 'What', how: 'How', when: 'When', who: 'Who', where: 'Where', settled: 'Settled', log: 'Log' };
const PHASES = ['Open', 'Working', 'Delivered', 'Accepted'];
const liveWords = done => `Live in Release ${done.release}`;
const phaseWords = (cover, phase) => {
  const payload = cover.payload;
  if (payloadShipment(payload)) return 'Live';
  return payload?.kind === 'release' ? 'Release' : PHASES[phase];
};
const COVER_LEAD_CHARS = 160;
const DECISION_RECENCY_MS = 10 * 60 * 1000;
const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'sentence' }) : null;
let coverActions = null;
export const configureCoverActions = actions => { coverActions = actions; };

function writtenSections(cover) {
  const sections = new Map((cover.sections ?? []).map(section => [section.key, section]));
  return Object.entries(SECTION_LABELS).flatMap(([key, label]) => {
    const section = sections.get(key);
    return section?.text?.trim() ? [{ ...section, label }] : [];
  });
}

export function structuredCover(cover) {
  return Boolean(cover && (cover.birth || cover.hero || cover.sections?.length || cover.owner_name));
}

function firstLine(text, doc) {
  return inlineText(text.trim().split('\n', 1)[0], doc);
}

const inlineText = (words, doc) => inlineNodes(words, { doc }).map(node => node.textContent).join('');
const plainWords = (words, doc) => inlineText(words, doc).replace(/\s+/g, ' ').trim();

function fieldPeek(blocks, doc) {
  const block = blocks.find(item => item.kind !== 'rule');
  if (!block) return { text: '' };
  if (block.kind === 'table') {
    const headers = block.head.cells.map(cell => plainWords(cell, doc)).filter(Boolean).join(', ');
    const count = block.rows.length;
    return { text: [headers, `${count} ${count === 1 ? 'row' : 'rows'}`].filter(Boolean).join(' · ') };
  }
  if (block.kind === 'list') {
    const [first] = block.items;
    if (!first.task) return { text: plainWords(first.words, doc), words: first.words };
    const tasks = block.items.filter(item => item.task);
    const open = tasks.find(item => item.task === 'open');
    const done = tasks.filter(item => item.task === 'done').length;
    const authored = open && plainWords(open.words, doc);
    const prefix = `${done} of ${tasks.length} done` + (authored ? ' · ' : '');
    return { text: prefix + (authored || ''), prefix, words: open?.words };
  }
  if (block.kind === 'quote' && block.blocks) return fieldPeek(block.blocks, doc);
  const text = plainWords(block.words, doc);
  return { text: (sentences?.segment(text)[Symbol.iterator]().next().value?.segment ?? text).trim(), words: block.words };
}

const sectionPeek = (section, doc) => section ? fieldPeek(parseBlocks(section.text), doc).text : '';

function standLead(doc, text) {
  const blocks = parseBlocks(text);
  const opening = blocks[0];
  const words = opening?.kind === 'paragraph' ? inlineText(opening.words, doc) : fieldPeek(blocks, doc).text;
  const lead = words.replace(/[ \t]+\{(?:folded|bars)\}$/u, '');
  return lead.slice(0, firstSentenceEnd(lead) ?? lead.length);
}

function coverLead(doc, cover, sections = writtenSections(cover)) {
  return cover.stands?.trim()
    ? standLead(doc, cover.stands)
    : sectionPeek(sections.find(section => section.key === 'settled'), doc);
}

function leadCut(text) {
  let count = 0, offset = 0, cut;
  for (const char of text) {
    if (++count === COVER_LEAD_CHARS) cut = offset;
    if (count > COVER_LEAD_CHARS) return cut;
    offset += char.length;
  }
  return null;
}

function clippedLead(text) {
  const cut = leadCut(text);
  return cut === null ? text : text.slice(0, cut).trimEnd() + '…';
}

function leadSnippet(doc, className, text) {
  const snippet = element(doc, 'span', className, clippedLead(text));
  return snippet;
}

// Count the entries in the current shapes without turning their words into controls.
function sectionEntryCount(blocks, settled = false) {
  return blocks.reduce((count, block) => {
    if (block.kind === 'list') return count + block.items.length;
    if (block.kind === 'table') return count + block.rows.length;
    if (settled && block.kind === 'paragraph') return count + (settledParagraphParts(block)?.length ?? 1);
    return count + (block.kind === 'heading' ? 0 : 1);
  }, 0);
}

// A folded peek flattens inline markup and whitespace. Locate its visible
// authored prefix in the formatter's text nodes to get the original offsets.
function peekSpan(doc, words, text, body) {
  if (!words || !text) return null;
  const host = element(doc, 'span');
  host.append(...inlineNodes(words, { doc }));
  const shown = host.textContent, startAt = shown.search(/\S/);
  let endAt = 0, read = 0;
  for (const word of shown.matchAll(/\S+/g)) {
    if (read) read++;
    if (read + word[0].length >= text.length) {
      endAt = word.index + text.length - read;
      break;
    }
    read += word[0].length;
  }
  if (startAt < 0 || endAt <= startAt) return null;
  const walker = doc.createTreeWalker(host, 4);
  let start = null, end = null, offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.data.length;
    if (offset <= startAt && startAt < next) start = sourcePosition(node, startAt - offset);
    if (offset < endAt && endAt <= next) { end = sourcePosition(node, endAt - offset, true); break; }
    offset = next;
  }
  return start !== null && end > start && plainWords(body.slice(start, end), doc) === text ? { start, end } : null;
}

function presentation(cover, sections, doc) {
  const writtenNature = cover.birth?.nature?.trim();
  const label = dossierKind(writtenNature);
  const nature = writtenNature?.toLowerCase() === 'research' ? 'research' : label?.toLowerCase() ?? 'other';
  const when = sections.find(section => section.key === 'when');
  let next = null;
  if (nature === 'tracking' && when) {
    const [first] = parseBlocks(when.text);
    if (first?.kind === 'table' && /^(Time|When)$/i.test(first.head.cells[0]?.text.trim())) {
      const row = first.rows.find(row => /^next$/i.test(row.cells[0]?.text.trim()));
      if (row?.cells[1]) next = 'next ' + plainWords(row.cells[1], doc);
    } else next = 'next ' + firstLine(when.text, doc);
  }
  const phase = nature === 'other' || nature === 'tracking' ? null
    : cover.payload?.done || cover.payload?.shipment ? 3 : cover.payload ? 2 : sections.length ? 1 : 0;
  return { label, nature, next, phase };
}

export function coverStatus(doc, cover) {
  const { label, next, phase } = presentation(cover, writtenSections(cover), doc);
  return { label, status: next ?? phaseWords(cover, phase) };
}

function coverHeader(doc, cover, view, context) {
  const header = element(doc, 'div', 'cover-header-content');
  if (view.label) header.append(element(doc, 'span', 'cover-nature', view.label));
  if (view.phase !== null) {
    const status = element(doc, 'span', 'cover-status');
    const bars = element(doc, 'span', 'cover-phase-bars');
    bars.setAttribute('aria-hidden', 'true');
    for (const [index] of PHASES.entries()) {
      const bar = element(doc, 'span');
      bar.dataset.step = index < view.phase ? 'past' : index === view.phase ? 'current' : 'future';
      bars.append(bar);
    }
    status.append(bars, element(doc, 'span', 'cover-phase', phaseWords(cover, view.phase)));
    header.append(status);
  }
  if (view.next) header.append(element(doc, 'span', 'cover-next', view.next));
  const keeper = cover.writer ?? cover.by;
  if (keeper) header.append(element(doc, 'span', 'cover-keeper', context.nameOf(keeper)));
  return header;
}

// The cover a message carries, or null: only a dossier's first message carries one.
export function coverOf(item) {
  return currentQuestionCover(coverWithChoices(item?.acts), item?.topic_id);
}

// Who a cover's line names, as the reader reads it: "you" for the reader.
const whom = (id, { viewer, nameOf }) => (id === viewer ? 'you' : nameOf(id));

function answerWords(done, context) {
  if (done.stale) return [`done · ${whom(done.by, context)} closed the question`];
  const who = done.by === context.viewer ? 'your' : `${context.nameOf(done.by)}'s`;
  if (done.thumb) return [`done · ${who} 👍 on the question`];
  if (!done.option) return [`done · ${who} reply`];
  const option = [...done.option];
  const words = option.length > 32 ? option.slice(0, 32).join('') + '…' : done.option;
  return [`done · ${who} answer`, `“${words}”`];
}

// How the payload got done, in the pill's words: "done · your 👍 at 6:06 AM",
// "done · Ana's word at 9:29 PM"; or "payload proposed" until the owner gives it.
export function doneWords(done, context) {
  if (!done) return 'payload proposed';
  if (done.how === 'release') return liveWords(done);
  if (done.how === 'answer') return answerWords(done, context).join(' ');
  const who = done.by === context.viewer ? 'your' : `${context.nameOf(done.by)}'s`;
  return `done · ${who} ${done.how === 'thumb' ? '👍' : 'word'}`;
}

// The payload's pill: a box while proposed, a tick once done, with how and when.
export function payloadPill(doc, payload, context) {
  const done = payload.done ?? null;
  const shipment = payloadShipment(payload);
  const pill = element(doc, 'span', 'row-pill pill-payload');
  pill.dataset.state = done || shipment ? 'done' : 'proposed';
  if (shipment || payload.kind === 'release') {
    const text = shipment ? liveWords(shipment) : 'Release';
    if (shipment) pill.append(glyph('kept', doc, 15));
    pill.append(element(doc, 'span', 'pill-words', text));
    return pill;
  }
  if (context.ownerName && done?.how !== 'answer') {
    pill.classList.add('cover-acceptance');
    const name = done ? context.acceptedByName ?? context.ownerName : context.ownerName;
    const words = element(doc, 'span', 'pill-words', done ? `${name} accepted` : `Waiting on ${name}'s ok`);
    if (done) pill.append(glyph('kept', doc, 15));
    pill.append(words);
    return pill;
  }
  const words = element(doc, 'span', 'pill-words', doneWords(done, context));
  if (done && Number.isSafeInteger(done.at_ms)) words.append(' at ', timeNode(done.at_ms, doc));
  pill.append(glyph(done ? 'kept' : 'payload', doc, 15), words);
  return pill;
}

export function coverPreview(doc, cover, context, { leadOnly = false } = {}) {
  const sections = writtenSections(cover);
  const summary = coverLead(doc, cover, sections);
  if (leadOnly) return summary ? leadSnippet(doc, 'stack-cover-lead', summary) : null;
  const { label, next, phase } = presentation(cover, sections, doc);
  const preview = element(doc, 'span', 'stack-cover-preview');
  if (label) preview.append(element(doc, 'span', 'cover-nature', label));
  const lead = summary || sectionPeek(sections[0], doc) || firstLine(cover.payload?.text ?? '', doc);
  if (lead) preview.append(leadSnippet(doc, 'stack-cover-lead', lead));
  if (payloadShipment(cover.payload) || (pendingPayload(cover.payload) && cover.owner_name)) {
    preview.append(payloadPill(doc, cover.payload, { ...context, ownerName: cover.owner_name }));
  } else if (next || phase !== null) {
    preview.append(element(doc, 'span', 'stack-cover-status', next ?? phaseWords(cover, phase)));
  }
  return preview;
}

// A wait keeps the message it came from. Older/source-free waits open the
// actual dossier root, including when only a reply is loaded as its tab.
function waitLink(doc, words, wait, context) {
  const message = wait?.message_id ?? wait?.ask_id ?? context.rootId;
  return message ? linkNode(doc, words, { route: { kind: 'topic', id: context.topicId, message }, written: true })
    : element(doc, 'span', '', words);
}

function metWaitPill(doc, context, wait, count = 1) {
  const pill = context.readOnly ? element(doc, 'span') : waitLink(doc, '', wait, context);
  pill.className = 'row-pill cover-wait-met';
  pill.dataset.state = 'done';
  pill.append(glyph('kept', doc, 15), element(doc, 'span', 'pill-words', count === 1 ? 'Met' : `${count} met`));
  return pill;
}

function waitsLabel(doc, owner, wait, context) {
  if (wait.met === true) return metWaitPill(doc, context, wait);
  const mine = owner === context.viewer;
  const words = mine ? 'Waits on you' : `Waits on ${context.nameOf(owner)}`;
  const label = context.readOnly ? element(doc, 'span', '', words) : waitLink(doc, words, wait, context);
  label.className = mine ? 'topic-state mine asks-you' : 'topic-state';
  return label;
}

function refreshSectionTime(row, next) {
  const current = row.querySelector('.cover-section-written');
  const incoming = next.querySelector('.cover-section-written');
  if (current?.dataset.ms === incoming?.dataset.ms) return;
  current?.remove();
  if (incoming) row.children[0].children[0].append(incoming);
}

function refreshWaitState(row, next) {
  for (const key of ['dossierAsk', 'askSeq', 'askRevision', 'waitRecorded', 'questionSource']) {
    if (next.dataset[key] !== undefined) row.dataset[key] = next.dataset[key];
    else delete row.dataset[key];
  }
  if (next.dataset.waitMet === undefined || next.dataset.waitMet === row.dataset.waitMet) return;
  row.dataset.waitMet = next.dataset.waitMet;
  const label = row.children[0], current = next.children[0];
  label.className = current.className;
  if (current.dataset.state) label.dataset.state = current.dataset.state;
  else delete label.dataset.state;
  label.replaceChildren(...current.childNodes);
}

const systemWaitReasons = new Set([
  'No choices or default were supplied; waiting for your response.',
  'No choices were supplied; waiting for your response.',
  'The topic started waiting for your reply.',
]);

const writtenWaitReason = reason => reason && !systemWaitReasons.has(reason.trim()) ? reason : null;

function defaultLabel(wait, { viewer, owner, nameOf }) {
  if (!wait.ask_id) return 'Default';
  const actor = wait.actor_id ?? owner;
  if (viewer && actor === viewer) return "If you don't answer";
  const name = actor && nameOf?.(actor);
  return name ? `If ${name} doesn't answer` : 'If nobody answers';
}

const optionWords = options => options.length ? `Options: ${options.join(' | ')}` : 'No choices';

// The written details beside a cover's question and in its hover summary.
export function waitWords(wait, context = {}) {
  const reason = writtenWaitReason(wait.reason);
  if (!wait.options?.length && wait.default == null) {
    const actor = wait.actor_id ?? context.owner;
    return reason ??
      (context.viewer && actor === context.viewer ? 'Waiting for your answer.' : 'Waiting for an answer.');
  }
  const details = [];
  if ('options' in wait) details.push(optionWords(wait.options));
  details.push(wait.default == null ? 'No default promised' : `${defaultLabel(wait, context)}: ${wait.default}.`);
  if (reason) details.push(reason);
  return details.join(' · ');
}

const leadingBlankLines = /^(?:[^\S\r\n]*\r?\n)+/;
const leadingQuotesAndBlanks = /^(?:(?: {0,3}>[^\r\n]*|[^\S\r\n]*)\r?\n)+/;

function askCardContext(context, question) {
  const prefix = leadingQuotesAndBlanks.exec(context.body)?.[0] ?? '';
  const source = context.body.slice(prefix.length);
  const firstBreak = source.indexOf('\n');
  const opening = firstBreak < 0 ? source : source.slice(0, firstBreak);
  // A question derived from the first line can itself be the fence opener.
  if (opening.trim() !== question.trim() || fenceOpen(opening.trimEnd())) return context;
  // Keep any leading quote, including its original Markdown and the break
  // before later context, while the question is shown in the heading.
  const rest = firstBreak < 0 ? '' : source.slice(firstBreak);
  const body = prefix.trim() ? prefix + rest : rest.replace(leadingBlankLines, '');
  return body.trim() || context.truncated ? { ...context, body } : null;
}

function revisionLine(doc, cover, context) {
  if (!cover.by || !Number.isSafeInteger(cover.at_ms)) return null;
  const line = element(doc, 'span', 'cover-revision-line');
  line.append(`${context.nameOf(cover.by)} refreshed the cover · `, timeNode(cover.at_ms, doc));
  return line;
}

function coverFooter(doc, cover, context, previous) {
  const footer = previous ?? (() => {
    const row = element(doc, 'div', 'cover-footer');
    const links = element(doc, 'div', 'cover-footer-links');
    const title = element(doc, 'span', '', 'How this card works');
    const { section, body } = coverDisclosure(title, {
      ...context, doc, sectionId: JSON.stringify(['cover-help']), initiallyOpen: false,
    });
    section.classList.add('cover-help');
    const keeper = element(doc, 'p');
    body.append(
      keeper,
      element(doc, 'p', '', 'Ask the writer to refresh the cover when the status, open asks, or payload changes.'),
      element(doc, 'p', '', 'Edits revise a message in place. Refresh the cover separately if its summary needs to change.'),
      element(doc, 'p', '', 'The outcome owner accepts the payload with a 👍 on its message or a reply to it that the writer records as acceptance.'),
      element(doc, 'p', 'cover-help-prompt', 'Maintenance prompt'),
      element(doc, 'p', '', 'No prompt has been added.'),
    );
    const meta = element(doc, 'div', 'cover-footer-meta');
    links.append(section);
    row.append(links, meta);
    return { row, links, keeper, meta, revision: null, revisionKey: null, refresh: null, refreshKey: null };
  })();
  const keeper = cover.writer ?? cover.by;
  const keeperWords = !keeper ? 'The cover writer keeps this card current.'
    : keeper === context.viewer ? 'You keep this card current.'
    : `${context.nameOf(keeper)} keeps this card current.`;
  if (footer.keeper.textContent !== keeperWords) footer.keeper.textContent = keeperWords;
  const revisionKey = JSON.stringify([cover.by, cover.at_ms, cover.by && context.nameOf(cover.by)]);
  if (footer.revisionKey !== revisionKey) {
    footer.revision?.remove();
    footer.revision = revisionLine(doc, cover, context);
    if (footer.revision) footer.meta.insertBefore(footer.revision, footer.refresh);
    footer.revisionKey = revisionKey;
  }
  const refreshKey = coverKey(cover, context);
  if (footer.refreshKey !== refreshKey) {
    footer.refresh?.remove();
    footer.refresh = refreshControl(doc, cover, context);
    if (footer.refresh) footer.meta.append(footer.refresh);
    footer.refreshKey = refreshKey;
  }
  const useExample = context.viewer && context.viewer === cover.owner && context.rootId && coverActions?.useExample;
  if (useExample && !footer.example) {
    footer.example = coverExampleControl(doc, context, useExample);
    footer.links.append(footer.example);
  } else if (!useExample && footer.example) {
    footer.example.remove();
    footer.example = null;
  }
  return footer;
}

const sheetRows = new WeakMap();

// A cover may already know the wait is met while its pressed control is held
// for the saved mark. Repaint that cover when the hold ends.
export function refreshAnswerCover(origin) {
  const sheet = origin?.closest('.dossier-cover');
  sheetRows.get(sheet)?.waitState.refresh();
}
const peekQuotes = new WeakMap();
const coverWaitPositions = new WeakMap();
const coverFoldParts = new WeakMap();
const coverFoldObservers = new WeakMap();
let coverFoldSerial = 0;
export const copyOfCover = sheet => sheetRows.get(sheet)?.copy;
export const coverPeekSpan = words => peekQuotes.get(words);
export function coverQuoteSource(words) {
  const part = words?.dataset.coverQuotePart ?? words?.dataset.coverPeekPart;
  const ref = part && sheetRows.get(words.closest('.dossier-cover'))?.quote;
  return ref ? { ...ref, part } : null;
}

function decisionWords({ text, answer }) {
  return `${text} → ${answer.option}`;
}

function coverAskQuote(cover, sections, source) {
  if (!source) return null;
  const fields = [
    ['stands', 'Where it stands', cover.stands],
    ...sections.map(({ key, label, text }) => [`section.${key}`, label, text]),
    ['payload', 'Payload', cover.payload?.text],
    ['done_when', 'Done when', cover.birth?.done_when],
    ...(cover.waiting ?? []).map(({ text }, index) => [`wait.${cover.quote_wait_indices?.[index] ?? index}`, 'Waiting', text]),
  ];
  for (const [part, section, words] of fields) {
    const line = /\S[^\r\n]*/.exec(words ?? '');
    if (!line) continue;
    const excerpt = Array.from(line[0].trimEnd()).slice(0, 160).join('');
    const start = Array.from(words.slice(0, line.index)).length;
    return { source: { ...source, part }, excerpt, section, start, end: start + Array.from(excerpt).length };
  }
  return null;
}

function coverCopyWords(cover, context) {
  const payload = cover.payload;
  const delivery = payload && `Payload: ${payload.text}${payload.link ? ` <${payload.link}>` : ''}`;
  const structured = structuredCover(cover);
  const parts = [cover.stands];
  if (structured) {
    parts.unshift(delivery);
    for (const { label, text } of writtenSections(cover)) parts.push(`${label}\n${text}`);
  }
  for (const wait of cover.waiting ?? []) {
    const label = wait.met === true ? 'Met' : `Waits on ${context.nameOf(wait.actor_id ?? cover.owner)}`;
    parts.push(`${label}: ${wait.text}${wait.default == null ? '' : ` (default: ${wait.default})`}`);
  }
  if (!structured) parts.push(delivery);
  return parts.filter(Boolean).join('\n\n');
}
function linkedItems(doc, items, context, previous) {
  if (!items?.length) return null;
  const group = previous ?? (() => {
    const label = element(doc, 'span', 'cover-items-count');
    const disclosure = coverDisclosure(label, { doc, ...context, sectionId: JSON.stringify(['linked-items']), initiallyOpen: false });
    disclosure.section.classList.add('cover-linked-items');
    const row = element(doc, 'div', 'cover-line cover-items'); row.append(disclosure.section);
    return { ...disclosure, row, label, rows: new Map() };
  })();
  const states = new Map(), occurrences = new Map(), desired = new Map();
  for (const item of items) {
    const state = String(item.state ?? '').split(' · ')[0].trim().toLowerCase() || 'unknown';
    states.set(state, (states.get(state) ?? 0) + 1);
    const identity = JSON.stringify([item.workspace_id, item.number]);
    const occurrence = occurrences.get(identity) ?? 0; occurrences.set(identity, occurrence + 1);
    const key = JSON.stringify([identity, occurrence]);
    const record = group.rows.get(key) ?? { node: element(doc, 'div', 'cover-line cover-item'), item: null };
    if (!record.item) record.node.append(itemRow(doc, item));
    else {
      if (record.item.title !== item.title) record.node.querySelector('a').textContent = item.title;
      if (record.item.state !== item.state) record.node.querySelector('.cover-item-state').textContent = item.state;
    }
    desired.set(key, { node: record.node, item: { title: item.title, state: item.state } });
  }
  let removedFocus = false;
  for (const [key, record] of group.rows) if (!desired.has(key)) {
    removedFocus ||= Boolean(record.node.contains?.(doc.activeElement)); record.node.remove();
  }
  let index = 0;
  for (const { node } of desired.values()) {
    const next = group.body.children[index++] ?? null;
    if (node !== next) group.body.insertBefore(node, next);
  }
  group.rows = desired;
  const words = `${items.length} ${items.length === 1 ? 'item' : 'items'}: ${[...states].map(([state, count]) => `${count} ${state}`).join(', ')}`;
  if (group.label.textContent !== words) group.label.textContent = words;
  if (removedFocus) group.summary.focus({ preventScroll: true });
  return group;
}
function plainStands(doc, words, text, first, readerWait, quote, literal) {
  const opening = text.slice(0, first?.end ?? text.length);
  const splitAtWait = readerWait && opening.length < text.length;
  const boundary = firstSentenceEnd(opening) ?? opening.length;
  if (boundary === text.length && leadCut(text) === null) {
    if (quote) words.append(literal(doc, text, 0));
    else words.textContent = text;
    coverFoldParts.set(words, [words]);
    return;
  }
  const heading = element(doc, 'span');
  heading.dataset.coverStandsTitle = '';
  heading.append(literal(doc, text.slice(0, boundary), 0));
  words.append(heading);

  const body = (start, end) => {
    if (start === end) return null;
    const node = element(doc, 'span', 'cover-stands-body');
    const fragment = text.slice(start, end);
    const separator = /^\s+/.exec(fragment)?.[0] ?? '';
    if (/[\r\n]/.test(separator)) {
      // The new block supplies the line break. Keep the authored separator
      // in the source map without spending a visible line of the body on it.
      const gap = element(doc, 'span');
      gap.hidden = true;
      gap.append(literal(doc, separator, start));
      node.append(gap, literal(doc, fragment.slice(separator.length), start + separator.length));
    } else node.append(literal(doc, fragment, start));
    words.append(node);
    return node;
  };
  if (splitAtWait) {
    const leadingBody = body(boundary, opening.length);
    coverWaitPositions.set(words, { parent: words, after: leadingBody ?? heading });
    const trailingBody = body(opening.length, text.length);
    coverFoldParts.set(words, leadingBody ? [heading, leadingBody, trailingBody] : [heading, trailingBody]);
  } else coverFoldParts.set(words, [heading, body(boundary, text.length)]);
}

function formattedStands(doc, words, host, paragraphs, readerWait, foldFollowing) {
  const [opening, ...following] = host.children;
  const [heading, remainder] = splitInlineSentence(doc, [...(opening.childNodes ?? opening.children)], { splitLinks: true });
  opening.replaceChildren(...heading);
  opening.dataset.coverStandsTitle = '';
  const bodyRow = (nodes, next) => {
    if (!nodes.length) return null;
    const body = element(doc, 'span', 'cover-stands-body');
    body.append(...nodes);
    host.insertBefore(body, next);
    return body;
  };
  if (paragraphs && !readerWait) {
    const body = bodyRow([...remainder, ...following], null);
    coverFoldParts.set(words, body ? [opening, body] : [opening]);
    return;
  }
  const body = bodyRow(remainder, following[0] ?? null);
  coverWaitPositions.set(words, { parent: host, after: body ?? opening });
  const sectionAt = following.findIndex(node => node.classList.contains('cover-section'));
  const tail = foldFollowing && bodyRow(sectionAt < 0 ? following : following.slice(0, sectionAt),
    following[sectionAt] ?? null);
  if (tail && !paragraphs) tail.dataset.coverStructuredTail = '';
  coverFoldParts.set(words, [opening, body ?? tail, body && tail].filter(Boolean));
}

function capStandsTitle(doc, heading) {
  const full = heading.textContent;
  const cut = leadCut(full);
  if (cut === null) return false;
  const [lead, tail] = splitInlineAt(doc, [...heading.childNodes], cut, { keepLinkInTail: true, splitLinks: true });
  const continuation = element(doc, 'span', 'cover-title-continuation');
  const onlyLink = !lead.some(node => node.textContent.trim());
  const ellipsis = markSourceDecoration(element(doc, 'span', 'cover-title-ellipsis',
    onlyLink ? clippedLead(full) : '…'));
  if (!onlyLink) ellipsis.setAttribute('aria-hidden', 'true');
  continuation.append(...tail);
  heading.replaceChildren(...lead, ellipsis, continuation);
  return true;
}

function addStandsFold(doc, row, words, fallback) {
  const parts = coverFoldParts.get(words) ?? [];
  const longFallback = Boolean(fallback && leadCut(fallback) !== null);
  const foldFallback = Boolean(fallback && (longFallback || words.children[0]?.classList.contains('md-list')) &&
    !words.querySelector('.dev-release-charts'));
  if (!parts.length && !foldFallback) return;
  const clipped = foldFallback ? longFallback : capStandsTitle(doc, parts[0]);
  const structured = parts.some(part => part?.dataset?.coverStructuredTail !== undefined);
  const hasDetails = clipped || foldFallback || structured;
  const view = doc.defaultView;
  if (!hasDetails && (!view?.ResizeObserver || !view.requestAnimationFrame)) return;
  if (foldFallback) coverWaitPositions.delete(words);
  row.toggleAttribute('data-cover-long-lead', clipped);
  row.toggleAttribute('data-cover-fallback-lead', foldFallback);
  row.toggleAttribute('data-cover-structured-tail', structured);
  row.dataset.coverFold = '';
  const button = element(doc, 'button', 'cover-stands-more', 'more ›');
  words.id = `cover-stands-${++coverFoldSerial}`;
  button.hidden = !hasDetails;
  button.type = 'button';
  button.setAttribute('aria-controls', words.id);
  button.setAttribute('aria-expanded', 'false');
  const update = () => {
    const linesIn = part => Math.round(part.scrollHeight / parseFloat(view.getComputedStyle(part).lineHeight));
    const [, body, tail] = parts;
    const bodyLines = body ? linesIn(body) : 0;
    const tailRoom = Math.max(0, 3 - bodyLines);
    if (tail) {
      tail.style.setProperty('--cover-lines', String(tailRoom || 1));
      tail.toggleAttribute('data-cover-tail-hidden', !tailRoom);
    }
    button.hidden = !hasDetails && bodyLines <= 3 &&
      (!tail || (tailRoom > 0 && linesIn(tail) <= tailRoom));
  };
  button.onclick = event => {
    event.stopPropagation();
    const expanded = row.toggleAttribute('data-cover-expanded');
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? 'less ‹' : 'more ›';
  };
  button.onkeydown = event => event.stopPropagation();
  row.append(button);
  if (!foldFallback && view?.ResizeObserver && view.requestAnimationFrame) observeCoverFold(doc, words, row, update);
}

function observeCoverFold(doc, target, row, update) {
  const view = doc.defaultView;
  let observer = coverFoldObservers.get(doc);
  if (!observer) {
    const updates = new WeakMap();
    const resize = new view.ResizeObserver(entries => {
      for (const { target } of entries) {
        if (target.isConnected) updates.get(target)?.();
        else resize.unobserve(target);
      }
    });
    observer = (target, update) => { updates.set(target, update); resize.observe(target); };
    coverFoldObservers.set(doc, observer);
  }
  view.requestAnimationFrame(() => { if (row.isConnected) observer(target, update); });
}

function addWaitFold(doc, row, words) {
  const view = doc.defaultView;
  if (!view?.ResizeObserver || !view.requestAnimationFrame) return;
  const text = words.textContent;
  const ending = /\?["'”’»›)\]}]*$/u;
  let boundary = 0;
  if (sentences) {
    for (const { segment, index } of sentences.segment(text)) {
      if (ending.test(segment.trimEnd())) boundary = index;
    }
  } else {
    let start = 0;
    for (let end; (end = firstSentenceEnd(text.slice(start))) !== null; start += end) {
      if (ending.test(text.slice(start, start + end))) boundary = start;
    }
  }
  if (!boundary) return;
  const [lead, question] = splitInlineAt(doc, [...words.childNodes], boundary, { keepLinkInTail: true });
  if (!question.length) return;
  const context = element(doc, 'span', 'cover-wait-lead');
  const prompt = element(doc, 'span', 'cover-wait-question');
  context.append(...lead);
  prompt.append(...question);
  words.replaceChildren(context, prompt);

  const button = element(doc, 'button', 'cover-stands-more cover-wait-more', 'More context');
  context.id = `cover-wait-lead-${++coverFoldSerial}`;
  button.hidden = true;
  button.type = 'button';
  button.setAttribute('aria-controls', context.id);
  button.setAttribute('aria-expanded', 'false');
  button.onclick = event => {
    event.stopPropagation();
    const open = context.toggleAttribute('data-expanded');
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Less context' : 'More context';
  };
  button.onkeydown = event => event.stopPropagation();
  row.append(button);
  observeCoverFold(doc, context, row, () => view.requestAnimationFrame(() => {
    if (!context.isConnected) return;
    const lineHeight = parseFloat(view.getComputedStyle(context).lineHeight);
    const hidden = context.scrollHeight <= 4 * lineHeight + 1;
    if (button.hidden !== hidden) button.hidden = hidden;
  }));
}

// Render the Markdown between chart fences with its original source offsets.
function coverStands(doc, text, cover, context, quote, readerWait) {
  const words = element(doc, 'span', 'cover-words cover-stands');
  const fragments = new Map();
  const literal = (doc, text, offset) => {
    const node = quote ? literalTextAt(doc, text, offset) : doc.createTextNode(text);
    fragments.set(node, { text, offset });
    return node;
  };
  const nodes = literalHTMLNodes(text, doc,
    (source, doc, offset) => releaseChart(source, doc, quote && !context.readOnly ? offset : null, cover.chart_asks), literal);
  const hasChart = nodes.some(node => node.classList?.contains('dev-release-charts'));
  const hasFence = hasChart || nodes.some(node => !fragments.has(node));
  const parts = [];
  for (const node of nodes) {
    const fragment = fragments.get(node);
    if (!fragment) {
      words.append(node);
      continue;
    }
    const inline = inlineNodes(fragment.text, { doc });
    const blocks = parseBlocks(fragment.text);
    const plain = inline.every(node => node.nodeType === 3) &&
      inline.map(node => node.textContent).join('') === fragment.text &&
      blocks.every(block => block.kind === 'paragraph');
    if (plain && !hasFence) {
      plainStands(doc, words, text, blocks[0], readerWait, quote, literal);
      continue;
    }
    if ((plain && !(hasChart && nodes[0] === node && blocks[0]?.kind === 'paragraph')) || (hasFence && !hasChart)) {
      // Keep prose around sandboxed HTML literal. Only ordinary fences in
      // that prose use the code renderer, mapped back to the full Stands.
      const first = nodes[0] === node && blocks[0]?.kind === 'paragraph' ? blocks[0] : null;
      let at = first?.end ?? 0;
      if (first) {
        const opening = literal(doc, fragment.text.slice(0, first.end), fragment.offset);
        words.append(opening);
        coverWaitPositions.set(words, { parent: words, after: opening });
      }
      for (const block of blocks) {
        if (!block.fenced) continue;
        if (at < block.start) words.append(literal(doc, fragment.text.slice(at, block.start), fragment.offset + at));
        const [fence] = formatNodes(fragment.text.slice(block.start, block.end), { doc, copyFences: true });
        words.append(fence);
        parts.push({ node: fence, offset: fragment.offset + block.start, end: fragment.offset + block.end });
        at = block.end;
      }
      if (!at) words.append(node);
      else if (at < fragment.text.length) words.append(literal(doc, fragment.text.slice(at), fragment.offset + at));
      continue;
    }
    words.classList.add('formatted');
    const host = hasChart ? element(doc, 'span', 'cover-chart-words') : words;
    host.append(...coverSectionNodes(fragment.text, { doc, ...context }));
    const paragraphs = !hasChart && blocks.every(block => block.kind === 'paragraph');
    if (host.children[0]?.classList.contains('md-p') && nodes[0] === node) {
      formattedStands(doc, words, host, paragraphs, readerWait, !hasFence);
    }
    wrapCoverItemReferences(doc, host);
    if (hasChart) {
      words.append(host);
      parts.push({ node: host, offset: fragment.offset, end: fragment.offset + fragment.text.length });
    }
  }
  if (!coverWaitPositions.has(words) && (hasFence || words.classList.contains('formatted'))) {
    const first = words.children[0];
    const chartFragment = first?.classList.contains('cover-chart-words') ? first : null;
    const paragraph = chartFragment ? chartFragment.children[0] : first;
    coverWaitPositions.set(words, paragraph?.classList.contains('md-p')
      ? { parent: chartFragment ?? words, after: paragraph }
      : { parent: words, after: null });
  }
  if (quote) {
    words.dataset.coverQuotePart = 'stands';
    composeFormattedWords(words, text, cover.revision, parts);
  }
  return words;
}

const WAIT_RECEIPT_MS = 3000;

function waitByline(doc, row, source, verb, cover, ctx) {
  const bar = element(doc, 'span', 'cover-wait-byline');
  const author = source.author_id ?? cover.writer ?? cover.by;
  const provenance = source.outside === true ? source : author && coverActions?.outsidePerson?.(author);
  const tag = provenance?.outside !== true && author && coverActions?.colorOf?.(author);
  if (tag) row.classList.add('cover-wait-tagged', 'agent-' + tag);
  if (author) bar.append(element(doc, 'span', 'cover-wait-author', whom(author, ctx)));
  const outside = outsideMark(doc, provenance);
  if (outside) bar.append(outside);
  const target = source.message_id ?? source.ask_id ?? ctx.rootId;
  const lead = ctx.readOnly || !target ? element(doc, 'span', '', verb)
    : waitLink(doc, verb, source, ctx);
  lead.classList.add('cover-wait-source');
  bar.append(lead);
  const sent = source.sent_ms ?? cover.at_ms;
  if (Number.isSafeInteger(sent)) bar.append(timeNode(sent, doc));
  bar.dataset.credit = JSON.stringify([author, tag, verb, target, sent, outside?.textContent]);
  return markSourceDecoration(bar);
}

function replyToWait(doc, message, ctx, words) {
  const link = answerInConversation(doc, ctx.topicId, message, words);
  link.classList.add('ask-choice-chip', 'cover-wait-reply');
  if (!ctx.readOnly && coverActions?.reply) link.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !coverActions.canReply(ctx.topicId)) return;
    event.preventDefault();
    event.stopPropagation();
    coverActions.reply(message, ctx.topicId, link);
  };
  return link;
}

function paintReaderWaits(doc, sheet, area, readerWaits, receipts) {
  const ordered = [...receipts.values(), ...readerWaits.filter(wait => !receipts.has(wait.sourceId))]
    .sort((a, b) => (a.sent - b.sent) || (a.seq - b.seq));
  if (!ordered.length) {
    area?.remove();
    return null;
  }
  if (!area) {
    const title = element(doc, 'span', 'cover-wait-block-title');
    title.tabIndex = -1;
    const header = element(doc, 'span', 'cover-wait-block-header');
    header.append(title, element(doc, 'span', 'cover-wait-block-order', 'oldest first'));
    area = markSourceDecoration(element(doc, 'span', 'cover-line cover-reader-waits'));
    area.append(header);
  }
  const title = area.children[0].children[0];
  const notice = 'Waits on you · ' + ordered.length;
  if (title.textContent !== notice) title.textContent = notice;
  const contents = new Set(ordered.map(wait => wait.node));
  for (const node of Array.from(area.children).slice(1)) if (!contents.has(node)) node.remove();
  for (const [index, { node }] of ordered.entries()) {
    const at = area.children[index + 1] ?? null;
    if (at !== node) area.insertBefore(node, at);
  }
  const stands = sheet.querySelector('.cover-stands');
  const placement = coverWaitPositions.get(stands);
  const heading = sheet.querySelector('.cover-heading') ?? sheet.querySelector('.cover-header');
  const parent = placement?.parent ?? sheet;
  const after = placement?.after ?? (placement ? null : heading);
  const children = Array.from(parent.childNodes ?? parent.children);
  const next = children[after ? children.indexOf(after) + 1 : 0] ?? null;
  if (placement) area.classList.remove('cover-line');
  else area.classList.add('cover-line');
  if (area !== next) parent.insertBefore(area, next);
  return area;
}

function commitWait(doc, state, source, focusWithin) {
  const active = doc.activeElement;
  const focused = focusWithin.contains?.(active);
  return (words, replyId = null, atMs = null) => {
    if (!state.sheet?.isConnected) return;
    const returnFocus = focused && (doc.activeElement === active ||
      (doc.activeElement === doc.body && (active.disabled || !active.isConnected)));
    if (state.receipts.has(source.sourceId)) return;
    const node = element(doc, 'span', 'cover-reader-wait cover-wait-receipt');
    if (atMs === null) node.textContent = `✓ ${words} · You · just now`;
    else {
      const label = element(doc, 'span', '', `✓ ${words} · `);
      label.append(timeNode(atMs, doc));
      node.append(label);
    }
    node.setAttribute('role', 'status');
    state.receipts.set(source.sourceId, { ...source, node });
    state.settled.set(source.sourceId, source.revision);
    state.refresh();
    if (returnFocus) state.area?.children[0].children[0].focus?.({ preventScroll: true });
    clock.setTimeout(() => {
      state.receipts.delete(source.sourceId);
      if (replyId) state.decisionsToOpen.add(replyId);
      const title = state.area?.children[0].children[0];
      const focusWasInBlock = title && doc.activeElement === title;
      state.refresh();
      if (focusWasInBlock && !state.area) {
        const target = state.sheet.querySelector('.cover-decided summary') ??
          state.sheet.querySelector('.cover-heading') ?? state.sheet;
        if (!target.matches?.('summary')) target.tabIndex = -1;
        target.focus?.({ preventScroll: true });
      }
    }, WAIT_RECEIPT_MS);
  };
}

function drawDecided(doc, row, decisions, ctx) {
  const title = element(doc, 'span', 'cover-section-label', 'Decided');
  const { section, summary, body } = coverDisclosure(title, {
    ...ctx, doc, sectionId: JSON.stringify(['decided']), initiallyOpen: false,
  });
  section.classList.add('cover-structured-section', 'cover-decided');
  const count = element(doc, 'span', 'cover-decision-count', String(decisions.length));
  count.setAttribute('aria-label', `${decisions.length} ${decisions.length === 1 ? 'decision' : 'decisions'}`);
  const latest = decisions[0].answer;
  const peek = element(doc, 'span', 'cover-section-peek');
  const option = element(doc, 'span', 'cover-decision-clip', latest.option);
  peek.append('·', option, '·', timeNode(latest.at_ms, doc));
  summary.append(count, peek);
  for (const choice of decisions) {
    const { text, answer } = choice;
    const decision = element(doc, 'div', 'cover-decision-row');
    const words = element(doc, 'span', 'cover-decision-words');
    const question = element(doc, 'span', 'cover-decision-question cover-decision-clip');
    const arrow = element(doc, 'span', 'cover-decision-arrow');
    const chosen = element(doc, 'span', 'cover-decision-option cover-decision-clip');
    question.append(literalTextAt(doc, text, 0));
    arrow.append(literalTextAt(doc, ' → ', text.length));
    chosen.append(literalTextAt(doc, answer.option, text.length + 3));
    words.append(question, arrow, chosen);
    const credit = element(doc, 'span', 'cover-decision-credit');
    credit.append(element(doc, 'span', 'cover-decision-clip', whom(answer.actor_id, ctx)),
      timeNode(answer.at_ms, doc));
    decision.append(words, credit);
    body.append(decision);
  }
  row.append(section);
}

// A retained row can be the browser's scroll anchor while earlier rows
// change height. Preserve the active sheet's own offset across both paints.
function coverScrollTop(sheet) {
  return sheet.classList.contains('scroll-in-place') ? sheet.scrollTop : null;
}
function restoreCoverScroll(sheet, top) {
  if (top != null && sheet.scrollTop !== top) sheet.scrollTop = top;
}

// A background link snapshot only repaints the exposed cover rows. In
// particular it never performs a second first-card feed arrangement.
export function paintSharedCoverLinks(doc, options) {
  for (const sheet of doc.querySelectorAll('.dossier-cover')) {
    const kept = sheetRows.get(sheet);
    if (!kept) continue;
    const { context, cover, rows } = kept;
    const items = sharedLinks(cover, context);
    let row = [...rows.keys()].find(node => node.classList.contains('cover-links'));
    if (!items.length && !row) continue;
    const top = coverScrollTop(sheet);
    if (!items.length) {
      rows.delete(row);
      row.remove();
    } else if (!row) {
      row = element(doc, 'div', 'cover-line cover-links');
      rows.set(row, JSON.stringify(['cover-links', true]));
      const previous = sheet.querySelector(':scope > .cover-payload')
        ?? sheet.querySelector(':scope > .cover-hero')
        ?? sheet.querySelector(':scope > .cover-header')
        ?? sheet.querySelector(':scope > .cover-reader-waits')
        ?? sheet.querySelector(':scope > .cover-heading');
      if (previous) previous.after(row);
      else sheet.prepend(row);
    }
    if (items.length) drawCoverLinks(doc, row, items, context, options);
    restoreCoverScroll(sheet, top);
  }
}

// The same picture may have been attached again under a different media ID.
export function sameCoverPicture(image, other) {
  return Boolean(image && other && (image.id === other.id || image.sha256 && image.sha256 === other.sha256));
}

export function coverSheet(doc, cover, context, previous = null) {
  cover = currentQuestionCover(cover, context.topicId);
  const ctx = { ...context, rootId: cover.root_id ?? context.rootId, owner: cover.owner,
    ownerName: cover.owner_name, acceptedByName: cover.accepted_by_name };
  const sheet = element(doc, 'div', 'dossier-cover');
  const copy = () => coverCopyWords(cover, ctx);
  const quote = typeof doc.getSelection === 'function' && ctx.rootId && Number.isSafeInteger(cover.revision) && cover.revision > 0
    ? { kind: 'cover', id: ctx.rootId, revision: cover.revision } : null;
  if (quote) sheet.dataset.coverQuoteRevision = String(quote.revision);
  const quotable = (words, part, body) => {
    if (quote) {
      words.dataset.coverQuotePart = part;
      composeFormattedWords(words, body, cover.revision, []);
    }
    return words;
  };
  sheet.setAttribute('role', 'note'); sheet.setAttribute('aria-label', 'Dossier cover');
  const rows = new Map(), scope = JSON.stringify([ctx.viewer, ctx.topicId, ctx.rootId, ctx.readOnly, ctx.privateRoot]);
  const kept = sheetRows.get(previous), sameScope = kept?.scope === scope;
  const scrollTop = sameScope ? coverScrollTop(previous) : null;
  const preferred = new Map();
  const waitState = sameScope ? kept.waitState
    : { receipts: new Map(), settled: new Map(), decisionsToOpen: new Set(), moved: new Set() };
  const readerWaits = [];
  const sourceRevision = source => source.ask_context?.revision ?? source.choice_context?.revision ?? source.revision ?? 0;
  const sourceOrder = (source, sourceId) => ({ sourceId, revision: sourceRevision(source),
    sent: source.sent_ms ?? cover.at_ms ?? Infinity, seq: source.source_seq ?? source.ask_seq ?? Infinity });
  const remember = (node, key) => { rows.set(node, JSON.stringify(key)); return node; };
  const line = (className, value) => {
    const node = remember(element(doc, 'div', `cover-line ${className}`), [className, value]);
    sheet.append(node); return node;
  };
  const hero = cover.hero;
  const heroImage = coverActions?.payloadImage && hero?.image;
  const payload = cover.payload;
  const canAccept = pendingPayload(payload) && !ctx.readOnly && ctx.viewer && ctx.viewer === cover.owner &&
    payload.message_id && coverActions;
  const payloadOrder = payload && sourceOrder(payload, `payload:${payload.message_id}`);
  const waits = cover.waiting ?? [];
  const isReaderWait = wait => ctx.viewer && (wait.actor_id ?? cover.owner) === ctx.viewer;
  const waitSource = (wait, index) => wait.ask_id ?? wait.message_id ?? `wait:${index}`;
  if (waitState.settled.size) {
    // A commit can outrun its cover read. Retire this local suppression only
    // when the projection catches up, so a subsequent reopen can show again.
    const pending = new Map();
    for (const [index, wait] of waits.entries()) {
      if (!wait.met && isReaderWait(wait)) pending.set(waitSource(wait, index), sourceRevision(wait));
    }
    if (canAccept) pending.set(payloadOrder.sourceId, payloadOrder.revision);
    for (const [id, revision] of waitState.settled) if (pending.get(id) !== revision) waitState.settled.delete(id);
  }
  const payloadReceipt = payloadOrder && (waitState.receipts.has(payloadOrder.sourceId) ||
    waitState.settled.has(payloadOrder.sourceId));
  const drawPayload = () => {
    if (payloadReceipt) return;
    const key = [payload, cover.owner, ctx.ownerName, ctx.acceptedByName, heroImage];
    const row = canAccept ? element(doc, 'span', 'cover-payload cover-reader-wait') : line('cover-payload', key);
    if (canAccept) {
      row.append(waitByline(doc, row, payload, 'sent a preview to accept', cover, ctx));
      readerWaits.push({ node: row, key: JSON.stringify(['payload', key]), ...payloadOrder });
    }

    const title = element(doc, 'span', 'cover-delivery-title cover-payload-text');
    if (quote) quotable(literalWords(title, payload.text, cover.revision), 'payload', payload.text);
    else title.textContent = payload.text;
    const anchor = payload.link && sharedLinkAnchor(doc, { url: payload.link, title: payload.text }, title);
    anchor?.classList.add('cover-delivery-link');
    const kind = element(doc, 'span', 'cover-delivery-kind', payload.kind?.toUpperCase() ?? 'Payload');
    const image = payload.image && !sameCoverPicture(heroImage, payload.image) &&
      coverActions?.payloadImage?.(payload.image, payload.message_id, ctx.topicId);
    if (canAccept) {
      const preview = element(doc, 'span', 'cover-wait-preview');
      preview.append(kind, anchor || title);
      row.append(preview);
      if (image) row.append(image);
    } else {
      row.append(kind, anchor || title);
      const credit = coverCredit(doc, payload, ctx);
      if (credit) row.append(credit);
    }
    const context = payload.choice_context;
    if (canAccept && context) {
      drawChoiceMessage(doc, row, context, ctx.topicId, payload.message_id, { cover: true, payloadTitle: payload.text });
    }
    const acceptance = element(doc, 'span', 'cover-payload-acceptance');
    const done = payload.done;
    const releasePayload = payload.kind === 'release';
    const shipment = payloadShipment(payload);
    acceptance.dataset.state = shipment ? 'live' : done ? 'done' : 'proposed';
    if (shipment) {
      const route = shipment.message_id ? { kind: 'topic', id: shipment.topic_id, message: shipment.message_id }
        : shipment.item ? { kind: 'item', id: shipment.workspace_id, item: String(shipment.item) } : null;
      const live = route ? linkNode(doc, '', { route, written: true })
        : payload.link && sharedLinkAnchor(doc, { url: payload.link, title: liveWords(shipment) }, doc.createTextNode(''));
      const status = live || element(doc, 'span');
      status.classList.add('cover-payload-accepted');
      status.append(glyph('kept', doc, 15), ' ', liveWords(shipment));
      acceptance.append(status);
    }
    if (done && done.how !== 'release') {
      const source = done.message_id ?? done.ask_id;
      const accepted = source ? linkNode(doc, '', {
        route: { kind: 'topic', id: ctx.topicId, message: source }, written: true,
      }) : element(doc, 'span');
      accepted.classList.add('cover-payload-accepted');
      if (done.how === 'answer') {
        row.dataset.answer = 'true';
        const [words, option] = answerWords(done, ctx);
        const label = element(doc, 'span', '', words);
        if (option) label.append(' ', element(doc, 'span', 'cover-answer-option', option));
        if (Number.isSafeInteger(done.at_ms)) label.append(' · ', timeNode(done.at_ms, doc));
        if (shipment) {
          const answer = element(doc, 'span', 'cover-shipped-answer');
          const separator = element(doc, 'span', '', '·');
          separator.setAttribute('aria-hidden', 'true');
          accepted.append(label);
          answer.append(separator, accepted);
          acceptance.append(answer);
        } else {
          accepted.append(glyph('kept', doc, 15), label);
          acceptance.append(accepted);
        }
      } else {
        if (releasePayload || shipment) accepted.append(shipment ? '· Accepted' : 'Accepted');
        else accepted.append(glyph('kept', doc, 15), ' Accepted');
        if (Number.isSafeInteger(done.at_ms)) accepted.append(releasePayload || shipment ? ' ' : ' · ', timeNode(done.at_ms, doc));
        acceptance.append(accepted);
      }
    } else if (canAccept) {
      row.dataset.coverWaitSource = payload.message_id;
      const button = element(doc, 'button', 'cover-answer cover-accept', 'Accept');
      const status = element(doc, 'span', 'cover-answer-status');
      status.setAttribute('role', 'status');
      button.type = 'button';
      button.onclick = async event => {
        event.stopPropagation();
        const recorded = commitWait(doc, waitState, payloadOrder, row);
        button.disabled = true;
        status.textContent = '';
        try {
          if (await coverActions.accept(payload.message_id, ctx.topicId, button)) recorded('Accepted');
        } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      };
      button.onkeydown = event => event.stopPropagation();
      acceptance.append(button, replyToWait(doc, payload.message_id, ctx, 'Reply instead'), status);
    } else if (!releasePayload && !shipment) {
      const name = ctx.ownerName ?? (cover.owner ? ctx.nameOf(cover.owner) : 'the owner');
      acceptance.textContent = 'Waiting for ' + name;
    }
    if (releasePayload || shipment) {
      row.dataset.release = 'true';
      if (shipment || done) row.prepend(acceptance);
    } else row.append(acceptance);
    if (image && !canAccept) row.append(image);
    if (payload.message_id && ctx.topicId && payload.has_other_attachments !== false) {
      coverActions?.payloadFiles?.(row, payload.message_id, ctx.topicId, payload.image?.id, heroImage, payload.removed_file_indices);
    }
  };
  const drawLinks = () => {
    const links = sharedLinks(cover, ctx);
    if (!links.length) return;
    const placeholder = line('cover-links', true);
    const prior = sameScope && [...kept.rows.keys()].find(row => row.classList.contains('cover-links'));
    const section = prior || placeholder;
    drawCoverLinks(doc, section, links, ctx);
    if (prior) preferred.set(placeholder, prior);
  };
  const structured = structuredCover(cover);
  const sections = writtenSections(cover);
  const askQuote = coverAskQuote(cover, sections, quote);
  const view = structured ? presentation(cover, sections, doc) : null;
  if (view) {
    sheet.dataset.coverLayout = view.nature;
    line('cover-header', [view, cover.writer ?? cover.by]).append(coverHeader(doc, cover, view, ctx));
  }
  const heroRow = heroImage && line('cover-hero', hero);
  const readerWait = Boolean(canAccept && !payloadReceipt || waitState.receipts.size ||
    waits.some((wait, index) => !wait.met && isReaderWait(wait) && !waitState.settled.has(waitSource(wait, index))));
  const choiceCard = readerWait;
  sheet.toggleAttribute('data-cover-choice-card', choiceCard);
  const stands = cover.stands?.trim() ? coverStands(doc, cover.stands, cover, ctx, quote, readerWait) : null;
  const fallback = !stands || !coverFoldParts.has(stands) ? coverLead(doc, cover, sections) : '';
  const row = line('cover-heading', [cover.stands, fallback, cover.chart_asks, view?.nature,
    coverFoldParts.has(stands) && coverWaitPositions.has(stands)]);
  row.append(markSourceDecoration(element(doc, 'span', 'cover-label', view?.nature === 'research' ? 'Finding' : 'TL;DR')));
  if (fallback) row.append(leadSnippet(doc, 'cover-lead-fallback', fallback));
  if (stands) {
    row.append(stands);
    addStandsFold(doc, row, stands, fallback);
  } else if (!fallback) row.append(element(doc, 'span', 'cover-lead-empty', 'not written yet'));
  if (payload) drawPayload();
  drawLinks();
  if (cover.birth?.done_when?.trim()) {
    const label = view.nature === 'question' ? 'Answered when' : 'Done when';
    const text = cover.birth.done_when;
    const words = element(doc, 'span');
    words.append(...inlineNodes(text, { doc }));
    line('cover-criterion', [label, text]).append(element(doc, 'span', 'cover-label', label), ' ', quotable(words, 'done_when', text));
  }
  const closed = cover.closed_asks ?? [], now = clock.now();
  const older = closed.filter(({ check }) => now - check.closed_ms >= checkDayLimit);
  let settledBody = null;
  for (const field of sections) {
    const { key, label, text, at_ms: at } = field;
    const title = element(doc, 'span', 'cover-section-label', label);
    const blocks = parseBlocks(text, { coverFragments: true });
    const nodes = formatNodes(text, { doc, copyFences: true });
    const positions = coverShapeNodes(doc, nodes, blocks, key);
    const { section, summary, body } = coverDisclosure(title, {
      ...ctx, doc, sectionId: JSON.stringify(['structured', key]),
      initiallyOpen: nodes.some(node => ['strip', 'timeline', 'status'].includes(node.dataset?.coverShape) ||
        node.classList?.contains('cover-bar-figure')),
    });
    section.classList.add('cover-structured-section');
    if (key === 'settled') settledBody = body;
    const progress = positions.get(-1);
    for (const [index, position] of positions) {
      if (index < 0) continue;
      const heading = element(doc, 'span', 'md-block cover-shaped-heading');
      heading.append(nodes[index], position);
      nodes[index] = heading;
    }
    const count = progress ? 0 : sectionEntryCount(blocks, key === 'settled');
    if (count) {
      const entries = element(doc, 'span', 'cover-section-count', String(count));
      entries.setAttribute('aria-label', `${count} ${count === 1 ? 'entry' : 'entries'}`);
      summary.append(entries);
    }
    const peek = fieldPeek(blocks, doc);
    const preview = element(doc, 'span', 'cover-section-peek', peek.text);
    const authored = peek.text.slice(peek.prefix?.length ?? 0);
    const span = quote && peekSpan(doc, peek.words, authored, text);
    if (span) {
      const words = peek.prefix ? element(doc, 'span', '', authored) : preview;
      if (peek.prefix) preview.replaceChildren(peek.prefix, words);
      words.dataset.coverPeekPart = `section.${key}`;
      composeFormattedWords(words, text, cover.revision, []);
      peekQuotes.set(words, span);
    }
    summary.append(preview);
    if (progress) summary.append(progress);
    if (Number.isSafeInteger(at) && at >= 0) {
      const time = timeNode(at, doc, { dateYesterday: true });
      time.className = 'cover-section-written';
      summary.append(time);
    }
    const evidence = foldCoverEvidence(doc, nodes, blocks);
    if (key === 'settled') {
      const makeRule = !ctx.readOnly && quote && coverActions?.makeRule && ((button, start, end) => {
        const source = coverQuoteSource(body);
        if (!source) return;
        const excerpt = text.slice(start, end);
        const first = Array.from(text.slice(0, start)).length;
        coverActions.makeRule(ctx.rootId, ctx.topicId, button, {
          source, excerpt, section: label, start: first, end: first + Array.from(excerpt).length,
        });
      });
      drawSettledEntries(doc, body, nodes, blocks, evidence, makeRule);
    } else body.append(...nodes.filter((_, index) => !evidence.has(index)));
    wrapCoverItemReferences(doc, body);
    quotable(body, `section.${key}`, text);
    line('cover-field', [key, text, key === 'settled' ? older : null]).append(section);
  }
  const items = linkedItems(doc, cover.items, { ...ctx, rootId: cover.root_id ?? ctx.rootId }, sameScope ? kept.items : null);
  if (items) {
    const placeholder = line('cover-items', cover.items);
    if (sameScope && items === kept.items) preferred.set(placeholder, items.row);
    else { placeholder.append(items.section); items.row = placeholder; }
  }
  const asks = ctx.viewer && !ctx.readOnly ? waits.filter(wait => wait.actor_id === ctx.viewer && wait.ask_id) : [];
  // Reopening a wait appends it to the cover without changing when its Ask was sent.
  const newest = asks.length <= 1 ? asks[0] : asks.every(wait => Number.isSafeInteger(wait.ask_seq)) &&
    asks.reduce((latest, wait) => wait.ask_seq > latest.ask_seq ? wait : latest);
  const rowChoices = newest && coverActions?.sendChoices && { wait: newest, topicId: ctx.topicId };
  const choiceSections = rowChoices ? coverChoiceSections(sheet) : null;
  const choiceLabels = choiceSections && [...new Set([...choiceSections.keys()]
    .map(section => section.children[0].children[0].textContent.trim()).filter(Boolean))];
  for (const [visibleIndex, wait] of waits.entries()) {
    const index = cover.quote_wait_indices?.[visibleIndex] ?? visibleIndex;
    const { met, ...written } = wait;
    const destination = wait === newest && choiceLabels?.length
      ? new Intl.ListFormat('en', { type: 'conjunction' }).format(choiceLabels) : null;
    const inBlock = !met && isReaderWait(wait);
    const order = sourceOrder(wait, waitSource(wait, index));
    if (inBlock && waitState.settled.has(order.sourceId)) continue;
    const key = [written, cover.owner, quote ? index : null, destination];
    const row = inBlock ? element(doc, 'span', 'cover-wait cover-reader-wait') : line('cover-wait', key);
    row.dataset.waitMet = row.dataset.waitRecorded = String(met === true);
    if (!met && isReaderWait(wait)) {
      if (wait.ask_id) row.dataset.questionSource = wait.ask_id;
      else row.dataset.coverWaitSource = wait.message_id ?? cover.root_id ?? ctx.rootId;
    }
    // The cover keeps the author's original question when the linked message is edited.
    if (!met && !ctx.readOnly && wait.actor_id === ctx.viewer && (wait.go_ahead || wait.options?.length) &&
        wait.ask_id && Number.isSafeInteger(wait.ask_seq) && wait.revision === 1 && !wait.go_ahead_changed) {
      row.dataset.dossierAsk = wait.ask_id;
      row.dataset.askSeq = String(wait.ask_seq);
      row.dataset.askRevision = String(wait.revision);
    }
    const context = wait.ask_context;
    const ask = inBlock && context ? askCardContext(context, wait.text) : null;
    const words = element(doc, 'span', 'cover-words');
    words.append(...inlineNodes(wait.text, { doc }));
    const links = words.querySelectorAll('a');
    const link = links.length === 1 ? links[0] : null;
    if (link) {
      const linkText = link.textContent;
      const label = inheritSourceSpan(element(doc, 'span'), link);
      label.append(...link.childNodes);
      link.parentNode.insertBefore(label, link);
      link.remove();
      link.classList.add('ask-choice-chip', 'cover-wait-link');
      link.textContent = linkText + (link.target === '_blank' ? ' ↗' : '');
    }
    if (inBlock) {
      row.append(waitByline(doc, row, wait, wait.go_ahead ? 'asks you to go ahead' : 'asks you', cover, ctx));
      words.classList.add('cover-wait-question');
    } else row.append(waitsLabel(doc, wait.actor_id ?? cover.owner, wait, ctx));
    if (ask) {
      if (inBlock || !ask.body.includes(wait.text) && ask.revision === wait.revision) {
        row.append(' ', quotable(words, `wait.${index}`, wait.text));
      }
      drawChoiceMessage(doc, row, ask, ctx.topicId, wait.ask_id, { cover: true });
    }
    else {
      row.append(' ', quotable(words, `wait.${index}`, wait.text));
      if (!choiceCard || !isReaderWait(wait)) addWaitFold(doc, row, words);
    }
    const actions = ctx.waitActions?.(wait);
    const waitContext = { ...ctx, replyAfterEdit: !ctx.readOnly, ...actions };
    const afterAnswer = waitContext.answering;
    if (inBlock) {
      if (coverActions?.replyToChoice) {
        waitContext.otherLabel = 'Other…';
        waitContext.otherReply = (ask, opener) => {
          const recorded = commitWait(doc, waitState, order, row);
          return coverActions.replyToChoice(ask, opener, result => {
            const answer = result?.answered_ask;
            if (answer?.id === ask.ask_id && Number.isSafeInteger(answer.at_ms)) recorded('You answered', null, answer.at_ms);
          });
        };
      }
      waitContext.committing = () => {
        const recorded = commitWait(doc, waitState, order, row);
        return ({ result: { choice } }) => recorded(choice.option, choice.reply_id);
      };
      waitContext.answering = () => {
        const recorded = commitWait(doc, waitState, order, row);
        const complete = afterAnswer?.();
        return (receipt, answer) => {
          if (receipt?.status === 'committed') recorded(answer === 'yes' ? 'Go ahead' : 'Don’t');
          return complete?.(receipt, answer);
        };
      };
    }
    const review = wait.check && askReview(doc, { check: wait.check, now: clock.now(),
      ask: { id: wait.ask_id, topic_id: ctx.topicId, sent_ms: wait.check.sent_ms,
        edited_ms: wait.check.edited_ms, revision: wait.revision, body: wait.text } }, waitContext);
    if (review?.position === 'before' && review.line) row.append(review.line);
    const reason = writtenWaitReason(wait.reason);
    const openAnswer = !wait.options?.length && wait.default == null;
    const choices = choiceControls(doc, wait, { ...waitContext, answering: afterAnswer, review,
      showLiteralDefault: !wait.ask_id, showReason: Boolean(reason) && !openAnswer });
    if (link) {
      const group = choices ?? element(doc, 'div', 'ask-choice-group');
      group.prepend(link);
      row.append(group);
    } else if (choices) row.append(choices);
    if (destination) {
      const cue = element(doc, 'span', 'cover-note cover-choice-destination');
      cue.dataset.destination = destination;
      cue.textContent = `Choose in ${destination} below.`;
      row.append(markSourceDecoration(cue));
    }
    if (openAnswer && reason) row.append(element(doc, 'span', 'cover-note cover-open-answer-reason', reason));
    else if ((!choices && (wait.default != null || !destination && !inBlock)) ||
        (choices && wait.ask_id && wait.default != null && !wait.options.includes(wait.default))) {
      const { options: waitOptions, reason: waitReason, ...plainWait } = wait;
      const detailWait = choices ? plainWait : destination && !waitOptions?.length ? { ...plainWait, reason: waitReason } : wait;
      const detail = waitWords(detailWait, ctx), note = element(doc, 'span', 'cover-note');
      if (!quote || wait.default == null) note.textContent = detail;
      else {
        const options = 'options' in detailWait ? `${optionWords(waitOptions)} · ` : '';
        const at = options.length + defaultLabel(detailWait, ctx).length + ': '.length;
        const value = literalWords(element(doc, 'span'), wait.default, cover.revision);
        note.append(detail.slice(0, at), quotable(value, `default.${index}`, wait.default), detail.slice(at + wait.default.length));
      }
      row.append(note);
    }
    const answers = coverAnswers(doc, wait, waitContext);
    if (choices && wait.can_close_stale && answers?.classList.contains('cover-answers')) {
      (choices.querySelector('.ask-choice-lines') ?? choices).prepend(answers);
    }
    else if (answers) row.append(answers);
    if (!choices && review?.button) {
      const group = element(doc, 'span', 'ask-review-actions');
      group.append(review.button, review.status);
      row.append(group);
    }
    if (review?.position !== 'before' && review?.line) row.append(review.line);
    if (inBlock) {
      const message = wait.ask_id ?? wait.message_id ?? ctx.rootId;
      const choiceButtons = choices?.querySelector('button.ask-choice-chip');
      const hasAction = choiceButtons || answers && !waitContext.readOnly || destination;
      if (message && !hasAction && !wait.go_ahead_changed) {
        row.append(replyToWait(doc, message, ctx, 'Reply'));
      }
      readerWaits.push({ node: row, key: JSON.stringify(['wait', key]), answerWait: wait, ...order });
    }
  }
  if (closed.length) {
    const recent = closed.filter(({ check }) => now - check.closed_ms < checkDayLimit);
    const appendClosed = (field, entries) => {
      for (const { ask, check } of entries) {
        const node = askReview(doc, { ask, check, now, inSettled: true }, {
          ...ctx, reviewReply: coverActions?.reply ? (item, opener) => coverActions.reply(item.id, item.topic_id, opener) : undefined,
        }).line;
        const question = element(doc, 'p', 'cover-wait-question', ask.body);
        const byline = waitByline(doc, node, { ask_id: ask.id, author_id: check.author_id, sent_ms: ask.sent_ms },
          ctx.viewer === check.reader_id ? 'asked you' : `asked ${whom(check.reader_id, ctx)}`, cover, ctx);
        node.firstChild.after(byline, question);
        field.append(markSourceDecoration(node));
      }
    };
    if (recent.length) appendClosed(line('cover-closed-asks', recent), recent);
    if (older.length) {
      if (!settledBody) {
        const title = element(doc, 'span', 'cover-section-label', 'Settled');
        const fold = coverDisclosure(title, { ...ctx, doc, sectionId: JSON.stringify(['structured', 'settled']), initiallyOpen: false });
        line('cover-closed-settled', older).append(fold.section);
        settledBody = fold.body;
      }
      appendClosed(settledBody, older);
    }
  }
  const decided = [];
  const answered = cover.answered_choices ?? [];
  const answerIds = new Set(answered.map(wait => wait.answer?.reply_id));
  for (const id of waitState.moved) if (!answerIds.has(id)) waitState.moved.delete(id);
  const arriving = answered.flatMap(({ answer }) =>
    answer?.reply_id && waitState.decisionsToOpen.has(answer.reply_id) ? [answer.reply_id] : []);
  for (const id of arriving) waitState.moved.add(id);
  const canQuoteDecision = ({ answer }) => Number.isSafeInteger(cover.at_ms) &&
    cover.at_ms - answer.at_ms >= DECISION_RECENCY_MS;
  for (const wait of answered) {
    const answer = wait.answer;
    if (waitState.receipts.has(wait.ask_id)) continue;
    if (answer?.kind === 'choice' && answer.reply_id && Number.isSafeInteger(answer.at_ms) &&
        (canQuoteDecision(wait) || waitState.moved.has(answer.reply_id))) {
      decided.push(wait);
      continue;
    }
    const row = line('cover-wait', [wait]);
    const choices = choiceControls(doc, wait, { ...ctx, ...ctx.waitActions?.(wait) });
    if (choices) row.append(element(doc, 'span', 'cover-words', withoutInlineEmphasis(wait.text)), choices);
  }
  if (decided.length) {
    decided.sort((a, b) => b.answer.at_ms - a.answer.at_ms);
    const row = line('cover-decided-field', decided.map(wait => [wait, whom(wait.answer.actor_id, ctx)]));
    drawDecided(doc, row, decided, ctx);
  }
  let footer = null, askField = null;
  if (!ctx.readOnly) {
    const request = coverRequestLine(doc, cover, ctx);
    if (request) sheet.append(remember(request, ['request', coverKey(cover, context)]));
    if (ctx.privateRoot && coverActions?.privateReply && ctx.rootId) {
      const button = element(doc, 'button', 'cover-answer', 'Reply privately');
      button.type = 'button';
      button.onclick = event => {
        event.stopPropagation();
        coverActions.privateReply(ctx.rootId, ctx.topicId, button, askQuote);
      };
      line('cover-ask', [askQuote]).append(button);
    } else if (coverActions?.writeAsk && ctx.rootId) {
      const row = line('cover-ask', true);
      const writer = cover.writer ?? cover.by;
      const choice = !writer && cover.answered_choices?.find(({ answer }) =>
        answer?.kind === 'choice' && answer.reply_id && Number.isSafeInteger(answer.at_ms) && answer.at_ms <= cover.at_ms);
      const excerpt = choice ? decisionWords(choice) : null;
      const decisionQuote = quote && excerpt ? { source: { ...quote, part: `decision.${choice.answer.reply_id}` },
        excerpt, start: 0, end: Array.from(excerpt).length, section: 'Decided' } : null;
      askField = kept?.scope === scope && kept.askField || drawCoverAsk(doc, row);
      if (row !== askField.row) preferred.set(row, askField.row);
      coverActions.writeAsk(askField, { id: ctx.rootId, topicId: ctx.topicId,
        keeper: writer ?? ctx.namer, quote: writer ? askQuote : decisionQuote });
    }
    footer = coverFooter(doc, cover, ctx, sameScope ? kept.footer : null);
    const footerRow = sameScope ? element(doc, 'div', 'cover-footer') : footer.row;
    sheet.append(remember(footerRow, ['footer']));
    if (sameScope) preferred.set(footerRow, footer.row);
  }
  sheet.dataset.done = String(Boolean(payload?.done) && !(cover.waiting ?? []).length);
  if (sameScope) {
    // A revision is not removal. Keep the reading sheet and unchanged rows,
    // including their text ranges, selection, focus and live control state.
    const available = new Map();
    for (const [node, key] of kept.rows) {
      if (!available.has(key)) available.set(key, []);
      available.get(key).push(node);
    }
    const desired = new Map([...sheet.children].filter(node => rows.has(node)).map(node => {
      const key = rows.get(node);
      const retained = preferred.get(node) ?? available.get(key)?.shift() ?? node;
      if (retained !== node) {
        refreshWaitState(retained, node);
        if (node.classList.contains('cover-field')) refreshSectionTime(retained, node);
      }
      return [retained, key];
    }));
    for (const node of [...previous.children]) if (!desired.has(node) && node !== waitState.area) node.remove();
    let index = 0;
    for (const node of desired.keys()) {
      if (previous.children[index] === waitState.area) index++;
      const next = previous.children[index++] ?? null;
      if (node !== next) previous.insertBefore(node, next);
    }
    const availableWaits = [...kept.readerWaits];
    for (const wait of readerWaits) {
      const index = availableWaits.findIndex(prior => prior.key === wait.key);
      if (index < 0) continue;
      const [retained] = availableWaits.splice(index, 1);
      refreshWaitState(retained.node, wait.node);
      const byline = retained.node.children[0], nextByline = wait.node.children[0];
      if (byline.dataset.credit !== nextByline.dataset.credit) {
        retained.node.className = wait.node.className;
        retained.node.insertBefore(nextByline, byline);
        byline.remove();
      }
      wait.node = retained.node;
    }
    previous.dataset.done = sheet.dataset.done;
    previous.toggleAttribute('data-cover-choice-card', Boolean(choiceCard));
    if (quote) previous.dataset.coverQuoteRevision = sheet.dataset.coverQuoteRevision;
    if (view) previous.dataset.coverLayout = sheet.dataset.coverLayout;
    else delete previous.dataset.coverLayout;
    refreshCoverItemStages(previous, cover.items);
    const showingChoices = refreshCoverRowChoices(previous, rowChoices, coverActions?.sendChoices, () => waitState.refresh?.());
    refreshCoverChoiceSections(doc, previous, showingChoices ? coverChoiceSections(previous) : null);
    refreshSettledCredit(doc, previous, cover, ctx);
    finishWaits(previous, desired);
    restoreCoverScroll(previous, scrollTop);
    return previous;
  }
  refreshCoverItemStages(sheet, cover.items);
  const showingChoices = refreshCoverRowChoices(sheet, rowChoices, coverActions?.sendChoices, () => waitState.refresh?.());
  refreshCoverChoiceSections(doc, sheet, showingChoices ? choiceSections : null);
  refreshSettledCredit(doc, sheet, cover, ctx);
  finishWaits(sheet, rows);
  return sheet;

  function finishWaits(host, keptRows) {
    // Only paint the row that survived reconciliation. A throwaway cached
    // thumbnail would retain a blob URL without ever entering the document.
    if (heroRow && keptRows.has(heroRow)) {
      heroRow.append(coverActions.payloadImage(heroImage, hero.message_id, ctx.topicId, 'cover-hero-image'));
    }
    // Freshness can confirm the answer before the press has shown its receipt.
    // Keep that control in place for the current Ask and originating cover.
    for (const prior of sameScope ? kept.readerWaits : []) {
      const wait = prior.answerWait;
      if (!wait?.ask_id || readerWaits.some(row => row.sourceId === prior.sourceId)) continue;
      const current = waits.find(row => row.ask_id === wait.ask_id);
      if (current && current.revision !== wait.revision) continue;
      const feedback = answerFeedback(doc, wait.ask_id, ctx.viewer, wait.revision);
      const origin = feedback?.origin?.deref();
      if (origin && prior.node.contains(origin) && (feedback.phase === 'sending' || feedback.showingSaved)) {
        readerWaits.push(prior);
      }
    }
    const decision = host.querySelector('.cover-decided');
    // A later cover write can make retained decision words quotable.
    decision?.querySelectorAll('.cover-decision-words').forEach((words, index) => {
      const choice = decided[index];
      if (quote && canQuoteDecision(choice)) {
        const passage = decisionWords(choice);
        quotable(words, `decision.${choice.answer.reply_id}`, passage);
        peekQuotes.set(words, { start: 0, end: passage.length });
      } else {
        delete words.dataset.coverQuotePart;
        peekQuotes.delete(words);
      }
    });
    if (decision && arriving.length) {
      decision.open = true;
      for (const id of arriving) waitState.decisionsToOpen.delete(id);
    }
    waitState.area = paintReaderWaits(doc, host, waitState.area, readerWaits, waitState.receipts);
    prepareCoverVisuals(doc, host);
    waitState.sheet = host;
    waitState.refresh = () => {
      if (host.isConnected) coverSheet(doc, cover, context, host);
    };
    sheetRows.set(host, { scope, rows: keptRows, items, footer, copy, quote, readerWaits, waitState, askField, cover, context: ctx });
  }
}

// One generated row per actual item, beside the manual fields.
export function itemRow(doc, item) {
  const row = element(doc, 'span', 'cover-words');
  row.append(linkNode(doc, item.title, { route: { kind: 'item', id: item.workspace_id, item: String(item.number) }, written: true }),
    ' · ', element(doc, 'span', 'cover-item-state', item.state));
  return row;
}

export function coverSummary(cover, doc) {
  const lead = coverLead(doc, cover);
  if (lead) return clippedLead(lead);
  if (cover.payload?.text) return inlineText(cover.payload.text, doc);
  return sectionPeek(writtenSections(cover)[0], doc) ||
    (cover.items?.length ? inlineText(cover.items.map(item => `${item.title} · ${item.state}`).join('; '), doc) : null);
}

// What a cover on a message on its own shows instead: its payload's pill and
// one pill for what waits on the owner, under who wrote it. Null with neither.
export function coverPills(doc, cover, context) {
  cover = currentQuestionCover(cover);
  const ctx = { ...context, owner: cover.owner, ownerName: cover.owner_name, acceptedByName: cover.accepted_by_name };
  const pills = element(doc, 'span', 'row-pills');
  if (cover.payload) pills.append(payloadPill(doc, cover.payload, ctx));
  for (const item of cover.items ?? []) {
    const row = element(doc, 'span', 'cover-item'); row.append(itemRow(doc, item)); pills.append(row);
  }
  const waiting = cover.waiting ?? [];
  const waitIndex = pills.children.length;
  let waitPills = [], lastMet;
  const paintWaitPills = () => {
    const met = waiting.filter(wait => wait.met === true || waitingAnswered(doc, wait));
    if (lastMet?.length === met.length && met.every((wait, index) => wait === lastMet[index])) return;
    lastMet = met;
    const pending = waiting.filter(wait => !met.includes(wait));
    const draws = [];
    if (pending.length) {
      const pill = waitLink(doc, '', pending[0], ctx); pill.className = 'row-pill pill-waits'; pill.dataset.state = 'waiting';
      const count = pending.length;
      pill.append(glyph('waits', doc, 15), element(doc, 'span', 'pill-words', `${count === 1 ? 'waits' : `${count} wait`} on ${[...new Set(pending.map(wait => whom(wait.actor_id ?? cover.owner, ctx)))].join(', ')}`));
      draws.push(pill);
    }
    if (met.length) {
      const pill = metWaitPill(doc, ctx, met[0], met.length);
      draws.push(pill);
    }
    for (const pill of waitPills) pill.remove();
    const next = pills.children[waitIndex] ?? null;
    for (const pill of draws) pills.insertBefore(pill, next);
    waitPills = draws;
  };
  if (waiting.length) {
    if (waiting.some(wait => wait.ask_id && wait.actor_id === ctx.viewer)) watchAnswerFeedback(pills, paintWaitPills);
    else paintWaitPills();
  }
  for (const wait of waiting) {
    const choices = choiceControls(doc, wait, ctx); if (choices) pills.append(choices);
    const answers = coverAnswers(doc, wait, ctx); if (answers) pills.append(answers);
  }
  for (const answer of cover.answered_choices ?? []) {
    const choices = choiceControls(doc, answer, ctx); if (choices) pills.append(choices);
  }
  const refresh = refreshControl(doc, cover, ctx); if (refresh) pills.append(refresh);
  const request = coverRequestLine(doc, cover, ctx); if (request) pills.append(request);
  if (!pills.children.length) return null;
  const revised = revisionLine(doc, cover, ctx); if (revised) pills.append(revised);
  return pills;
}

function sharedLinks(cover, context) {
  const rows = coverActions?.sharedLinks?.(context.rootId ?? cover.root_id, context.topicId) ?? [];
  if (!rows.length) return rows;
  const payloadUrl = cover.payload?.shared_link_url ?? cover.payload?.link;
  const seen = new Set(payloadUrl ? [sharedLinkKey({ url: payloadUrl })] : []);
  return rows.filter(row => {
    const key = sharedLinkKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A key for what a cover shows a reader, so a sheet is drawn again only when it changes.
export const coverKey = (cover, context) => ((cover = currentQuestionCover(cover, context.topicId)) ? JSON.stringify([
  cover.stands, cover.hero, cover.chart_asks, cover.waiting, cover.answered_choices, cover.quote_wait_indices, cover.payload, cover.items, cover.sections, cover.birth,
  cover.waiting?.map(wait => wait.check && askCheckTier({ wait: { ...wait.check, ask_id: wait.ask_id } }, clock.now())),
  cover.closed_asks?.map(entry => [entry, clock.now() - entry.check.closed_ms >= checkDayLimit]),
  cover.by, cover.at_ms, cover.owner, cover.owner_name, cover.accepted_by_name, cover.root_id, cover.revision,
  cover.writer, cover.refresh, cover.refresh_revision, sharedLinks(cover, context), context.viewer, context.topicId, context.rootId, context.readOnly, context.privateRoot, context.namer,
]) : '');

const pillRows = new WeakMap();
// The pills of a message on its own that carries a cover, set under its
// author line; none takes them away.
export function paintCoverPills(card, cover, context) {
  const kept = pillRows.get(card);
  const key = coverKey(cover, context);
  if (kept?.key === key && (key === '' || kept.node?.isConnected)) return;
  kept?.node?.remove();
  const node = cover ? coverPills(card.ownerDocument, cover, context) : null;
  if (node) (card.querySelector(':scope > .message-author') ?? card.firstElementChild)?.after(node);
  pillRows.set(card, { key, node });
  card.dataset.covered = String(Boolean(node));
}
