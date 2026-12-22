import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { SingleDossierView } from '../web/single-dossier.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';
import { dossierMap } from '../web/wheelhouse-map.mjs';

function opening() {
  const dock = { hasFullRows: false };
  const view = new SingleDossierView({ dock });
  view.starting = Symbol();
  const page = { topic_id: 'trail', commit_seq: 17, oldest_unread: null,
    unread_dossier_id: null, next_cursor: [5, 4, 3], counts: { open: 44, wait_counts: { questions: 0 } } };
  return { view, page };
}

test('a quiet snapshot releases only its own landing, never a partial queue', () => {
  const { view, page } = opening();
  assert.equal(view.waitingForCenter, true);
  assert.ok(view.quietAtOpen(page, { topicId: 'trail' }));
  view.quietOpening = { visit: view.starting, counts: page.counts };
  assert.equal(view.waitingForCenter, false);
  assert.equal(view.loading, true);
  assert.equal(view.dock.hasFullRows, false);
  view.starting = Symbol();
  assert.equal(view.waitingForCenter, true);
  view.starting = null;
  assert.equal(view.waitingForCenter, true);
  view.dock.hasFullRows = true;
  assert.equal(view.waitingForCenter, false);
});

test('a partial feed without topic-wide proof cannot rule out a later question or unread row', () => {
  const { view, page } = opening();
  const options = { topicId: 'trail' };
  assert.equal(view.quietAtOpen(null, options), false);
  for (const change of [
    { commit_seq: null }, { topic_id: 'elsewhere' }, { counts: {} }, { counts: { open: 44, wait_counts: { questions: 1 } } },
    { counts: { wait_counts: { questions: 0 } } },
    { oldest_unread: { id: 'later' } }, { oldest_unread: undefined }, { unread_dossier_id: 'later' },
    { next_cursor: null },
  ]) assert.equal(view.quietAtOpen({ ...page, ...change }, options), false, JSON.stringify(change));
});

test('saved, addressed and pending return paths retain the ordinary selection', () => {
  for (const state of [{ explicit: 'last' }, { saved: { root: 'last' } }, { returning: {} },
    { arriving: () => true }, { root: 'here' }]) {
    const { view, page } = opening();
    const { explicit, saved, ...fields } = state;
    Object.assign(view, fields);
    assert.equal(view.quietAtOpen(page, { topicId: 'trail', explicit, saved }), false);
  }
});

test('the opening count reserves the full map without links until authoritative rows arrive', () => {
  const node = (tag, className, textContent) => ({
    tag, className, textContent, dataset: {}, ownerDocument: {}, children: [],
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this[name] = value; },
  });
  const section = node('section'), openCount = node('span');
  const update = dossierMap(section, { node, openCount, link: (_, label, style) => node('a', style, label) });
  update(null, 41);
  const [heading, grid] = section.children;
  assert.equal(heading.textContent, 'Dossiers · 41');
  assert.equal(openCount.textContent, ' · 41 open dossiers');
  assert.equal(grid['aria-hidden'], 'true');
  assert.equal(grid.children.length, 10);
  assert.ok(grid.children.every(slot => slot.tag === 'span'));
  update(Array.from({ length: 41 }, (_, i) => ({ root_id: 'root-' + i, title: 'Plan ' + i })));
  const filled = section.children[1];
  assert.deepEqual(filled.children.map(el => el.dataset.size), grid.children.map(el => el.dataset.size));
  assert.equal(filled.children.at(-1).tag, 'button');
  assert.equal(filled.children.at(-1).textContent, '+32 in Dossiers');
  assert.equal(filled['aria-hidden'], undefined);
});

test('finishing a visible early summary fills in the map once without repeating the read', () => {
  const rows = [{ root_id: 'late' }], maps = [];
  let reads = 0;
  const wheelhouse = new TopicWheelhouse({ bootstrap: { authority: {} }, context: () => ({ rows }) });
  const host = { childNodes: [], replaceChildren(...children) { this.childNodes = children; } };
  wheelhouse.refresh = () => reads++;
  wheelhouse.show(host, host, { opening: true });
  wheelhouse.card = {};
  wheelhouse.updateMap = list => maps.push(list);
  wheelhouse.show(host, { childNodes: ['completed'] });
  assert.equal(reads, 1);
  assert.deepEqual(maps, [rows]);
  assert.deepEqual(host.childNodes, ['completed']);
});

