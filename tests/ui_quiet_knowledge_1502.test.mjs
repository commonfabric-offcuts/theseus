import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function home(outcome = false) {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  doc.defaultView = { matchMedia: () => ({ matches: false }) };
  const host = doc.byId('topic-knowledge');
  host.ownerDocument = doc;
  return new TopicKnowledge({ host, topic: { id: 'topic', workspace_id: 'work' }, current: () => true,
    wikiWriting: { bootstrap: { actor: 'reader' } },
    outcome: outcome && { makePage: () => ({ setAvailable() {} }), openTag() {} } });
}

const keeper = { id: 'keeper', name: 'River keeper' };
const wiki = (id, name) => ({ id, name, keeper, purpose: 'keeps', fact_count: 1 });
const page = { topic_id: 'topic', items: [wiki('one', 'River trail'), wiki('two', 'Trail bridges'),
  wiki('three', 'Summer jobs')], wiki_count: 3, can_create: true };

for (const outcome of [false, true]) {
  test((outcome ? 'Outcome' : 'Topic') + ' Knowledge counts facts and wikis and puts All facts after materials', () => {
    const panel = home(outcome);
    panel.topicTitle = 'River crew';
    panel.factCount = 1;
    panel.wikiCount = 0;
    panel.paintSummary();
    assert.equal(panel.summary.textContent, '1 fact · 0 wikis');
    panel.factCount = 5;
    panel.wikiCount = 1;
    panel.unplaced = 2;
    panel.paintSummary();
    assert.equal(panel.summary.textContent, '5 facts · 1 wiki');
    assert.equal(panel.allCount.textContent, outcome ? '· 5 · 2 not in a wiki yet ›' : '· 5 · by subject · 2 not in a wiki yet ›');
    const order = panel.home.children;
    assert.equal(order[order.indexOf(panel.allFacts) - 1], panel.resources.parent);
    if (outcome) assert.equal(order[order.indexOf(panel.allFacts) + 1], panel.outcomeSections.tags.section);
  });
}

test('wiki tiles keep the full accessible name, Learns, keeper, count and discussion mark', async () => {
  const panel = home();
  const name = '🗺 Trail ' + 'x'.repeat(292);
  const item = { ...wiki('one', name), purpose: 'learns', fact_count: 0 };
  await panel.loadWikis(null, () => ({ ...page, items: [item], wiki_count: 1 }));
  const tile = panel.wikiRows.children[0].querySelector('.topic-wiki-choice');
  assert.equal(tile.getAttribute('aria-label'), name + ' Learns');
  assert.equal(tile.getAttribute('aria-describedby'), tile.querySelector('.topic-wiki-meta').id);
  assert.equal(tile.querySelector('.topic-wiki-meta').text, 'Learns · River keeper · 0 facts');
  assert.equal(tile.querySelector('.topic-pin-icon').getAttribute('aria-hidden'), 'true');
  assert.equal(tile.querySelector('.topic-wiki-book').dataset.initials, '🗺T');
  assert.equal(tile.querySelector('.topic-wiki-label').text, name);
  assert.equal(tile.querySelector('.discussion-unread').hidden, true);
  assert.equal(panel.newWikiButton.text, '+New wiki');
});

test('More wikis reveals the local overflow before paging and keeps the full count and creation tile', async () => {
  const panel = home(true);
  panel.wikiSlots = 3;
  const reads = [];
  panel.read = async (name, args) => {
    reads.push([name, args]);
    if (args.cursor) return { workspace_id: 'work', items: [wiki('four', 'Boats')] };
    return { ...page, workspace_id: 'work', wiki_count: 4, next_cursor: ['t', 'three'] };
  };
  await panel.loadWikis();
  const rows = panel.wikiRows.children;
  assert.deepEqual(rows.map(row => row.hidden), [false, false, true]);
  assert.equal(panel.wikiMore.hidden, false);
  await panel.wikiMore.onclick();
  assert.equal(panel.doc.activeElement, rows[2].querySelector('.topic-wiki-choice'));
  assert.equal(reads.length, 1);
  assert.equal(panel.wikiMore.hidden, false);
  await panel.wikiMore.onclick();
  assert.deepEqual(reads[1], ['outcome_knowledge_wikis', { workspace_id: 'work', cursor: ['t', 'three'] }]);
  assert.equal(panel.wikiMore.hidden, true);
  assert.equal(panel.newWikiButton.hidden, false);
  assert.equal(panel.wikiCount, 4);
  assert.equal(panel.wikiRows.childElementCount, 4);
});

