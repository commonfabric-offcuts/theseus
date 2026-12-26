// A dossier's cover as the page draws it (item 624, docs/dossier-covers.md),
// below the browser: the sheet says where it stands, the payload with its
// label, its pill and the message that delivered it, and what waits on the
// outcome's owner with its default; the pill says proposed until Core says
// done, then how and by whom, in the reader's words; a message on its own
// takes pills, never a sheet; and an act read late never puts back a cover
// Core has moved past. Where the sheet sits in a folder, at every width and
// theme in both engines, is tests/stack_native.mjs ("reading covers …").
import test from 'node:test';
import assert from 'node:assert/strict';
import { CoverAsks } from '../web/cover-ask.mjs';
import { drawChoiceMessage } from '../web/choice-message.mjs';
import { configureCoverActions, copyOfCover, coverSheet, coverPills, doneWords, payloadPill, coverKey, coverOf } from '../web/dossier-cover.mjs';
import { laterActs, stackCover } from '../web/stack-order.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

import { clock, repaintTimes } from '../web/times.mjs';
import { coverRevisionLabels } from '../web/cover-revision-detail.mjs';
const NAMES = { owner: 'Ana', 'agent-a': 'Scout', 'agent-b': 'Pilot' };
const nameOf = id => NAMES[id] ?? id;
const context = (viewer = 'owner') => ({ viewer, nameOf, topicId: 't-1' });
const COVER = {
  stands: 'Answered: the second weekend', waiting: [{ text: 'Book the cabin?', default: 'booked Friday' }],
  payload: { text: 'The second weekend', message_id: 'm-answer', seq: 12, author_id: 'agent-a',
    sent_ms: 1_700_000_000_000, link: null, kind: 'answer', done: null },
  refresh: null, refresh_revision: 0,
  by: 'agent-a', at_ms: 1_700_000_000_000, owner: 'owner',
};
const DONE_BY_THUMB = { how: 'thumb', by: 'owner', at_ms: 1_700_000_100_000 };
const DONE_BY_WORD = { how: 'word', by: 'owner', at_ms: 1_700_000_200_000, message_id: 'm-word', seq: 14 };
const of = (node, className) => [...node.descendants()].filter(each => each.classList.contains(className));
const glyphs = node => [...node.descendants()].map(each => each.getAttribute('data-glyph')).filter(Boolean);

test('answered choice and folded waiting labels have no emphasis marks', () => {
  const doc = miniDocument(), text = '**Summary.** Which day?', words = 'Summary. Which day?';
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const wait = { actor_id: 'owner', ask_id: 'm-ask', revision: 1, text, can_choose: true,
    options: ['Tuesday', 'Friday'], default: 'Tuesday' };
  const fact = { owner: 'owner', waiting: [wait] };
  const pills = coverPills(doc, fact, context());
  const pending = of(pills, 'pill-waits')[0];
  assert.equal(pending.title ?? '', '');
  assert.equal(pending.getAttribute('title'), null);
  assert.equal(of(pills, 'ask-choice-group')[0].getAttribute('aria-label'), words);
  const sheet = coverSheet(doc, { ...fact, waiting: [], answered_choices: [
    { ...wait, can_choose: false, answer: { kind: 'choice', ordinal: 0, actor_id: 'owner', option: 'Tuesday' } },
  ] }, context());
  assert.equal(of(sheet, 'cover-words')[0].text, words);
  assert.equal(of(sheet, 'ask-choice-group')[0].getAttribute('aria-label'), words);
});

test('a linked choice card shows the author’s context and keeps its choices through disclosure', () => {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
  const text = 'Which folders should move?';
  const body = [text, '', '**The SSD has room for both.**', '',
    '| Folder | Size |', '| --- | --- |', '| Build | 1 GB |', '| Simulator | 2 GB |',
    '', '- The move is reversible.', '- A free-space check follows.', '', 'This line starts the rest.',
    ...Array.from({ length: 17 }, (_, index) => 'Detail ' + (index + 14))].join('\n');
  const wait = { actor_id: 'owner', ask_id: 'm-ask', revision: 1, text, can_choose: true,
    ask_context: { body, revision: 1, truncated: false },
    options: ['Move both', 'Only the build folder', 'Leave them'], default: 'Leave them' };
  const sheet = coverSheet(doc, { owner: 'owner', waiting: [wait] }, context());
  const row = of(sheet, 'cover-wait')[0];
  const words = of(row, 'cover-choice-message')[0];
  const button = of(row, 'cover-choice-more')[0];
  const choices = of(row, 'ask-choice-group')[0];
  assert.equal(of(row, 'cover-wait-question')[0].text, text);
  assert.ok(!words.text.includes(text));
  assert.match(words?.text ?? '', /The SSD has room for both/);
  assert.deepEqual(words.querySelectorAll('td').map(cell => cell.text), ['Build', '1 GB', 'Simulator', '2 GB']);
  assert.equal(of(words, 'md-item').length, 2);
  assert.doesNotMatch(words.text, /Detail 15/);
  assert.equal(button.textContent, 'Whole message · 16 more lines ›');
  assert.equal(row.children.indexOf(button) + 1, row.children.indexOf(choices));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    button.onclick({ stopPropagation() {} });
    assert.match(words.text, /Detail 15/);
    assert.ok(!words.text.includes(text));
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(of(row, 'ask-choice-group')[0], choices);
    button.onclick({ stopPropagation() {} });
    assert.doesNotMatch(words.text, /Detail 15/);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
  }
});

