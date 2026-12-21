import assert from 'node:assert/strict';
import test from 'node:test';
import { WikiPageFrame } from '../web/wiki-page-frame.mjs';
import { loadWikiPinnedFacts } from '../web/wiki-section-facts.mjs';
import { createSentences } from '../web/wiki-table-view.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function setup(id) {
  const doc = miniDocument();
  const host = doc.byId(id);
  host.ownerDocument = doc;
  const node = (tag, className = '', textContent = '') => {
    const element = Object.assign(doc.createElement(tag), { className, textContent });
    const elements = () => element.children.filter(child => typeof child === 'object');
    Object.defineProperties(element, {
      firstElementChild: { get: () => elements()[0] ?? null },
      lastElementChild: { get: () => elements().at(-1) ?? null },
      nextElementSibling: { get: () => {
        const siblings = element.parent?.children ?? [];
        return siblings.slice(siblings.indexOf(element) + 1).find(child => typeof child === 'object') ?? null;
      } },
      childElementCount: { get: () => elements().length },
    });
    element.contains = child => child === element || [...element.descendants()].includes(child);
    return element;
  };
  const frame = Object.assign(Object.create(WikiPageFrame.prototype), { doc, node });
  function openName(inRow) {
    const popup = node('div', 'wiki-fact-name-popover');
    let closed = false;
    inRow.append(popup);
    frame.closeName = () => {
      assert.equal(popup.isConnected, true, 'dismiss the popover before removing its trigger');
      popup.remove();
      closed = true;
      frame.closeName = null;
    };
    return () => closed;
  }
  return { host, node, frame, openName };
}

test('pinned facts dismiss only a name offer whose row is removed', async () => {
  const { host, node, frame, openName } = setup('pinned-facts');
  const panel = node('aside', 'wiki-pinned-facts');
  const values = node('dl', 'wiki-pinned-values');
  const reading = node('div', 'wiki-section-reading');
  panel.append(values);
  reading.append(panel);
  host.append(reading);
  const fact = { fact_id: 'one', fact_revision: 1, subject: 'Contact', words: 'Mira Lane',
    names: [{ name: 'Mira Lane', page_id: null }] };
  let items = [fact];
  let fail = false;
  const read = async () => {
    if (fail) throw new Error('Pinned facts unavailable');
    return { page: { id: 'page' }, items, next_cursor: null };
  };
  Object.assign(frame, {
    active: () => true,
    pageAbort: new AbortController(),
    section: 'About',
    card: { factOpener: fact => {
      const button = node('button', 'knowledge-fact-words', fact.words);
      button.dataset.factId = fact.fact_id;
      return button;
    } },
    writing: {},
    canPaintWikiList: async () => true,
    attachFactDiscussion: () => {},
    recoverQuestionActions: () => {},
    updateFactDiscussion: () => {},
    button: (label, onclick, className) => Object.assign(node('button', className, label), { onclick }),
  });
  const refresh = () => loadWikiPinnedFacts(frame, host, { page_id: 'page', section: 'About' }, read);
  await refresh();
  const figure = values.children[0];
  assert.equal(figure.querySelector('.wiki-fact-name')?.text, 'Mira Lane');
  assert.equal(figure.querySelector('.wiki-figure-name-fact')?.dataset.factId, fact.fact_id);
  const dismissed = openName(figure);
  await refresh();
  assert.equal(dismissed(), false);
  items = [{ ...fact, fact_revision: 2 }];
  await refresh();
  assert.equal(dismissed(), true);
  const dismissedOnError = openName(values.children[0]);
  fail = true;
  await refresh();
  assert.equal(dismissedOnError(), true);
  assert.deepEqual(values.children, []);

  fail = false;
  frame.writing = null;
  items = [{ ...fact, names: [{ name: 'Mira Lane', page_id: 'mira' }] }];
  await refresh();
  const linkedFigure = values.children[0];
  const nameLink = linkedFigure.querySelector('.wiki-fact-name-link');
  assert.equal(nameLink?.dataset.namedPage, 'mira');
  assert.equal(nameLink.getAttribute('role'), 'link');
  assert.equal(linkedFigure.querySelector('.wiki-figure-name-fact')?.dataset.wikiPictureRow, fact.subject);
});

