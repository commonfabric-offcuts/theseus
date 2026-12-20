import assert from 'node:assert/strict';
import test from 'node:test';
import { openLinksWith } from '../web/links.mjs';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';
import { wikiFactParts, factLabel } from '../web/wiki-fact-words.mjs';
import { WikiPageFrame } from '../web/wiki-page-frame.mjs';
import { wikiTextPress } from '../web/wiki-section-facts.mjs';
import { WikiQuestionRow } from '../web/wiki-question-row.mjs';
import { renderView } from '../web/wiki-table-view.mjs';
import { bubble, document1178 } from './fixtures/angle_links_1178.mjs';

const query = '?topic=t1&wiki=wiki-cafe&page=kp-places';
const external = '[Book a lounge visit](https://www.nabicatcafe.com/rsvp)';
const internal = '[Nabi visit details on Places](' + query + ')';
const children = node => [node, ...node.childNodes.flatMap(children)];
const anchors = node => children(node).filter(child => child.tagName === 'A');

function setup(t) {
  const location = globalThis.location;
  globalThis.location = new URL('https://theseus.example/');
  const followed = [], opened = [];
  openLinksWith(route => followed.push(route));
  t.after(() => { globalThis.location = location; openLinksWith(null); });
  const doc = document1178();
  const card = Object.assign(Object.create(TopicKnowledge.prototype), {
    doc, card: { id: 'fact-card' }, showCard: id => opened.push(id),
  });
  const frame = Object.assign(Object.create(WikiPageFrame.prototype), {
    doc, card, writing: {}, node: card.node.bind(card), button: card.button.bind(card),
  });
  return { doc, card, frame, followed, opened };
}

test('Wiki links use message destinations and escapes, leaving surrounding syntax and unsupported schemes literal', t => {
  const { doc } = setup(t);
  const literal = '**plain** [bad](javascript:alert(1)) [data](data:text/plain,hello) [file](<file:///tmp/x>) ' +
    '[unknown](?missing=x) [mail](mailto:test@example.org) ' + '\x60[code](https://example.org)\x60';
  const content = doc.createElement('p');
  content.append(...wikiFactParts(doc, literal + ' [A \\] **label**](<https://example.org/a (b)>) ' +
    '[Map](<' + query + '>) https://example.org/test(1).'));
  assert.equal(content.textContent, literal + ' A ] label Map https://example.org/test(1).');
  assert.deepEqual(anchors(content).map(a => a.href), ['https://example.org/a%20(b)', query, 'https://example.org/test(1)']);
  assert.equal(factLabel(wikiFactParts(doc, '[Map](<' + query + '>)')), 'Map');
  assert.equal(factLabel(wikiFactParts(doc, 'Plain **fact**')), 'Plain **fact**');
});

test('CRLF before and between links keeps the surrounding amount, label and tail intact', t => {
  const { frame } = setup(t);
  for (const tail of ['', '\r\nThen ' + internal + '\r\nPay $10.']) {
    const words = 'Visit\r\nFriday\r\nPay $5 [here](https://example.org/pay).' + tail;
    const expected = 'Visit\r\nFriday\r\nPay $5 here.' + tail.replace(internal, 'Nabi visit details on Places');
    const line = frame.factWords({ fact_id: 'cost', words }, 'wiki-value-words');
    assert.equal(line.textContent, expected);
    assert.equal(children(line).find(n => n.dataset?.factId === 'cost').getAttribute('aria-label'), 'View fact: ' + expected);
    assert.equal(anchors(line)[0].href, 'https://example.org/pay');
  }
});

test('rejected destinations remain literal and only mentions outside them can navigate', t => {
  const { frame } = setup(t);
  const names = [{ name: 'Places', page_id: 'kp-places' }];
  for (const rejected of ['[Contact](mailto:places@example.org)', '[Local](<file:///Places/a b>)',
    '[bad](javascript:alert(Places))', '[bad](data:text/plain,https://example.org/Places)']) {
    const words = 'See Places. ' + rejected;
    const line = frame.factWords({ fact_id: 'contact', words, names }, 'wiki-value-words');
    assert.equal(line.textContent, words);
    assert.deepEqual(children(line).filter(n => n.dataset?.namedPage).map(n => n.textContent), ['Places']);
    assert.equal(anchors(line).length, 0);
  }
});