test('1727 keeps a distinct opening and the original prompt once, before the remaining context', () => {
  const text = 'Which folders should move?';
  const body = ['The SSD can hold both folders.', '', text, '', 'Decide by Friday.'].join('\n');
  const wait = { actor_id: 'owner', ask_id: 'm-ask', revision: 1, text,
    ask_context: { body, revision: 1, truncated: false } };
  const sheet = coverSheet(miniDocument(), { owner: 'owner', waiting: [wait] }, context());
  const words = of(sheet, 'cover-choice-message')[0];
  assert.equal(of(sheet, 'ask-opening')[0].text, 'The SSD can hold both folders.');
  assert.equal(of(sheet, 'ask-prompt')[0].text, text);
  assert.deepEqual(of(words, 'md-block').map(block => block.text), ['Decide by Friday.']);
  assert.equal(wait.ask_context.body, body);
});

test('1727 a complete question without context never receives the opening clamp', () => {
  const text = 'Should the board approve ' + 'all of the following options '.repeat(6) + 'today?';
  for (const body of [text, '**' + text + '**', text + '\n\nThe proposal is ready.']) {
    const wait = { actor_id: 'owner', ask_id: 'm-ask', revision: 1, text,
      ask_context: { body, revision: 1, truncated: false } };
    const sheet = coverSheet(miniDocument(), { owner: 'owner', waiting: [wait] }, context());
    assert.equal(of(sheet, 'ask-opening').length, 0);
    assert.equal(of(sheet, 'ask-prompt')[0].text, text);
  }
});

test('1215 skips blank lines before a repeated opening question', () => {
  const text = 'Which folders should move?';
  const body = '\n \n' + text + '\n\nBoth folders are ready.';
  const wait = { actor_id: 'owner', ask_id: 'm-ask', revision: 1, text,
    ask_context: { body, revision: 1, truncated: false } };
  const sheet = coverSheet(miniDocument(), { owner: 'owner', waiting: [wait] }, context());
  assert.equal(of(sheet, 'cover-wait-question')[0].text, text);
  assert.equal(of(sheet, 'cover-choice-message')[0].text, 'Both folders are ready.');
});

test('1215 keeps a leading quote and omits only the repeated opening line after it', () => {
  const text = 'Which folders should move?';
  const quoted = '> The SSD is ready.\n> The folders are on the staging drive.';
  const body = `${quoted}\n\n${text}\n\nThe move is reversible.\n\n> Check the free space first.`;
  const wait = { actor_id: 'owner', ask_id: 'm-ask', revision: 1, text,
    ask_context: { body, revision: 1, truncated: false } };
  const sheet = coverSheet(miniDocument(), { owner: 'owner', waiting: [wait] }, context());
  const words = of(sheet, 'cover-choice-message')[0];
  assert.equal(of(sheet, 'cover-wait-question')[0].text, text);
  assert.ok(!words.text.includes(text));
  assert.deepEqual(words.querySelectorAll('.md-quote').map(block => block.text.replace(/\s+/gu, ' ')), [
    'The SSD is ready. The folders are on the staging drive.', 'Check the free space first.',
  ]);
  assert.match(words.text, /The move is reversible\./);
  assert.equal(wait.ask_context.body, body);
});

test('a proposed payload puts its source and disclosure directly before Accept', () => {
  const body = Array.from({ length: 13 }, (_, index) => 'Draft line ' + (index + 1)).join('\n');
  const payload = { ...COVER.payload, choice_context: { body, revision: 1, truncated: false } };
  configureCoverActions({ accept() {} });
  try {
    const cover = { ...COVER, waiting: [], payload };
    const sheet = coverSheet(miniDocument(), cover, context());
    const disclosure = of(sheet, 'cover-choice-more')[0];
    const accept = of(sheet, 'cover-accept')[0];
    assert.equal(disclosure.textContent, 'Whole message · 1 more line ›');
    assert.equal(disclosure.parent.children.at(-1), accept.parent);
    assert.equal(of(coverSheet(miniDocument(), cover, context('agent-a')), 'cover-choice-message').length, 0);
  } finally {
    configureCoverActions(null);
  }
});

const draftLines = Array.from({ length: 16 }, (_, n) => 'Draft line ' + (n + 1)).join('\n');
const fencedDraft = '~~~text\n' + draftLines + '\n~~~';
function draftAsk(body, truncated = false) {
  const text = 'Send this?';
  const wait = { actor_id: 'owner', ask_id: 'm-draft', revision: 1, text,
    ask_context: { body: text + '\n\n' + body, revision: 1, truncated } };
  return coverSheet(miniDocument(), { owner: 'owner', waiting: [wait] }, context());
}

test('1396 a single dominant draft stays whole on both Ask and proposed payload cards', () => {
  const body = 'For tomorrow 🗓️\n\n' + fencedDraft + '\n\nThank you.';
  const payload = { ...COVER.payload, choice_context: { body, revision: 1, truncated: false } };
  configureCoverActions({ accept() {} });
  try {
    for (const sheet of [draftAsk(body), coverSheet(miniDocument(), { ...COVER, waiting: [], payload }, context())]) {
      assert.equal(of(sheet, 'md-pre')[0].text, draftLines);
      assert.equal(of(sheet, 'cover-choice-more').length, 0);
      assert.equal(of(sheet, 'md-fence')[0].querySelector('.fence-copy').getAttribute('aria-label'), 'Copy');
      const button = of(sheet, 'cover-copy-message')[0];
      assert.equal(button.text, 'Copy message');
      assert.equal(button.getAttribute('aria-label'), 'Copy message');
      assert.ok(button.parent.children.indexOf(button) > button.parent.children.indexOf(of(sheet, 'cover-choice-message')[0]));
    }
  } finally {
    configureCoverActions(null);
  }
});

