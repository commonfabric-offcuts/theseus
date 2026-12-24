import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { paintChoiceRows } from '../web/ask-choice-controls.mjs';
import { drawChoiceMessage } from '../web/choice-message.mjs';
import { coverSheet } from '../web/dossier-cover.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { forYouRow } from '../web/for-you-row.mjs';
import { waitingQuestion } from '../web/wheelhouse.mjs';
import { PersonPage } from '../web/person-pages.mjs';
import { drawnText, sourcePosition } from '../web/message-format.mjs';

// Copy uses the displayed text and visits DOM children after the card lays
// them out. Keep the mini document's selectors and supply those DOM getters.
function documentForCopy(doc = miniDocument()) {
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    let own = '';
    return Object.defineProperties(node, {
      ownerDocument: { value: doc }, nodeType: { value: 1 },
      childNodes: { get: () => node.children }, firstChild: { get: () => node.children[0] },
      text: { get: () => own + node.children.map(child => child.text ?? child.textContent ?? child).join('') },
      textContent: { get: () => node.text, set(text) { own = text; node.replaceChildren(); } },
    });
  };
  return doc;
}

const title = 'Check `trail? west` first?';
const fence = '~~~sh\r\nprintf "trail"\r\n~~~';
const text = title + '\r\n' + fence + '\r\nThen `east`.';
const wait = { actor_id: 'me', ask_id: 'ask', revision: 1, text, can_choose: true, options: ['Yes', 'No'] };
const context = { viewer: 'me', nameOf: id => id, topicId: 'trail' };

function controls(host, inline, blocks) {
  assert.ok(host);
  assert.deepEqual(host.querySelectorAll('.inline-code-click').map(code => code.text), inline);
  assert.equal(host.querySelectorAll('.inline-code-copy').length, inline.length);
  assert.equal(host.querySelectorAll('.fence-copy').length, blocks);
}

test('1726 cover wait, context, Stands and structured fields each get their own controls', () => {
  const doc = documentForCopy();
  const fact = { owner: 'me', stands: text, sections: [{ key: 'what', text }], waiting: [
    { ...wait, text: title, ask_context: { body: text, revision: 1, truncated: false } }] };
  const sheet = coverSheet(doc, fact, context);
  controls(sheet.querySelector('.cover-wait-question'), ['trail? west'], 0);
  controls(sheet.querySelector('.cover-choice-message'), ['east'], 1);
  controls(sheet.querySelector('.cover-stands'), ['trail? west', 'east'], 1);
  controls(sheet.querySelector('.cover-section-body'), ['trail? west', 'east'], 1);
});

test('1726 compact For you and Wheelhouse keep CRLF source positions and code whole across sentence cuts', () => {
  const doc = documentForCopy();
  const team = forYouRow(doc, wait, () => {});
  for (const host of [team, waitingQuestion(doc, wait, text, 1)]) {
    controls(host, ['trail? west', 'east'], 1);
    assert.equal(sourcePosition(host.querySelector('.md-pre').firstChild, 1), text.indexOf('printf') + 1);
    assert.equal(sourcePosition(host.querySelectorAll('.md-code')[1].firstChild, 2), text.indexOf('east') + 2);
  }
  const opening = waitingQuestion(doc, { excerpt: text }, null, 1, true);
  controls(opening, ['trail? west'], 0);
  const clipped = waitingQuestion(doc, { excerpt: title + '\n~~~sh\ncut here' }, null, 1);
  controls(clipped, ['trail? west'], 0);
  assert.ok(clipped.querySelector('.fence-copy-unavailable'));
  assert.equal(team.querySelector('.agent-card-wait-open').querySelector('button'), null);
});