test('Table sentences rerender when only a name link changes and dismiss the replaced offer', async () => {
  const { host, node, frame, openName } = setup('table-sentences');
  const page = { id: 'page' };
  const fact = { fact_id: 'one', fact_revision: 1, names: [{ name: 'Mira Lane', page_id: null }] };
  let items = [fact];
  const sentences = createSentences({
    host, page, section: 'About', wiki: { id: 'wiki' },
    renderSentences: (prose, facts) => {
      for (const row of facts) prose.append(node('span', '', row.names[0].page_id ?? 'Create offer'));
    },
    closeNames: () => frame.closeNameIn(host),
    readPage: async () => ({ page, items, next_cursor: null }),
    unavailable: () => assert.fail('The page remains accessible'),
  });
  const prose = host.querySelector('.wiki-table-sentences');
  prose.contains = element => [...prose.descendants()].includes(element);
  const refresh = () => sentences.update({ view: { rows: 'records' } }, false);
  await refresh();
  assert.equal(prose.text, 'Create offer');
  const dismissed = openName(prose.children[0]);
  await refresh();
  assert.equal(dismissed(), false);
  items = [{ ...fact, names: [{ name: 'Mira Lane', page_id: 'mira' }] }];
  await refresh();
  assert.equal(prose.text, 'mira');
  assert.equal(dismissed(), true);
  items = [fact];
  await refresh();
  assert.equal(prose.text, 'Create offer');
  const dismissedOnViewChange = openName(prose.children[0]);
  const changing = sentences.update({ view: { rows: 'pages' } }, false);
  assert.equal(dismissedOnViewChange(), true);
  assert.deepEqual(prose.children, []);
  assert.equal(host.hidden, true);
  await changing;
  assert.equal(prose.text, 'Create offer', 'the same fact is visible in the new scope');
});

test('page tables page through direct facts independently of linked rows and discard obsolete reads', async () => {
  const { host, node } = setup('section-facts');
  const page = { id: 'home' }, wiki = { id: 'wiki' }, section = 'Sites';
  const scope = { wiki_id: wiki.id, page_id: page.id, section };
  const table = { view: { kind: 'table' } };
  const reads = [];
  const sentences = createSentences({
    host, page, section, wiki,
    closeNames() {},
    readPage: async args => {
      reads.push(args);
      const items = args.page_subject ? [] : [{ fact_id: args.cursor ? 'second' : 'first', fact_revision: 1 }];
      return { page, items, next_cursor: args.cursor || !items.length ? null : ['more'] };
    },
    renderSentences: (prose, facts) => prose.append(...facts.map(fact => node('span', '', fact.fact_id))),
    unavailable: () => assert.fail('Access remains available'),
  });
  const prose = host.querySelector('.wiki-table-sentences');
  prose.contains = () => false;
  assert.deepEqual(reads, []);
  const first = await sentences.update(table, false);
  assert.equal(prose.text, 'first');
  assert.deepEqual(first.next_cursor, ['more']);
  await sentences.update(table, true);
  assert.deepEqual(reads, [scope], 'fetching linked rows leaves the sentence cursor alone');
  await host.querySelector('button').onclick();
  assert.equal(prose.text, 'firstsecond');
  assert.deepEqual(reads, [scope, { ...scope, cursor: ['more'] }]);
  let finish;
  const delayed = sentences.update(table, false, () => new Promise(resolve => { finish = resolve; }));
  await sentences.update({ view: { rows: 'records' } }, false);
  assert.deepEqual(reads.at(-1), { ...scope, page_subject: true });
  finish(first);
  await delayed;
  assert.equal(host.hidden, true);
  assert.deepEqual(prose.children, []);
  await sentences.update(table, false, async () => ({ page, items: [], next_cursor: null }));
  assert.equal(host.hidden, true, 'an empty section reserves no space above the page rows');
  assert.deepEqual(prose.children, []);
});

test('a marked name keeps the Read sentence’s existing accessible fact label', () => {
  const { frame, node } = setup('read-sentence');
  frame.writing = {};
  frame.button = (label, click, className) => Object.assign(node('button', className, label), { onclick: click });
  const fact = { words: 'Mira Lane arrives tomorrow.', names: [{ name: 'Mira Lane', page_id: null }] };
  const factControl = node('span');
  const sentence = frame.factWords(fact, 'wiki-prose-sentence', () => factControl);
  assert.equal(factControl.getAttribute('aria-label'), fact.words);
  assert.equal(sentence.querySelector('.wiki-fact-name').text, 'Mira Lane');
});