test('1396 an Ask whose heading is the opening fence keeps the entire draft', () => {
  const wait = { actor_id: 'owner', ask_id: 'm-draft', revision: 1, text: '~~~text', options: ['Send', 'Revise'],
    ask_context: { body: fencedDraft, revision: 1, truncated: false } };
  const sheet = coverSheet(miniDocument(), { owner: 'owner', waiting: [wait] }, context());
  assert.equal(of(sheet, 'md-pre')[0]?.text, draftLines);
  assert.equal(of(sheet, 'cover-choice-more').length, 0);
  assert.equal(of(sheet, 'cover-copy-message')[0]?.text, 'Copy message');
});

test('1396 matching payload titles suppress duplicate prose but retain fenced text', () => {
  configureCoverActions({ accept() {} });
  try {
    const show = text => coverSheet(miniDocument(), { ...COVER, waiting: [],
      payload: { ...COVER.payload, text, choice_context: { body: text, revision: 1, truncated: false } } }, context());
    assert.equal(of(show('Meet at noon.'), 'cover-choice-message').length, 0);
    const sheet = show('~~~Meet at noon.~~~');
    assert.equal(of(sheet, 'md-pre')[0]?.text, 'Meet at noon.');
    assert.equal(of(sheet, 'cover-copy-message')[0]?.text, 'Copy message');
    const quoted = show('> ~~~Meet at noon.~~~');
    assert.equal(of(quoted, 'fence-copy').length, 1);
    assert.equal(of(quoted, 'cover-copy-message').length, 0);
  } finally {
    configureCoverActions(null);
  }
});

test('1396 mixed previews keep the fold, with a Copy control for each available fence', () => {
  for (const body of [fencedDraft + '\n\n~~~other~~~', 'Background. '.repeat(30) + '\n' + fencedDraft]) {
    const sheet = draftAsk(body);
    assert.equal(of(sheet, 'cover-copy-message').length, 0);
    const more = of(sheet, 'cover-choice-more')[0];
    assert.doesNotMatch(of(sheet, 'md-pre')[0].text, /Draft line 16/);
    assert.equal(of(sheet, 'fence-copy').length, 1);
    more.onclick({ stopPropagation() {} });
    assert.equal(of(sheet, 'md-pre')[0].text, draftLines);
    assert.equal(of(sheet, 'fence-copy').length, of(sheet, 'md-pre').length);
  }
});

test('1396 the local fold never makes a clipped source look safe to copy', () => {
  const sheet = draftAsk('~~~first~~~\n\n~~~text\n' + draftLines, true);
  for (const expanded of [false, true]) {
    if (expanded) of(sheet, 'cover-choice-more')[0].onclick({ stopPropagation() {} });
    assert.equal(of(sheet, 'cover-copy-message').length, 0);
    assert.equal(of(sheet, 'fence-copy').length, 1);
    assert.equal(of(sheet, 'fence-copy-unavailable').length, 1);
  }
  assert.equal(of(draftAsk('~~~text\n' + draftLines, true), 'cover-copy-message').length, 0);
});

test('1396 Agent Day keeps its ordinary twelve-line disclosure', () => {
  const doc = miniDocument(), row = doc.createElement('div');
  drawChoiceMessage(doc, row, { body: fencedDraft }, 't-1', 'm-ask');
  assert.equal(of(row, 'fence-copy').length, 0);
  assert.equal(of(row, 'cover-choice-more').length, 1);
  assert.doesNotMatch(row.text, /Draft line 16/);
});

test('1396 stands and structured cover sections use block Copy without a draft action', () => {
  const sheet = coverSheet(miniDocument(), { owner: 'owner', waiting: [],
    stands: 'Ready.\n\n## Example\n\n~~~copy this~~~',
    sections: [{ key: 'what', text: fencedDraft }] }, context());
  assert.equal(of(sheet, 'fence-copy').length, 2);
  assert.equal(of(sheet, 'cover-copy-message').length, 0);
});

test('Ask about pairs the namer with the full fresh decision quote on a decision-only card', () => {
  const option = `🌱 ${'N'.repeat(170)}`, excerpt = `Where should the notes go? → ${option}`;
  const cover = { waiting: [], revision: 3, at_ms: 100, answered_choices: [{
    text: 'Where should the notes go?',
    answer: { kind: 'choice', reply_id: 'm-yes', actor_id: 'owner', at_ms: 100, option },
  }] };
  const doc = miniDocument();
  doc.getSelection = () => null;
  const ctx = { ...context(), rootId: 'm-root' };
  const targets = [];
  configureCoverActions({ writeAsk: (_controls, target) => targets.push(target) });
  try {
    coverSheet(doc, cover, { ...ctx, namer: 'agent-b' });
    const quote = { source: { kind: 'cover', id: 'm-root', revision: 3, part: 'decision.m-yes' },
      start: 0, end: Array.from(excerpt).length, excerpt, section: 'Decided' };
    assert.deepEqual(targets[0], { id: 'm-root', topicId: 't-1', keeper: 'agent-b', quote });
    assert.notEqual(coverKey(cover, ctx), coverKey(cover, { ...ctx, namer: 'agent-b' }));
  } finally {
    configureCoverActions(null);
  }
});