test('1726 choice Copy remains outside options and is rebuilt once after each fold', () => {
  const doc = documentForCopy(), host = doc.createElement('div');
  paintChoiceRows(host, [wait], { ...context, readOnly: true });
  const question = host.querySelector('.ask-choice-question');
  controls(question, ['trail? west', 'east'], 1);
  assert.equal(drawnText(question), text);
  assert.equal(host.querySelector('.ask-choice-group').querySelector('.inline-code-copy'), null);
  const literal = 'Choose **one**\n~~~sh\n**literal**\n~~~';
  paintChoiceRows(host, [{ ...wait, text: literal }], { ...context, readOnly: true });
  assert.equal(host.querySelector('.md-pre').text, '~~~sh\n**literal**\n~~~');
  const row = doc.createElement('div');
  const body = title + '\n' + 'Notes on the route\n'.repeat(9) + fence + '\nAt `dawn`.';
  drawChoiceMessage(doc, row, { body }, 'trail', 'ask', { cover: true });
  const more = row.querySelector('.cover-choice-more');
  for (let i = 0; i < 2; i++) {
    controls(row, ['trail? west'], 1);
    more.onclick({ stopPropagation() {} });
    controls(row, ['trail? west', 'dawn'], 1);
    more.onclick({ stopPropagation() {} });
  }
});

test('1726 person Waiting preserves the original excerpt and uses the full source on More', async () => {
  const doc = documentForCopy(), row = { topic_id: 'trail', message_id: 'ask', excerpt: title, revision: 1 };
  const page = Object.assign(Object.create(PersonPage.prototype), { doc, reads: { pages: new Map() }, viewer: 'me', person: { name: 'Pat' },
    current: () => true, read: async () => ({ topic_id: 'trail', source_ref: { id: 'ask' }, body: text }) });
  const section = page.waiting('waiting_on_me', { total: 1, items: [row] });
  section.root = true;
  controls(section.querySelector('.wh-question'), ['trail? west'], 0);
  await section.querySelector('.wh-disclosure').onclick();
  const detail = section.querySelector('.wh-explanation');
  controls(detail, ['trail? west', 'east'], 1);
  assert.equal(detail.querySelector('.md-pre').text, 'printf "trail"');
  assert.equal(sourcePosition(detail.querySelector('.md-pre').firstChild, 2), text.indexOf('printf') + 2);
  assert.equal(drawnText(detail), text);
  assert.equal(row.excerpt, title);
  const plain = { ...row, excerpt: 'Check trail? west first?' };
  const closed = page.waiting('waiting_on_me', { total: 1, items: [plain] });
  closed.root = true;
  controls(closed.querySelector('.wh-question'), [], 0);
  await closed.querySelector('.wh-disclosure').onclick();
  controls(closed.querySelector('.wh-question'), ['trail? west'], 0);
  const marked = { ...plain, question: { choice_rows: [{ ...wait, text: title, can_choose: false }] } };
  controls(page.waiting('waiting_on_me', { total: 1, items: [marked] }).querySelector('.wh-question'), ['trail? west'], 0);
});

test('1726 a complete long choice can copy a final fence while an excerpt cannot', () => {
  const doc = documentForCopy(), suffix = '\n~~~sh\npaint --blue\n~~~';
  for (const length of [280, 281]) {
    const prompt = '🌲'.repeat(length - suffix.length) + suffix;
    const full = waitingQuestion(doc, wait, prompt, 1);
    controls(full, [], 1);
    assert.equal(full.querySelector('.md-pre').text, 'paint --blue');
    const excerpt = waitingQuestion(doc, { excerpt: prompt }, null, 1);
    controls(excerpt, [], 0);
    assert.ok(excerpt.querySelector('.fence-copy-unavailable'));
  }
});

test('1726 For you keeps code when the context repeats a plain question or title', () => {
  const doc = documentForCopy(escapeDocument());
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, reader: 'me', nameOf: () => 'Lee', colorOf: () => null, available: () => true,
    rows: new Map(), readRows: new Map(), listeners: new AbortController(), now: Date.now,
  });
  const draw = (text, body, title = 'Signs') => panel.drawRow({
    root_id: 'root', topic_id: 'trail', title, topic_title: 'Workshop',
    wait: { kind: 'ask', message_id: 'ask', ask_id: 'ask', author_id: 'lee',
      actor_id: 'me', text, ask_context: { revision: 1, body } },
  }).element;
  for (const tail of ['', '\n\nCheck `west`.']) {
    const card = draw('Use blue?', 'Use `blue`?' + tail);
    controls(card.querySelector('.agent-card-wait-source'), ['blue'], 0);
    assert.equal(card.querySelector('.for-you-context')?.textContent ?? '', tail ? 'Check west.' : '');
  }
  controls(draw('Decide?', 'Use `blue`?', 'Use blue?'), ['blue'], 0);
});