test('a dropped early summary retries after the list, an active read keeps its updated fallback', () => {
  for (const pending of [false, true]) {
    const wheelhouse = new TopicWheelhouse({ bootstrap: { authority: {} } });
    const host = { childNodes: [], replaceChildren() {} };
    let reads = 0;
    wheelhouse.refresh = () => reads++;
    wheelhouse.show(host, host, { opening: true });
    wheelhouse.visit.pending = pending;
    wheelhouse.show(host, { childNodes: ['completed'] });
    assert.equal(reads, pending ? 1 : 2);
    assert.deepEqual(wheelhouse.visit.fallback, ['completed']);
  }
});

test('a confirmed empty read-only opening needs no retry when the list arrives', async () => {
  for (const listFirst of [false, true]) {
    let reads = 0;
    const heading = {}, ownerDocument = miniDocument();
    let summary;
    const host = { isConnected: true, ownerDocument, after(card) { summary = card; }, firstChild: heading, childNodes: [heading],
      replaceChildren(...children) { this.childNodes = children; this.firstChild = children[0]; } };
    const wheelhouse = new TopicWheelhouse({ bootstrap: { authority: {} }, topicId: 'trail',
      current: () => true, authority: () => ({ authority_id: 'test', authority_epoch: 1 }),
      context: () => ({ readOnly: true }),
      read: async () => { reads++; return { topic_id: 'trail', pulse: null, asks: [] }; },
    });
    wheelhouse.show(host, host, { opening: true });
    if (!listFirst) await new Promise(resolve => setImmediate(resolve));
    wheelhouse.show(host);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.equal(wheelhouse.visit.pending, false);
    assert.match(summary.text, /No summary of this topic yet.*All clear/);
    assert.deepEqual(summary.querySelectorAll('button').map(button => button.text), ['Dive deeper ›']);
  }
});

test('a failed early read that outlives the list retries once, never after its host retires', async () => {
  for (const retire of [false, true]) {
    let release, reads = 0;
    const host = { isConnected: true, ownerDocument: miniDocument(), after() {}, childNodes: [], replaceChildren(...children) { this.childNodes = children; } };
    const wheelhouse = new TopicWheelhouse({ bootstrap: { authority: {} }, topicId: 'trail',
      current: () => true, authority: () => ({ authority_id: 'test', authority_epoch: 1 }),
      read: async () => {
        if (++reads === 1) await new Promise(resolve => { release = resolve; });
        throw Error('Offline');
      },
    });
    wheelhouse.show(host, host, { opening: true });
    wheelhouse.show(host, { childNodes: ['completed'] });
    assert.equal(reads, 1);
    if (retire) wheelhouse.clear();
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, retire ? 1 : 2);
    assert.deepEqual(host.childNodes, ['completed']);
  }
});

test('a new question on page one retires the early summary before opening the dossier', async () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const start = app.slice(app.indexOf('async function startSingleDossier('),
    app.indexOf('async function refreshDossierViewPreference('));
  const { view, page } = opening();
  const calls = [];
  view.preference = { enabled: true, revision: 1 };
  view.workflow = { changed() {}, next: rows => rows[0]?.root_id };
  view.dock.queueRows = items => items;
  view.dock.loadForCenter = async choose => {
    assert.equal(view.waitingForCenter, false);
    assert.equal(await choose({ topic_id: 'trail', commit_seq: 18, counts: { open: 44 },
      items: [{ root_id: 'question', wait_counts: { questions: 1 } }], next_cursor: [12, 3, 1] }, () => true), true);
    return null;
  };
  view.open = async root => {
    assert.equal(view.waitingForCenter, true);
    calls.push(root);
    return true;
  };
  await runInNewContext(start + '\nstartSingleDossier({ openingPage })', {
    singleDossier: view, openDossiers: view.dock, openingPage: page, topic: { id: 'trail' },
    landingSerial: 0, listAccessEpoch: 1, canReadOpenDossiers: () => true,
    document: { visibilityState: 'visible' },
  });
  assert.deepEqual(calls, ['question']);
  assert.equal(view.quietOpening, null);
});