test('an Ask with no recipient or quote offers Reply below and hides the Ask field', () => {
  const opened = [];
  const asks = new CoverAsks({ instanceId: 'fixture', actor: 'owner', nameOf, available: () => true,
    eligible: () => true, replyBelow: (...args) => opened.push(args) });
  configureCoverActions({ writeAsk: (...args) => asks.mount(...args) });
  try {
    const doc = miniDocument();
    const sheet = coverSheet(doc, { waiting: [], revision: 3 }, { ...context(), rootId: 'm-root' });
    doc.byId('fixture').append(sheet);
    const reply = of(sheet, 'cover-ask-reply')[0];
    assert.equal(reply.tag, 'button');
    assert.equal(reply.text, 'Reply below');
    assert.equal(reply.hidden, false);
    assert.equal(reply.disabled, false);
    assert.equal(of(sheet, 'cover-ask-box')[0].hidden, true);
    assert.equal(of(sheet, 'cover-answer')[0].hidden, true);
    reply.onclick({ stopPropagation() {} });
    assert.deepEqual(opened, [['m-root', 't-1', reply]]);
  } finally {
    configureCoverActions(null);
  }
});

test('item 769 the shared sheet draws literal stands lines without parsing labels or changing other fields', () => {
  const stands = 'Discussed: cabin\nDecisions: none\nNext: choose';
  const source = { ...COVER, stands }, original = JSON.stringify(source);
  const sheet = coverSheet(miniDocument(), source, context());
  assert.equal(of(sheet, 'cover-stands')[0].text, stands);
  const standsSpan = of(sheet, 'cover-stands')[0];
  assert.equal(standsSpan.tag, 'span', 'literal stands text stays in a span');
  assert.equal(standsSpan.parent, sheet.querySelector('.cover-full-status'), 'the full text belongs to Where it stands');
  assert.equal(standsSpan.children.length, 0, 'literal text creates no parsed label elements');
  assert.equal(of(sheet, 'cover-wait').length, 1);
  assert.equal(of(sheet, 'cover-note')[0].text, 'Default: booked Friday.');
  assert.equal(of(sheet, 'cover-payload').length, 1);
  assert.match(of(sheet, 'cover-src')[0].text, /^Scout · /);
  assert.equal(JSON.stringify(source), original, 'drawing leaves source words intact');
  const oneLine = 'Discussed: cabin Decisions: none Next: choose';
  assert.equal(of(coverSheet(miniDocument(), { ...COVER, stands: oneLine }, context()), 'cover-stands')[0].text, oneLine);
  assert.notEqual(coverKey(source, context()), coverKey({ ...COVER, stands: oneLine }, context()), 'new breaks repaint');
});

test('the sheet says where it stands, its payload with its label, pill and the message that delivered it, and what waits on the owner with its default', () => {
  const doc = miniDocument(), sheet = coverSheet(doc, COVER, context());
  assert.equal(sheet.className, 'dossier-cover');
  assert.deepEqual(sheet.children.map(line => line.className), ['cover-line cover-heading', 'cover-line cover-reader-waits', 'cover-deep-row', 'cover-deep-body']);
  assert.equal(of(sheet, 'cover-label')[0].text, 'Where it stands');
  assert.equal(sheet.querySelector('.cover-heading').querySelector('.cover-label'), null);
  assert.equal(of(sheet, 'cover-stands')[0].text, 'Answered: the second weekend');
  assert.equal(of(sheet, 'cover-delivery-kind')[0].text, 'ANSWER');
  const cite = of(sheet, 'cover-src')[0];
  assert.match(cite.text, /^Scout · /);
  assert.equal(cite.getAttribute('aria-description'), 'Open source message');
  const acceptance = of(sheet, 'cover-payload-acceptance')[0];
  assert.equal(acceptance.text, 'Waiting for Ana');
  assert.match(cite.getAttribute?.('href') ?? cite.href, /m-answer/, 'a link that opens that message');
  const wait = sheet.children[1];
  assert.equal(of(wait, 'cover-wait-block-title').length, 0);
  assert.match(of(wait, 'cover-wait-byline')[0].text, /^Scout · /);
  assert.equal(of(wait, 'cover-note')[0].text, 'Default: booked Friday.');
  assert.equal(sheet.dataset.done, 'false');
  // Anyone else reads the owner's name, not "you", and no "mine".
  const theirs = coverSheet(doc, COVER, context('agent-b'));
  assert.equal(of(theirs, 'topic-state')[0].text, 'Waits on Ana');
  assert.equal(of(theirs, 'topic-state')[0].classList.contains('mine'), false);
});

test('a sheet holds only the lines its cover says, and one done with nothing waiting says so', () => {
  const doc = miniDocument();
  const bare = coverSheet(doc, { ...COVER, stands: null, waiting: [], payload: { ...COVER.payload, kind: null, done: DONE_BY_THUMB } }, context());
  assert.deepEqual(bare.children.map(line => line.className), ['cover-deep-row', 'cover-deep-body']);
  assert.equal(of(bare, 'cover-heading').length, 0);
  assert.equal(of(bare, 'cover-delivery-kind')[0].text, 'Payload', 'no kind, no kind in the label');
  assert.equal(bare.dataset.done, 'true');
  const waits = coverSheet(doc, { ...COVER, payload: null }, context());
  assert.deepEqual(waits.children.map(line => line.className), ['cover-line cover-heading', 'cover-line cover-reader-waits', 'cover-deep-row', 'cover-deep-body']);
  assert.equal(waits.dataset.done, 'false');
  assert.equal(of(waits, 'row-pill').length, 0, 'no payload, no pill');
});

