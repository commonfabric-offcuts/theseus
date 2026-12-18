import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConceptView } from '../web/wiki-concept.mjs';
import { ResearchHome } from '../web/wiki-research-home.mjs';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';
import { WikiPageFrame } from '../web/wiki-page-frame.mjs';

test('a Find out update link keeps the Wiki and page in its topic route', () => {
  const route = { kind: 'topic', id: 't1', wiki: 'wiki-tides', wikiPage: 'kp-tide' };
  const href = '/?topic=t1&wiki=wiki-tides&page=kp-tide';
  assert.equal(routeHref(route), href.slice(1));
  assert.deepEqual(parseRoute(new URL(href, 'https://test.example')), route);
  assert.deepEqual(parseRoute(new URL(href.replace('&page=', '&wiki_page='), 'https://test.example')), route);
  assert.throws(() => parseRoute(new URL(href + '&message=m-other', 'https://test.example')));
});

test('a concept source refresh leaves an open discussion when its draft cannot close', async () => {
  const list = { dataset: {}, contains: () => false, replaceChildren: () => assert.fail('the draft host was replaced') };
  let statusRemoved = false;
  const frame = {
    doc: {}, card: {}, canPaintWikiList: async () => true,
    discussions: { closeIn: host => { assert.equal(host, list); return false; } },
  };
  await loadConceptView(frame, {
    page: { id: 'tides' }, section: 'Sources', list, cursor: null,
    read: async () => ({ page_id: 'tides', items: [], next_cursor: null }),
    current: () => true, status: { remove: () => { statusRemoved = true; } },
  });
  assert.equal(statusRemoved, true);
});

test('a concept page stays in its opening state while the tab module loads', async () => {
  const page = { id: 'kp-tides', kind: 'concept' };
  let wanted = true;
  const frame = {
    wiki: { id: 'wiki-tides', purpose: 'learns' },
    active: () => true,
    contents: new Map(),
    search: { query: 'Tides' },
    isResearchHomePage: () => false,
    closePage: () => {},
    node: () => ({ setAttribute() {} }),
    pageBody: { replaceChildren() {} },
    view: async () => ({ page }),
  };
  const opening = WikiPageFrame.prototype.openPageContent.call(
    frame, page.id, false, null, null, false, { current: () => wanted });
  await Promise.resolve();
  try {
    assert.equal(frame.pageId, page.id);
    assert.equal(frame.page, null, 'refresh cannot mistake the pending module for a mounted page');
  } finally {
    wanted = false;
    assert.equal(await opening, false);
  }
});

test('an interrupted digest jump does not report that the question was resolved', async () => {
  const group = { items: new Map(), cursor: 'second page' };
  const home = {
    groups: new Map([['open_questions', group]]), active: () => true,
    loadStatus: { textContent: '' }, snapshot: null, more: async () => false,
  };
  const review = () => ResearchHome.prototype.reviewContested.call(home, 'q-tides', () => true);
  assert.equal(await review(), null);
  home.snapshot = 'home loaded';
  assert.equal(await review(), null);
  group.cursor = null;
  assert.equal(await review(), false);
});

test('a digest can focus the contested opening question in the headline', async () => {
  const opening = { id: 'q-opening', status: 'contested' };
  const group = { items: new Map(), cursor: 'second page' };
  let focuses = 0;
  const headline = {
    isConnected: true,
    focus: () => { focuses++; },
    scrollIntoView: () => {},
  };
  const home = {
    groups: new Map([['open_questions', group]]), active: () => true,
    loadStatus: { textContent: '' }, snapshot: 'home loaded',
    openingQuestion: opening, headline,
    more: async () => assert.fail('the opening question is already loaded'),
  };
  const review = id => ResearchHome.prototype.reviewContested.call(home, id, () => true);
  assert.equal(await review(opening.id), true);
  assert.equal(await review(null), true);
  opening.status = 'answered';
  assert.equal(await review(opening.id), false);
  assert.equal(focuses, 2);
});