test('Read and Questions match marked names outside links and label the fact with visible words', t => {
  const { frame, opened, followed } = setup(t);
  const fact = { fact_id: 'cafe', words: 'See Places. ' + external + ' or ' + internal,
    names: [{ name: 'Places', page_id: 'kp-places' }, { name: 'Nabi' }, { name: 'rsvp' }] };
  for (const prose of [true, false]) {
    const make = () => wikiTextPress(frame, 'wiki-prose-sentence', fact.words, () => opened.push(fact.fact_id));
    const line = frame.factWords(fact, prose ? 'wiki-prose-sentence' : 'wiki-question-words', prose ? make : null, prose);
    const opener = line.childNodes.find(node => node.dataset?.factId || node.getAttribute?.('role') === 'button');
    assert.equal(opener.getAttribute('aria-label'), 'View fact: See Places. Book a lounge visit or Nabi visit details on Places');
    assert.equal(children(line).filter(n => n.dataset?.namedPage).length, 1);
    assert.equal(children(line).filter(n => n.classList?.contains('wiki-fact-name')).length, 0);
    assert.equal(anchors(line).length, 2);
    assert.equal(anchors(opener).length, 0);
    assert.equal(bubble(anchors(line)[0], 'click').stopped, true);
    assert.equal(bubble(anchors(line)[1], 'click').defaultPrevented, true);
    assert.deepEqual(followed.at(-1), { kind: 'topic', id: 't1', wiki: 'wiki-cafe', wikiPage: 'kp-places' });
    assert.deepEqual(opened, []);
    opener.click = () => opener.onclick();
    line.onclick({ composedPath: () => [line] });
    assert.equal(opened.pop(), 'cafe');
  }
  const end = { ...fact, words: '[Finished!](https://example.org/no-period)' };
  assert.ok(!children(frame.factWords(end, 'wiki-prose-sentence', null, true)).some(n => n.className === 'wiki-fact-period'));
});

test('a fact made only of links keeps a separate card button, including linked facts and history', t => {
  const { card, opened } = setup(t);
  const line = card.factButton({ words: external + ' ' + internal, fact_id: 'visit', linked_from: {} }, 'knowledge-history-words');
  const button = line.childNodes.find(n => n.tagName === 'BUTTON');
  assert.equal(button.textContent, 'View fact');
  assert.equal(button.getAttribute('aria-controls'), 'fact-card');
  assert.equal(button.dataset.linkedFact, 'visit');
  assert.equal(anchors(line).length, 2);
  assert.equal(anchors(button).length, 0);
  button.onclick();
  assert.deepEqual(opened, ['visit']);
  const ordinary = card.factButton({ words: 'Unchanged', fact_id: 'plain' });
  assert.equal(ordinary.tagName, 'BUTTON');
  assert.equal(ordinary.textContent, 'Unchanged');
});

test('table cells keep bare URL punctuation outside the anchor and route prose to its own fact', t => {
  const { doc, opened } = setup(t);
  doc.head = doc.createElement('head');
  const host = doc.createElement('div');
  const section = renderView({ host, view: { columns: ['Site'] }, items: [{ page_id: 'p', name: 'Café',
    cells: [{ column: 'Site', values: [{ fact_id: 'site', value: 'Visit https://example.org/lobby.' }] }] }],
    openFact: id => opened.push(id) });
  assert.deepEqual(anchors(section).map(a => a.href), ['https://example.org/lobby']);
  const button = children(section).find(n => n.dataset?.factId === 'site');
  assert.equal(button.textContent, 'Visit');
  assert.equal(button.getAttribute('aria-label'), 'View fact: Visit https://example.org/lobby.');
  button.onclick();
  assert.deepEqual(opened, ['site']);
});

test('record details, lists and answers never open the fact from a link, even after refresh', t => {
  const { doc, frame, opened, followed } = setup(t);
  doc.head = doc.createElement('head');
  const host = doc.createElement('div');
  const value = { fact_id: 'when', value: external + ' or ' + internal };
  const records = layout => renderView({ host, view: { columns: ['Visit'], rows: 'records', layout }, items: [
    { name: 'Nabi', subject_key: 'nabi', cells: [{ column: 'Visit', values: [value] }] },
  ], openFact: id => opened.push(id) });
  const list = records('list');
  const table = records('table');
  const summary = children(table).find(n => n.className === 'wiki-record-mobile-detail');
  const question = Object.assign(Object.create(WikiQuestionRow.prototype), { frame, doc });
  const answer = question.answerButton(value);
  assert.equal(question.answerButton(value, answer), answer);
  for (const row of [list, answer, summary]) {
    const opener = row === summary ? row.parentNode.firstChild : children(row).find(n => n.dataset?.factId === 'when');
    const group = row === summary ? row : opener.parentNode;
    assert.equal(anchors(group).length, 2);
    assert.equal(anchors(opener).length, 0);
    opener.click = () => opener.onclick();
    for (const link of anchors(group)) {
      assert.equal(bubble(link, 'click').stopped, true);
      // Even if a link lets the event bubble, the group must leave it alone.
      group.onclick({ composedPath: () => [link, group] });
    }
    assert.equal(followed.pop().wikiPage, 'kp-places');
    assert.deepEqual(opened, []);
    group.onclick({ composedPath: () => [group] });
    assert.equal(opened.pop(), 'when');
  }
  const plain = question.answerButton({ fact_id: 'when', value: 'Friday' }, answer);
  assert.equal(plain.tagName, 'BUTTON');
  assert.equal(plain.textContent, 'Answered · Friday');
});