test('the maintenance fold stays open through a revision and leaves copied cover words intact', () => {
  const doc = miniDocument(), ctx = context();
  const original = { ...COVER, writer: 'agent-b', root_id: 'm-root' };
  const sheet = coverSheet(doc, original, ctx);
  const help = sheet.querySelector('.cover-help');
  const summary = help.querySelector('summary');
  assert.equal(summary.text, 'How this card works');
  assert.equal(help.getAttribute('open'), null);
  assert.match(help.text, /Pilot keeps this card current/);
  assert.match(help.text, /The outcome owner accepts the payload/);
  assert.match(help.text, /Maintenance prompt/);
  assert.match(sheet.querySelector('.cover-revision-line').text, /^Scout refreshed the cover/);
  assert.doesNotMatch(copyOfCover(sheet)(), /accepts the payload|Maintenance prompt/);

  help.open = true;
  summary.focus();
  const changed = { ...original, writer: 'owner', by: 'agent-b', at_ms: original.at_ms + 5000, stands: 'New date' };
  assert.equal(coverSheet(doc, changed, ctx, sheet), sheet);
  assert.equal(sheet.querySelector('.cover-help'), help);
  assert.equal(help.open, true);
  assert.equal(doc.activeElement, summary);
  assert.match(help.text, /You keep this card current/);
  assert.match(sheet.querySelector('.cover-revision-line').text, /^Pilot refreshed the cover/);
  assert.equal(coverSheet(doc, { ...changed, root_id: 'm-other' }, ctx, sheet).querySelector('.cover-help').getAttribute('open'), null);
});

test('the pill says proposed until Core says done, then how and by whom in the reader\'s words; a word the reader can open is cited', () => {
  const doc = miniDocument();
  assert.equal(doneWords(null, context()), 'payload proposed');
  assert.equal(doneWords(DONE_BY_THUMB, context()), 'done · your 👍');
  assert.equal(doneWords(DONE_BY_THUMB, context('agent-a')), "done · Ana's 👍");
  assert.equal(doneWords(DONE_BY_WORD, context()), 'done · your word');
  const pill = payloadPill(doc, { ...COVER.payload, done: DONE_BY_THUMB }, { ...context(), owner: 'owner' });
  assert.equal(pill.dataset.state, 'done');
  assert.deepEqual(glyphs(pill), ['kept'], 'done is a tick');
  assert.match(pill.text, /^done · your 👍 at /, 'with when');
  assert.equal([...pill.descendants()].filter(node => node.tag === 'time').length, 1, 'its time follows the day');
  const proposed = payloadPill(doc, COVER.payload, { ...context('agent-a'), owner: 'owner' });
  assert.equal(proposed.text, 'payload proposed');
  // Done by a word the reader can open cites it; Core leaves a whisper's id out for a reader outside it, and nothing is cited.
  const word = coverSheet(doc, { ...COVER, payload: { ...COVER.payload, done: DONE_BY_WORD } }, context());
  assert.match(of(word, 'cover-src')[0].href, /m-answer/);
  assert.match(of(word, 'cover-payload-accepted')[0].href, /m-word/);
  const unseen = coverSheet(doc, { ...COVER, payload: { ...COVER.payload, done: { how: 'word', by: 'owner', at_ms: 1 } } }, context('agent-b'));
  assert.equal(of(unseen, 'cover-src').length, 1);
  assert.equal(of(unseen, 'cover-payload-accepted')[0].tag, 'span');
  assert.match(of(unseen, 'cover-payload-accepted')[0].text, /^ Accepted · /);
});

test('a payload’s title links to the written address; a message on its own takes pills, never a sheet', () => {
  const doc = miniDocument();
  const linked = coverSheet(doc, { ...COVER, payload: { ...COVER.payload, link: 'https://example.test/cabin/week' } }, context());
  const anchor = [...linked.descendants()].find(node => node.tag === 'a' && !node.classList.contains('cover-src'));
  assert.equal(anchor.text, 'The second weekend↗');
  assert.equal(anchor.href, 'https://example.test/cabin/week');
  assert.equal(anchor.target, '_blank');
  const pills = coverPills(doc, COVER, context());
  assert.equal(pills.className, 'row-pills');
  assert.deepEqual(pills.children.map(pill => pill.className), ['row-pill pill-payload', 'row-pill pill-waits', 'cover-revision-line']);
  assert.deepEqual(of(pills, 'row-pill').map(pill => [pill.dataset.state, of(pill, 'pill-words')[0].text]), [['proposed', 'payload proposed'], ['waiting', 'waits on you']]);
  assert.equal(pills.getAttribute('title'), null);
  assert.equal(of(pills, 'dossier-cover').length, 0);
  const many = coverPills(doc, { ...COVER, payload: null, waiting: [COVER.waiting[0], COVER.waiting[0]] }, context('agent-a'));
  assert.deepEqual(many.children.map(pill => pill.className), ['row-pill pill-waits', 'cover-revision-line']);
  assert.deepEqual(of(many, 'row-pill').map(pill => of(pill, 'pill-words')[0].text), ['2 wait on Ana']);
  assert.equal(coverPills(doc, { ...COVER, payload: null, waiting: [] }, context()), null, 'stands alone gives no pill');
});

