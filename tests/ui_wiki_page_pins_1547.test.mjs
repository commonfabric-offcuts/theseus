import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicPins } from '../web/topic-pins.mjs';
import { WikiHeaderActions } from '../web/wiki-header-actions.mjs';
import { notebookMenuItems } from '../web/notebook-page.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const workspace = 'w1', topic = 'conversation', id = 'kp-pier';
const pin = { id, kind: 'wiki_page', title: 'West Pier', page_kind: 'Guide', page_topic_id: 't1', photo: null };
const page = { id, name: pin.title, kind: pin.page_kind, state: 'current', workspace_id: workspace, topic_id: 't1' };
const answer = { page, items: [{ section: 'Walks', words: 'Meet at the landing.' }], next_cursor: null };
const link = '?topic=t2&wiki=wiki-current&page=' + id;

async function setup(t) {
  const doc = miniDocument(), host = doc.byId('pins');
  host.ownerDocument = doc;
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
  doc.defaultView = new EventTarget();
  doc.visibilityState = 'visible';
  const state = { reads: [], writes: [], opened: [], summary: [pin], page: answer, link };
  const pins = new TopicPins({ host, workspaceId: workspace, topicId: topic, bootstrap: { instance_id: 'test' },
    current: () => true, run: job => job(), openWikiPage: route => state.opened.push(route),
    read: async (name, args) => {
      state.reads.push([name, args]);
      const result = name === 'topic_pins' ? { topic_id: topic, pins: state.summary }
        : name === 'internal_link' ? { link: state.link } : await state.page;
      return { instance_id: 'test', ...result };
    },
    send: async (target, args) => {
      state.writes.push([target, args]);
      state.summary = args.pinned ? [pin] : [];
      return { status: 'committed' };
    },
  });
  t.after(() => pins.dispose());
  await pins.start();
  return { pins, state, row: [...pins.rows.values()][0] };
}

test('the wiki header and popped-out Notes identify the wiki page, ordinary Notebook pages keep their kind', async t => {
  const { pins, state } = await setup(t);
  const context = { page, writing: { workspaceId: workspace, wikiPagePinItems: (...args) => pins.wikiPageItems(...args) },
    links: { items: () => [{ label: 'Copy link' }] } };
  const header = () => WikiHeaderActions.prototype.items.call(context, false);
  assert.deepEqual(header().map(item => item.label), ['Unpin', 'Copy link']);
  await header()[0].act();
  const notes = wikiPageId => notebookMenuItems({ wikiPageId, item: 'note-id', drafted: () => false,
    writing: { pageState: {} }, ownerScope: () => ({ kind: 'workspace', id: workspace }),
    pagePinItems: (item, scope, wiki) => wiki ? pins.wikiPageItems(wiki, scope.id) : pins.pageItems(item, scope, workspace),
  });
  assert.equal(notes()[0].key, 'pin-page');
  assert.equal(notes(id)[0].label, 'Pin to top');
  await notes(id)[0].act();
  assert.deepEqual(state.writes, [false, true].map(pinned => [{ topic_id: topic, page_id: id }, { kind: 'wiki_page', pinned }]));
  assert.deepEqual(pins.wikiPageItems(id, 'elsewhere'), []);
  context.page = null;
  assert.deepEqual(header().map(item => item.label), ['Copy link']);
});

test('a folded wiki needs only the summary, opens current facts and resolves the readable wiki on demand', async t => {
  const { row, state } = await setup(t);
  assert.equal(row.button.getAttribute('aria-label'), 'West Pier, Guide');
  assert.equal(row.caption.text, 'Guide');
  assert.equal(row.thumb.hidden, true);
  assert.equal(row.sheet, undefined);
  assert.deepEqual(state.reads, [['topic_pins', { topic_id: topic }]]);
  await row.button.onclick();
  assert.match(row.panel.text, /WalksMeet at the landing\./);
  assert.equal(state.reads[1][0], 'knowledge_page');
  assert.equal(state.reads[1][1].page_id, id);
  await row.panel.querySelector('.topic-pin-page-foot').querySelector('button').onclick();
  assert.deepEqual(state.reads[2], ['internal_link', { kind: 'wiki_page', id }]);
  assert.deepEqual(state.opened, [{ kind: 'topic', id: 't2', wiki: 'wiki-current', wikiPage: id }]);
  state.link = '?topic=t1&wiki=wiki-other&page=kp-other';
  await assert.rejects(row.panel.querySelector('.topic-pin-launch').onclick(), /could not be confirmed/);
  assert.equal(state.opened.length, 1);
});

test('a folded or retired page ignores late reads and never displays a misbound page', async t => {
  const { row, state, pins } = await setup(t);
  let complete;
  state.page = new Promise(resolve => { complete = resolve; });
  const opening = row.button.onclick();
  await row.fold.onclick();
  complete(answer);
  await opening;
  assert.equal(row.panel.text, '');
  for (const replacement of [{ state: 'retired' }, { id: 'kp-other' }, { workspace_id: 'w2' }, { topic_id: 't3' }]) {
    state.page = { ...answer, page: { ...page, ...replacement } };
    await row.button.onclick();
    assert.doesNotMatch(row.panel.text, /Meet at the landing/);
    assert.match(row.panel.text, /no longer available/);
    await row.fold.onclick();
  }
  state.summary = [];
  await pins.refresh();
  assert.equal(row.host.isConnected, false);
});

test('workspace commits refresh the strip and matching page changes refresh an open panel', async t => {
  const { pins, row, state } = await setup(t);
  const schedule = [];
  pins.schedule = () => schedule.push(true);
  await row.button.onclick();
  pins.changed({ resource_kind: 'knowledge_page', resource_id: 'kp-other' });
  assert.deepEqual(schedule, []);
  pins.changed({ resource_kind: 'knowledge_page', resource_id: id });
  assert.equal(row.refreshPanel, true);
  assert.deepEqual(schedule, [true]);
  state.summary = [{ ...pin, title: 'North Pier' }];
  state.page = { ...answer, page: { ...page, name: 'North Pier' } };
  await pins.refresh();
  assert.equal(row.heading.text, 'North Pier');
  pins.changed({ resource_kind: 'linked_knowledge', resource_id: 'elsewhere' });
  assert.equal(schedule.length, 1);
  pins.changed({ resource_kind: 'linked_knowledge', resource_id: workspace });
  assert.equal(row.refreshPanel, true);
  assert.equal(schedule.length, 2);
  pins.workspaceChanged();
  assert.equal(schedule.length, 3);
  state.summary = [];
  await pins.refresh();
  assert.equal(pins.host.hidden, true);
  pins.workspaceChanged();
  assert.equal(schedule.length, 3);
});