test('a read-only shelf uses all its slots and narrowing keeps a focused tile visible', async () => {
  const panel = home();
  panel.wikiSlots = 3;
  await panel.loadWikis(null, () => ({ ...page, can_create: false }));
  assert.equal(panel.newWikiButton.hidden, true);
  assert.equal(panel.wikiMore.hidden, true);
  const last = panel.wikiRows.children[2].querySelector('.topic-wiki-choice');
  last.focus();
  panel.wikiSlots = 2;
  panel.fitWikis();
  assert.equal(last.hidden, false);
  assert.equal(panel.wikiMore.hidden, true);
});

test('a refresh that moves a focused wiki into the overflow keeps it visible and focused', async () => {
  const panel = home();
  panel.wikiSlots = 3;
  await panel.loadWikis(null, () => ({ ...page, items: [...page.items, wiki('four', 'Boats')], wiki_count: 4 }));
  panel.wikiRows.children[0].querySelector('.topic-wiki-choice').focus();
  // Like a browser, ignore focus() on a hidden element.
  const button = panel.button.bind(panel);
  panel.button = (...args) => {
    const tile = button(...args);
    const focus = tile.focus.bind(tile);
    tile.focus = () => { if (!tile.hidden) focus(); };
    return tile;
  };
  await panel.loadWikis(null, () => ({ ...page, items: [...page.items].reverse() }));
  const moved = panel.wikiRows.children[2].querySelector('.topic-wiki-choice');
  assert.equal(panel.doc.activeElement, moved);
  assert.equal(moved.hidden, false);
  assert.equal(panel.wikiMore.hidden, true);
});

test('a resize keeps Retry wikis available until the read succeeds, then folds the shelf', async () => {
  const panel = home();
  let reads = 0;
  panel.read = async () => {
    if (!reads++) throw Error('Temporarily unavailable');
    return page;
  };
  await panel.loadWikis();
  panel.wikiSlots = 3;
  panel.fitWikis();
  assert.equal(panel.wikiMore.hidden, false);
  assert.equal(panel.wikiMore.textContent, 'Retry wikis');
  await panel.wikiMore.onclick();
  assert.equal(panel.wikiMore.textContent, 'More wikis');
  assert.equal(panel.wikiRows.children[2].hidden, true);
  await panel.wikiMore.onclick();
  assert.equal(panel.wikiRows.children[2].hidden, false);
  assert.equal(reads, 2);
});

test('More wikis shows the next page in one press when the first fits, and focuses its first tile', async () => {
  const panel = home(true);
  panel.wikiSlots = 4;
  const cursor = ['t', 'three'];
  panel.read = async (_name, args) => args.cursor
    ? { workspace_id: 'work', items: [wiki('four', 'Boats'), wiki('five', 'Ferries')] }
    : { ...page, workspace_id: 'work', wiki_count: 5, next_cursor: cursor };
  await panel.loadWikis();
  assert.equal(panel.wikiRows.children.filter(row => !row.hidden).length, 3);
  assert.equal(panel.wikiMore.hidden, false);
  panel.wikiMore.focus();
  await panel.wikiMore.onclick();
  assert.equal(panel.wikiRows.children.filter(row => !row.hidden).length, 5);
  assert.equal(panel.wikiMore.hidden, true);
  assert.equal(panel.doc.activeElement?.dataset.wikiId, 'four');
  assert.equal(panel.newWikiButton.hidden, false);
});

test('loading the last wiki page respects focus moved to another control during the read', async () => {
  const panel = home(true);
  panel.wikiSlots = 4;
  panel.read = async (_name, args) => {
    if (!args.cursor) return { ...page, workspace_id: 'work', wiki_count: 4, next_cursor: ['t', 'three'] };
    panel.newWikiButton.focus();
    return { workspace_id: 'work', items: [wiki('four', 'Boats')] };
  };
  await panel.loadWikis();
  panel.wikiMore.focus();
  await panel.wikiMore.onclick();
  assert.equal(panel.wikiRows.children[3].hidden, false);
  assert.equal(panel.doc.activeElement, panel.newWikiButton);
});

test('a topic without wikis only opens its fact list on request', () => {
  const panel = home();
  panel.wikiCount = 0;
  for (const n of [0, 3]) {
    panel.factCount = panel.unplaced = n;
    panel.paintSummary();
    panel.paintHomeView();
    assert.equal(panel.home.dataset.view, 'cards');
    assert.equal(panel.allCount.textContent, n ? '· 3 · by subject ›' : '· 0 ›');
    panel.showFacts(true, false);
    assert.equal(panel.home.dataset.view, 'facts');
    assert.ok(!panel.factsBack.hidden);
    panel.showFacts(false, false);
  }
});