test('a release keeps its live link separate from acceptance and never prompts the owner', () => {
  const doc = miniDocument();
  const shipment = { release: 9, workspace_id: 'w1', topic_id: 't-release', message_id: 'm-release' };
  const payload = { ...COVER.payload, kind: 'release', text: 'The new view is live',
    link: 'https://example.test/notice', shipment };
  const cover = { ...COVER, owner_name: 'Ana', waiting: [], payload };
  configureCoverActions({ accept: () => {} });
  try {
    const published = coverSheet(doc, cover, context());
    const release = of(published, 'cover-payload-accepted')[0];
    assert.equal(release.text.trim(), 'Live in Release 9');
    assert.equal(release.href, '?topic=t-release&message=m-release');
    assert.equal(of(published, 'cover-delivery-link')[0].href, 'https://example.test/notice');
    assert.equal(of(published, 'cover-reader-wait').length, 0);
    assert.equal(of(published, 'cover-accept').length, 0);
    assert.doesNotMatch(published.text, /Waiting for|payload proposed/);

    const accepted = coverSheet(doc, { ...cover, payload: { ...payload, done: DONE_BY_THUMB } }, context());
    const [live, receipt] = of(accepted, 'cover-payload-accepted');
    assert.equal(live.href, release.href);
    assert.match(receipt.text, /· Accepted /);
    assert.equal(of(accepted, 'cover-accept').length, 0);
  } finally {
    configureCoverActions(null);
  }
});

test('a shipped preview replaces Accept with its release link and keeps the preview link', () => {
  const doc = miniDocument();
  const preview = { ...COVER, owner_name: 'Ana', waiting: [], payload: {
    ...COVER.payload, kind: 'preview', link: 'https://example.test/preview',
  } };
  configureCoverActions({ accept: () => {} });
  try {
    const pending = coverSheet(doc, preview, context());
    assert.equal(of(pending, 'cover-accept')[0].text, '👍 Accept');
    const shipment = { how: 'release', release: 9, workspace_id: 'w1', item: 41 };
    for (const [done, href] of [
      [shipment, '?pipeline=w1&item=41'],
      [{ ...shipment, topic_id: 't-release', message_id: 'm-release' }, '?topic=t-release&message=m-release'],
    ]) {
      const cover = { ...preview, payload: { ...preview.payload, done } };
      const sheet = coverSheet(doc, cover, context(), pending);
      const live = of(sheet, 'cover-payload-accepted')[0];
      assert.equal(live.tag, 'a');
      assert.equal(live.href, href);
      assert.equal(live.text.trim(), 'Live in Release 9');
      assert.deepEqual(glyphs(live), ['kept']);
      assert.equal(of(sheet, 'cover-accept').length, 0);
      assert.equal(of(sheet, 'cover-delivery-link')[0].href, 'https://example.test/preview');
      assert.match(payloadPill(doc, cover.payload, { ...context(), ownerName: 'Ana' }).text, /Live in Release 9/);
      assert.notEqual(coverKey(cover, context()), coverKey(preview, context()));
    }
  } finally {
    configureCoverActions(null);
  }
});

test('only a dossier\'s first message carries a cover, and its key changes with what it says and to whom', () => {
  assert.equal(coverOf({ acts: { cover: COVER } }), COVER);
  assert.equal(coverOf({ acts: { cover: null } }), null);
  assert.equal(coverOf({ acts: {} }), null, 'a page from a Core before covers reads none');
  assert.equal(coverOf(null), null);
  const key = coverKey(COVER, context());
  assert.equal(coverKey(COVER, context()), key, 'the same cover, the same key');
  assert.notEqual(coverKey({ ...COVER, payload: { ...COVER.payload, done: DONE_BY_THUMB } }, context()), key, 'done changes it');
  assert.notEqual(coverKey(COVER, context('agent-a')), key, 'another reader reads other words');
  assert.equal(coverKey(null, context()), '');
});

test('an act read late never puts back a cover Core has moved past, and a newer one replaces it', () => {
  const known = { cover: { ...COVER, payload: { ...COVER.payload, done: DONE_BY_THUMB } }, cover_revision: 3, starred: false, star_revision: 0 };
  const stale = { cover: COVER, cover_revision: 2, starred: false, star_revision: 0 };
  assert.deepEqual(laterActs(known, stale).cover, known.cover, 'an answer read before the 👍 settled keeps Done');
  assert.equal(laterActs(known, stale).cover_revision, 3);
  const newer = { cover: { ...COVER, stands: 'Booked' }, cover_revision: 4 };
  assert.equal(laterActs(known, newer).cover.stands, 'Booked');
  assert.equal(laterActs(known, newer).cover_revision, 4);
});

test('a cover read keeps its answers, write time and revision together', () => {
  const answered_choices = [{ ask_id: 'm-ask', answer: { reply_id: 'm-answer' } }];
  const history = { cover: null, cover_revision: 4, cover_read_seq: 12, answered_choices_at_ms: 600_000, answered_choices };
  const expected = { waiting: [], at_ms: 600_000, revision: 4, answered_choices };
  const head = { id: 'm-root', acts: history };
  assert.deepEqual(coverOf(head), expected);
  assert.deepEqual(stackCover({ head, replies: [] }, { alone: true, provenance: true }), expected);
  const reply = { id: 'm-reply', reply_to: head.id,
    stack_position: { ...history, root_id: head.id, at: { acts: 12, messages: 2 } } };
  assert.deepEqual(stackCover({ head: reply, replies: [] }, { provenance: true }), expected);
  const stale = { ...history, cover_revision: 3, cover_read_seq: 11, answered_choices_at_ms: 200, answered_choices: [] };
  assert.deepEqual(coverOf({ acts: laterActs(history, stale) }), expected);
  const cleared = { cover: null, cover_revision: 5, cover_read_seq: 13 };
  assert.equal(coverOf({ acts: laterActs(history, cleared) }), null);
});

// Item 624: the cover rides with the dossier's place (stack_position), as its name does, so a page whose first
// message is above what is loaded shows it on the reply heading the dossier; where the first message is loaded, its
// own acts say it; a message on its own takes pills, never a sheet.
test('a dossier\'s cover comes with its place, so a stack of replies whose first message is not loaded shows it', () => {
  const at = (acts, extra = {}) => ({ root_id: 'm-root', through: null, aside_revision: 0, below: false, name: null, name_revision: 0, at: { messages: 9, acts }, ...extra });
  const placed = at(4, { cover: COVER, cover_revision: 2 });
  const reply = (id, reply_to) => ({ id, reply_to, acts: { cover: null, cover_revision: 0 }, stack_position: placed });
  // The first message is above the page: the stack is headed by a reply, and the place carries the cover.
  assert.equal(stackCover({ head: reply('m-r1', 'm-root'), replies: [reply('m-r2', 'm-r1')] }), COVER, 'the reply heading the dossier shows its cover');
  assert.equal(stackCover({ head: reply('m-r1', 'm-root'), replies: [] }), COVER, 'so does a lone reply of it');
  // Loaded, the first message's own acts say it, and the place's older read never puts back what they moved past.
  const newer = { ...COVER, stands: 'Booked' };
  const root = { id: 'm-root', reply_to: null, acts: { cover: newer, cover_revision: 3 }, stack_position: placed };
  assert.equal(stackCover({ head: root, replies: [reply('m-r1', 'm-root')] }), newer);
  // A message on its own takes its cover as pills; a dossier with none, or a Core before covers, shows none.
  const lone = { id: 'm-lone', reply_to: null, acts: { cover: COVER, cover_revision: 1 }, stack_position: at(4, { root_id: 'm-lone', cover: COVER, cover_revision: 1 }) };
  assert.equal(stackCover({ head: lone, replies: [] }), null, 'a message on its own has no sheet');
  assert.equal(stackCover({ head: lone, replies: [] }, { alone: true }), COVER, 'its pills show its own cover');
  assert.equal(stackCover({ head: reply('m-r1', 'm-root'), replies: [] }, { alone: true }), COVER, 'a lone reply\'s pills show its dossier\'s');
  assert.equal(stackCover({ head: { ...reply('m-r1', 'm-root'), stack_position: at(4, { cover: null, cover_revision: 0 }) }, replies: [] }), null, 'a dossier with no cover shows none');
  assert.equal(stackCover({ head: { ...reply('m-r1', 'm-root'), stack_position: at(4) }, replies: [] }), null, 'a place from a Core before covers carries none');
});


test('Reader cover lookup uses the actual unloaded-root dossier position', () => {
  const position = {root_id:'unloaded-root',cover:COVER,cover_revision:3,cover_read_seq:9,at:{acts:4,messages:0}};
  const reply = {id:'loaded-reply',reply_to:'unloaded-root',topic_id:'actual-topic',acts:{cover:null,cover_revision:0},stack_position:position};
  const stack = {id:'loaded-reply',head:reply,replies:[],dossier:'unloaded-root'};
  const result = StackFeed.prototype.dossierCover.call({state:{stacks:[stack]},actsOf:()=>reply.acts},reply.id);
  assert.deepEqual(result,{cover:COVER,topicId:'actual-topic',rootId:'unloaded-root'},'Reader must use the retained dossier cover above the loaded page');
});

test('Reader cover lookup marks a whispered root when reading one of its replies', () => {
  const root = { id: 'root', topic_id: 'topic', acts: { cover: COVER, cover_revision: 1 }, whisper: false };
  const reply = { id: 'reply', reply_to: root.id, topic_id: root.topic_id, whisper: true };
  const stack = { id: root.id, head: root, replies: [reply], dossier: root.id };
  const feed = { state: { stacks: [stack] } };
  const lookup = () => StackFeed.prototype.dossierCover.call(feed, reply.id, { alone: true });
  const publicCover = { cover: COVER, topicId: root.topic_id, rootId: root.id };
  assert.deepEqual(lookup(), publicCover);
  root.whisper = true;
  assert.deepEqual(lookup(), { ...publicCover, privateRoot: true });
});

test('864 cover written query link stays active alongside 963 formatted words', t => {
  const previous = globalThis.location; globalThis.location = new URL('https://theseus.example/?topic=t1');
  t.after(() => { globalThis.location = previous; });
  const text = 'Discussed: **literal**\nNext: [The smoke checks](?topic=Landing&page=n-864)';
  const sheet = coverSheet(miniDocument(), { ...COVER, stands: text }, context());
  const words = of(sheet, 'cover-stands')[0], links = [...words.descendants()].filter(node => node.tag === 'a');
  assert.equal(links.length, 1, 'the accepted written query target is a cover link');
  assert.equal(links[0].text, 'The smoke checks');
  const authored = words.querySelector('.md-p');
  assert.equal(authored.text, 'Discussed: literal\nNext: The smoke checks', 'labels and link words remain exact');
  assert.equal([...words.descendants()].find(node => node.tag === 'strong').text, 'literal');
});

test('authored fold times keep their dates and update in the same reading row', () => {
  const doc = miniDocument();
  const now = new Date(2026, 11, 8, 10, 30).getTime();
  const yesterday = new Date(2026, 11, 7, 9, 20).getTime();
  const read = { ...COVER, sections: [
    { key: 'what', text: 'The same words', at_ms: yesterday },
    { key: 'when', text: 'Today', at_ms: now },
    { key: 'who', text: 'No recorded time' },
  ] };
  const originalNow = clock.now;
  clock.now = () => now;
  try {
    const sheet = coverSheet(doc, read, context());
    const [what, when, who] = sheet.querySelectorAll('.cover-field');
    const heading = what.children[0].children[0];
    const time = row => row.querySelector('.cover-section-written');
    assert.equal(time(what).textContent, '9:20 AM Mon Dec 7');
    assert.equal(time(when).textContent, '10:30 AM');
    assert.equal(time(who), null);
    assert.equal(time(what).dateTime, new Date(yesterday).toISOString());
    const next = { ...read, sections: [{ ...read.sections[0], at_ms: now }, ...read.sections.slice(1)] };
    assert.notEqual(coverKey(read, context()), coverKey(next, context()));
    assert.equal(coverSheet(doc, next, context(), sheet), sheet);
    assert.equal(what.children[0].children[0], heading);
    assert.equal(time(what).textContent, '10:30 AM');

    clock.now = () => new Date(2026, 11, 9, 0, 1).getTime();
    repaintTimes(sheet);
    assert.equal(time(what).textContent, '10:30 AM Tue Dec 8');
    assert.equal(time(when).textContent, '10:30 AM Tue Dec 8');
  } finally {
    clock.now = originalNow;
  }
});

test('Cover changes names sections whose words were restated', () => {
  assert.deepEqual(coverRevisionLabels({ changed_fields: ['section.when'] }), ['When']);
  assert.deepEqual(coverRevisionLabels({ changed_fields: [], restated_fields: ['section.what'] }), ['What restated']);
  assert.deepEqual(coverRevisionLabels({
    changed_fields: ['section.how'],
    restated_fields: ['section.what', 'section.who'],
  }), ['How', 'What restated', 'Who restated']);
});

test('the cover hero owns a matching payload picture and keeps the payload actions through live changes', t => {
  const doc = miniDocument();
  const image = { id: 'photo', sha256: 'image-digest' };
  const hero = { message_id: 'm-picture', image };
  const cover = { ...COVER, birth: { nature: 'Build' }, waiting: [],
    payload: { ...COVER.payload, kind: 'preview', image, has_other_attachments: true } };
  let heroPaints = 0;
  const render = (file, message, topic, className = 'cover-payload-image') => {
    if (className === 'cover-hero-image') heroPaints++;
    const host = doc.createElement('span');
    host.className = className;
    host.textContent = [message, topic, file.id].join('/');
    return host;
  };
  const files = [];
  configureCoverActions({ accept() {}, payloadImage: render, payloadFiles: (_, ...args) => files.push(args) });
  t.after(() => configureCoverActions(null));
  for (const viewer of ['owner', 'agent-b']) {
    const ctx = context(viewer);
    assert.notEqual(coverKey(cover, ctx), coverKey({ ...cover, hero }, ctx));
    const sheet = coverSheet(doc, cover, ctx);
    assert.equal(of(sheet, 'cover-payload-image').length, 1);
    const shown = coverSheet(doc, { ...cover, hero }, ctx, sheet);
    const children = [...shown.querySelector('.cover-deep-body').children];
    const row = shown.querySelector('.cover-deep-body').querySelector('.cover-hero');
    const payload = of(shown, 'cover-payload')[0];
    if (viewer === 'owner') assert.equal(shown.querySelector('.cover-reader-waits').querySelector('.cover-payload'), payload);
    else assert.equal(children[children.indexOf(payload) + 1], row);
    assert.equal(of(row, 'cover-hero-image')[0].textContent, 'm-picture/t-1/photo');
    assert.equal(of(shown, 'cover-payload-image').length, 0);
    assert.equal(of(shown, 'cover-payload-text')[0].textContent, cover.payload.text);
    assert.equal(of(shown, 'cover-payload-acceptance').length, 1);
    assert.deepEqual(files.at(-1), ['m-answer', 't-1', 'photo', image, undefined]);
    const count = heroPaints;
    coverSheet(doc, { ...cover, hero, stands: 'A text change' }, ctx, sheet);
    assert.equal(heroPaints, count);
    assert.equal(of(sheet, 'cover-hero')[0], row);
    const uploadedAgain = { ...hero, image: { ...image, id: 'another-upload' } };
    coverSheet(doc, { ...cover, hero: uploadedAgain }, ctx, sheet);
    assert.equal(of(sheet, 'cover-payload-image').length, 0);
    const other = { ...hero, image: { id: 'other', sha256: 'different' } };
    coverSheet(doc, { ...cover, hero: other }, ctx, sheet);
    assert.equal(of(sheet, 'cover-payload-image').length, 1);
    assert.equal(of(sheet, 'cover-hero-image').length, 1);
    coverSheet(doc, cover, ctx, sheet);
    assert.equal(of(sheet, 'cover-hero-image').length, 0);
    assert.equal(of(sheet, 'cover-payload-image').length, 1);
  }
});
