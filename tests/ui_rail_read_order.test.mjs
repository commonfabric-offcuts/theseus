import { KnowledgeShelf } from '../web/knowledge-shelf.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RailReadOrder } from '../web/rail-read-order.mjs';
import { reloader } from '../web/live.mjs';
import { SECTIONS, ThingsRail } from '../web/things-rail.mjs';
import { DossierTagPanel } from '../web/dossier-tag-panel.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

const pending = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const turn = () => new Promise(resolve => setImmediate(resolve));

test('a refused rail message read drains its image read before a queued pass', async () => {
  const order = new RailReadOrder(), image = pending(), firstImage = pending(), calls = [];
  const rail = Object.assign(Object.create(ThingsRail.prototype), {kept: new Map()});
  const place = {id: 'target', version: 1};
  let messageReads = 0, imageReads = 0;
  const view = async name => {
    calls.push(name);
    if (name === 'topic_messages' && ++messageReads === 1) throw Error('The read was refused.');
    if (name === 'topic_images' && ++imageReads === 1) {
      firstImage.resolve();
      await image.promise;
    }
    return {items: []};
  };
  const reload = reloader(() => order.whileVisible(() => rail.readPlace(view, place, 24)));
  const first = reload();
  await firstImage.promise;
  const second = reload();
  const passive = order.defer(() => calls.push('passive'));
  try {
    await turn();
    assert.deepEqual(calls, ['topic_messages', 'topic_images']);
    assert.equal(rail.kept.has(place.id), false);
  } finally {
    image.resolve();
    await Promise.all([first, second, passive]);
  }
  assert.deepEqual(calls.filter(name => name !== 'passive'), ['topic_messages', 'topic_images', 'topic_messages', 'topic_images']);
  assert.equal(calls.filter(name => name === 'passive').length, 1);
  assert.ok(rail.kept.has(place.id));
});

test('visible sections run before the recorded-action and dimming requests from the same commit', async () => {
  const order = new RailReadOrder(), calls = [];
  const later = order.defer(() => calls.push('recorded action'));
  const dim = order.defer(() => calls.push('dimming'));
  const rail = order.whileVisible(() => { calls.push('Notebook', 'Links'); });
  await Promise.all([later, dim, rail]);
  assert.deepEqual(calls, ['Notebook', 'Links', 'recorded action', 'dimming']);
});

test('visible pagination gaps retain priority while a pass is open', async () => {
  const order = new RailReadOrder(), calls = [], next = pending();
  const rail = order.whileVisible(async () => {
    calls.push('Links page 1');
    await next.promise;
    calls.push('Links page 2');
  });
  const secondary = order.defer(() => calls.push('dimming'));
  await turn();
  assert.deepEqual(calls, ['Links page 1']);
  next.resolve();
  await Promise.all([rail, secondary]);
  assert.deepEqual(calls, ['Links page 1', 'Links page 2', 'dimming']);
});

test('1353 Knowledge combines shared links while the ordinary rail keeps pull requests separate', () => {
  const rows = ['PR', 'WEB', 'PREVIEW'].map(kind => ({ kind, url: 'https://example.org/' + kind, topic_first: true }));
  rows.push({ ...rows[0], topic_first: false });
  const rendered = {};
  const rail = Object.assign(Object.create(ThingsRail.prototype), {
    handles: { bootstrap: {}, sharedLinks: { rows } }, doc: {}, nothing: {},
    notebookFrom: null, filesFrom: null, buildFrom: null,
    sections: new Map(SECTIONS.map(([key]) => [key, { details: {}, body: {} }])),
    links: { section(items) { rendered.links = items.map(row => row.kind); }, focusKey() {}, restoreFocus() {} },
    linkSection(items) { rendered.prs = items.map(row => row.href); },
  });
  rail.paint({});
  assert.deepEqual(rendered, { links: ['WEB', 'PREVIEW'], prs: [rows[0].url] });
  rail.knowledgeResources = { contains: () => false };
  rail.paint({});
  assert.deepEqual(rendered, { links: ['PR', 'WEB', 'PREVIEW'], prs: [] });
  rail.knowledgeResources = null;
  rail.paint({});
  assert.deepEqual(rendered, { links: ['WEB', 'PREVIEW'], prs: [rows[0].url] });
});

const knowledgeFile = (topic, seq) => ({ topic_id: topic.id, cursor: [seq, 'file-' + seq],
  attachment: { id: 'file-' + seq }, source_ref: { kind: 'message', id: 'm-' + seq } });

function knowledgeFilesFixture() {
  const topic = { id: 'files', version: 1 };
  const continuation = [2, 'file-2'];
  const firstPage = Array.from({ length: 24 }, (_, i) => knowledgeFile(topic, 25 - i));
  const calls = [], started = pending(), release = pending();
  const rail = Object.assign(Object.create(ThingsRail.prototype), {
    doc: { visibilityState: 'visible' }, host: { getAttribute: () => null },
    holder: { removeAttribute() {} }, knowledgeResources: { isConnected: true },
    knowledgeFilesProgress: null, filesFrom: null, serial: 0, kept: new Map(),
    handles: { topic, view },
    shows: () => false, readNotebook: async () => null, paintReadStatus() {},
    paint(found) { this.lastFound = found; },
    clear() { this.lastFound = this.keptKnowledgeFiles = null; },
  });
  rail.reload = reloader(() => rail.load());
  return { rail, topic, calls, started, release };

  async function view(name, args) {
    if (name === 'topic_tools') return { linked: [] };
    assert.equal(name, 'topic_files');
    const version = topic.version;
    calls.push([version, args.cursor ?? null]);
    if (!args.cursor) return { topic_id: topic.id, items: firstPage, next_cursor: continuation, total: 25 };
    assert.deepEqual(args.cursor, continuation);
    started.resolve();
    await release.promise;
    return { topic_id: topic.id, items: [knowledgeFile(topic, 1)], next_cursor: null };
  }
}

function sparseKnowledgeFiles(...windows) {
  const fixture = knowledgeFilesFixture();
  const { rail, topic, calls } = fixture;
  rail.handles.view = async (name, { cursor }) => {
    if (name === 'topic_tools') return { linked: [] };
    assert.equal(name, 'topic_files');
    calls.push(cursor ?? null);
    const index = cursor ? windows.length - cursor[0] / 1000 : 0;
    const items = windows[index].map(seq => knowledgeFile(topic, seq));
    return { topic_id: topic.id, items, ...(!cursor && { total_at_least: items.length }),
      next_cursor: index + 1 === windows.length ? null : [(windows.length - index - 1) * 1000, null] };
  };
  return fixture;
}

test('1353 Files skips text-only windows, stops on a file and skips another gap on Show more', async () => {
  const { rail, calls } = sparseKnowledgeFiles([], [], [2800], [], [500]);
  await rail.reload();
  assert.deepEqual(calls, [null, [4000, null], [3000, null]]);
  assert.equal(rail.lastFound.filesCount.label, '1+');
  assert.deepEqual(rail.lastFound.imagesNext, [2000, null]);
  await rail.moreKnowledgeFiles({ disabled: false }, rail.lastFound.imagesNext, 1);
  assert.deepEqual(rail.lastFound.images.map(row => row.cursor[0]), [2800, 500]);
  assert.equal(rail.lastFound.filesCount.label, '2');
  assert.equal(rail.lastFound.imagesNext, null);
  assert.equal(calls.length, 5);
});

test('1353 Files bounds automatic work, resumes on request and caches the exhausted shelf', async () => {
  const { rail, calls } = sparseKnowledgeFiles([], [], [], [], [], [1]);
  await rail.reload();
  await rail.reload();
  assert.equal(calls.length, 4);
  assert.equal(rail.lastFound.filesCount.label, '');
  assert.deepEqual(rail.lastFound.imagesNext, [2000, null]);
  await rail.moreKnowledgeFiles({ disabled: false }, rail.lastFound.imagesNext, 0);
  await rail.reload();
  assert.deepEqual(calls.slice(4), [[2000, null], [1000, null]]);
  assert.equal(rail.lastFound.filesCount.label, '1');
  assert.equal(rail.lastFound.images[0].attachment.id, 'file-1');
});

test('1353 a confirmed empty Files shelf is distinct from one with unchecked older messages', async () => {
  const { rail, calls } = sparseKnowledgeFiles([], [], []);
  await rail.reload();
  assert.equal(calls.length, 3);
  assert.deepEqual(rail.lastFound.filesCount, { exact: true, count: 0, label: '0' });
  assert.equal(rail.lastFound.imagesNext, null);
});

test('1353 leaving Knowledge during an empty window stops the search before the next read', async () => {
  const { rail, calls, started, release } = sparseKnowledgeFiles([], [], [3]);
  const view = rail.handles.view;
  rail.handles.view = async (name, args) => {
    if (args.cursor) { started.resolve(); await release.promise; }
    return view(name, args);
  };
  const first = rail.reload();
  await Promise.race([started.promise, first]);
  rail.serial++;
  rail.knowledgeResources = null;
  release.resolve();
  await first;
  assert.deepEqual(calls, [null, [2000, null]]);
  assert.equal(rail.lastFound, undefined);
  assert.equal(rail.keptKnowledgeFiles, undefined);
});

function attachFileShelf(rail) {
  const shelf = rail.knowledgeShelf = Object.assign(Object.create(KnowledgeShelf.prototype), {
    rail, owner: {}, paint() {},
  });
  rail.paint = found => shelf.update(found, []);
  return shelf;
}

test('one Show all follows every exact Files cursor and reuses the completed read', async () => {
  const { rail, calls, release } = knowledgeFilesFixture();
  const shelf = attachFileShelf(rail);
  release.resolve();
  await rail.reload();
  assert.equal(shelf.files.length, 24);
  assert.equal(shelf.fileCount.label, '25');
  for (let i = 0; i < 2; i++) {
    await shelf.toggleAll();
    assert.equal(shelf.files.length, 25);
    assert.equal(shelf.files.at(-1).attachment.id, 'file-1');
    assert.equal(shelf.next, null);
    shelf.toggleAll();
  }
  assert.deepEqual(calls, [[1, null], [1, [2, 'file-2']]]);
});

test('an expanded shelf follows three exact Files pages on refresh but leaves a sparse search bounded', async () => {
  const { rail, topic, calls } = knowledgeFilesFixture();
  const shelf = attachFileShelf(rail);
  let count = 49, exact = true;
  rail.handles.view = async (name, { cursor }) => {
    if (name === 'topic_tools') return { linked: [] };
    assert.equal(name, 'topic_files');
    calls.push(cursor ?? null);
    const start = cursor ? cursor[0] - 1 : count;
    const items = Array.from({ length: Math.min(start, 24) }, (_, i) => knowledgeFile(topic, start - i));
    return { topic_id: topic.id, items, next_cursor: start > 24 ? items.at(-1).cursor : null,
      ...(!cursor && (exact ? { total: count } : { total_at_least: count })) };
  };
  await rail.reload();
  await shelf.toggleAll();
  assert.equal(shelf.files.length, 49);
  assert.deepEqual(calls.splice(0), [null, [26, 'file-26'], [2, 'file-2']]);
  count = 50;
  topic.version++;
  await rail.reload();
  assert.equal(shelf.files.length, 50);
  assert.deepEqual(calls.splice(0), [null, [27, 'file-27'], [3, 'file-3']]);
  exact = false;
  topic.version++;
  await rail.reload();
  assert.equal(shelf.fileCount.exact, false);
  // Replay only to the original 24th row, now the 25th after a new post.
  assert.deepEqual(shelf.next, [26, 'file-26']);
  assert.deepEqual(calls, [null, [27, 'file-27']]);
});

test('Knowledge Files keeps a delayed continuation when another commit refreshes the same topic version', async () => {
  const { rail, calls, started, release } = knowledgeFilesFixture();
  await rail.reload();
  const button = { disabled: false };
  const more = rail.moreKnowledgeFiles(button, rail.lastFound.imagesNext, 24);
  await started.promise;
  const refreshed = rail.reload();
  release.resolve();
  await Promise.all([more, refreshed]);
  assert.equal(rail.lastFound.images.at(-1).attachment.id, 'file-1');
  assert.equal(rail.lastFound.images.length, 25);
  assert.equal(rail.lastFound.imagesNext, null);
  assert.deepEqual(calls, [[1, null], [1, [2, 'file-2']]]);
});

test('Knowledge Files rereads the requested depth after a text-only topic update', async () => {
  const { rail, topic, calls, release } = knowledgeFilesFixture();
  await rail.reload();
  release.resolve();
  await rail.moreKnowledgeFiles({ disabled: false }, rail.lastFound.imagesNext, 24);
  topic.version += 1;
  rail.topicChanged();
  await rail.reload();
  assert.equal(rail.lastFound.images.at(-1).attachment.id, 'file-1');
  assert.equal(rail.lastFound.images.length, 25);
  assert.equal(rail.lastFound.imagesNext, null);
  assert.deepEqual(calls, [[1, null], [1, [2, 'file-2']], [2, null], [2, [2, 'file-2']]]);
});

test('Knowledge Files keeps the oldest loaded file when a text post shifts a sparse cursor boundary', async () => {
  const { rail, topic } = knowledgeFilesFixture();
  const oldestFiles = Array.from({ length: 21 }, (_, i) => 21 - i);
  const recentFiles = [2000, 1999, 1998, 1997];
  const reads = [];
  rail.handles.view = async (name, args) => {
    if (name === 'topic_tools') return { linked: [] };
    assert.equal(name, 'topic_files');
    reads.push(args.cursor ?? null);
    const visibleMessageStart = topic.version - 1;
    const [lastMessage] = args.cursor ?? [2001 + visibleMessageStart, null];
    const oldestMessage = Math.max(1, lastMessage - 1000);
    const items = [...recentFiles, ...oldestFiles]
      .filter(seq => seq < lastMessage && seq >= oldestMessage)
      .map(seq => knowledgeFile(topic, seq));
    return { topic_id: topic.id, items, next_cursor: oldestMessage > 1 ? [oldestMessage, null] : null,
      ...(!args.cursor && { total_at_least: items.length }) };
  };
  await rail.reload();
  await rail.moreKnowledgeFiles({ disabled: false }, rail.lastFound.imagesNext, 4);
  assert.equal(rail.lastFound.images.length, 25);
  assert.equal(rail.lastFound.filesCount.label, '25');
  topic.version += 1;
  rail.topicChanged();
  await rail.reload();
  assert.equal(rail.lastFound.images.length, 25);
  assert.equal(rail.lastFound.images.at(-1).attachment.id, 'file-1');
  assert.equal(rail.lastFound.filesCount.label, '25');
  assert.deepEqual(reads, [null, [1001, null], null, [1002, null], [2, null]]);
});

test('Knowledge Files leaves rows past the saved position for the next Show more press', async () => {
  const { rail, topic } = knowledgeFilesFixture();
  const files = [7, 5, 3];
  rail.handles.view = async (name, { cursor }) => {
    if (name === 'topic_tools') return { linked: [] };
    // A three-message window makes a moving sparse boundary easy to see.
    const upper = cursor ? cursor[0] - 1 : 7 + topic.version;
    const lower = Math.max(1, upper - 2);
    const items = files.filter(seq => seq >= lower && seq <= upper).map(seq => knowledgeFile(topic, seq));
    return { topic_id: topic.id, items, next_cursor: lower > 1 ? [lower, null] : null,
      ...(!cursor && { total_at_least: items.length }) };
  };
  await rail.reload();
  assert.deepEqual(rail.lastFound.imagesNext, [6, null]);
  // Opening All files retains even the first page, before any Show more press.
  rail.knowledgeFilesProgress = { through: rail.lastFound.imagesNext, advance: false };
  for (const version of [2, 3]) {
    topic.version = version;
    rail.topicChanged();
    await rail.reload();
    assert.deepEqual(rail.lastFound.images.map(row => row.cursor[0]), [7]);
    assert.deepEqual(rail.lastFound.imagesNext, [6, null]);
  }
  await rail.moreKnowledgeFiles({ disabled: false }, rail.lastFound.imagesNext, 1);
  assert.deepEqual(rail.lastFound.images.map(row => row.cursor[0]), [7, 5, 3]);
});

test('Knowledge Files honors All files opened during a refresh', async () => {
  const { rail, topic, started, release } = knowledgeFilesFixture();
  rail.handles.view = async (name, { cursor }) => {
    if (name === 'topic_tools') return { linked: [] };
    if (topic.version === 1) return { topic_id: topic.id,
      items: [knowledgeFile(topic, 8), knowledgeFile(topic, 5)], next_cursor: [5, null], total_at_least: 2 };
    if (cursor) {
      assert.deepEqual(cursor, [6, null]);
      return { topic_id: topic.id, items: [knowledgeFile(topic, 5)], next_cursor: [5, null] };
    }
    started.resolve();
    await release.promise;
    return { topic_id: topic.id, items: [knowledgeFile(topic, 8)], next_cursor: [6, null], total_at_least: 1 };
  };
  await rail.reload();
  topic.version = 2;
  const refresh = rail.reload();
  await started.promise;
  rail.knowledgeFilesProgress = { through: rail.lastFound.imagesNext, advance: false };
  release.resolve();
  await refresh;
  assert.deepEqual(rail.lastFound.images.map(row => row.cursor[0]), [8, 5]);
});

test('Knowledge Files honors All opened after Files returns while Pages is still loading', async () => {
  const { rail, topic, started, release } = knowledgeFilesFixture();
  const calls = [];
  rail.doc = escapeDocument();
  rail.doc.visibilityState = 'visible';
  rail.dossierSelection = { ids: new Set() };
  rail.readNotebook = ThingsRail.prototype.readNotebook;
  rail.handles.view = async (name, { cursor }) => {
    calls.push([topic.version, name, cursor ?? null]);
    if (name === 'topic_tools') return { linked: [] };
    if (name === 'memory_items') {
      if (topic.version === 1) return { items: [] };
      if (!cursor) return { items: [{ id: 'first' }], next_cursor: 1 };
      started.resolve();
      await release.promise;
      return { items: [{ id: 'second' }], next_cursor: null };
    }
    assert.equal(name, 'topic_files');
    const rows = seqs => seqs.map(seq => knowledgeFile(topic, seq));
    if (topic.version === 1) return { topic_id: topic.id, items: rows([1000, 999, 998, 1]),
      next_cursor: null, total: 4 };
    if (!cursor) return { topic_id: topic.id, items: rows([1000, 999, 998]),
      next_cursor: [2, null], total_at_least: 3 };
    assert.deepEqual(cursor, [2, null]);
    return { topic_id: topic.id, items: rows([1]), next_cursor: null };
  };
  await rail.reload();
  // The mixed shelf can be expanded for pages or links even with four files.
  const shelf = Object.assign(Object.create(KnowledgeShelf.prototype), {
    rail, fileCount: rail.lastFound.filesCount, next: rail.lastFound.imagesNext, paint() {},
  });

  topic.version = 2;
  const refresh = rail.reload();
  await started.promise;
  await turn();
  assert.deepEqual(calls.filter(([version]) => version === 2), [
    [2, 'topic_tools', null], [2, 'memory_items', null], [2, 'topic_files', null], [2, 'memory_items', 1],
  ]);
  shelf.toggleAll();
  assert.equal(shelf.expanded, true);
  release.resolve();
  await refresh;
  assert.deepEqual(rail.lastFound.images.map(row => row.cursor[0]), [1000, 999, 998, 1]);
  assert.equal(rail.lastFound.filesCount.label, '4');
  assert.equal(rail.lastFound.imagesNext, null);
  assert.deepEqual(calls.at(-1), [2, 'topic_files', [2, null]]);
});

test('Knowledge Files rejects misplaced rows and sparse continuations', async () => {
  const { rail, topic } = knowledgeFilesFixture();
  const read = (positions, next_cursor) => rail.readKnowledgeFiles(async () => ({
    topic_id: topic.id, total_at_least: positions.length, next_cursor,
    items: positions.map(seq => knowledgeFile(topic, seq)),
  }), topic);
  await assert.rejects(read([5, 7], [4, null]), /Could not confirm/);
  await assert.rejects(read([7, 5], [6, null]), /Could not confirm/);
});

test('Knowledge Files discards delayed pagination after loss of topic access', async () => {
  const { rail, started, release } = knowledgeFilesFixture();
  await rail.reload();
  const more = rail.moreKnowledgeFiles({ disabled: false }, rail.lastFound.imagesNext, 24);
  await started.promise;
  rail.handles.readable = () => false;
  rail.topicChanged();
  release.resolve();
  await more;
  assert.equal(rail.lastFound, null);
  assert.equal(rail.keptKnowledgeFiles, null);
});

test('Knowledge Files restores focus when a refresh shortens the list during pagination', async () => {
  const { rail, topic, started, release } = knowledgeFilesFixture();
  await rail.reload();
  const button = { disabled: false, isConnected: true };
  const shortShelf = rail.lastFound.images.slice(0, 4);
  rail.doc.body = {};
  rail.doc.activeElement = button;
  const fallback = { focus() { rail.doc.activeElement = fallback; } };
  rail.knowledgeShelf = Object.assign(Object.create(KnowledgeShelf.prototype), {
    files: shortShelf, older: { hidden: true }, more: fallback,
  });
  rail.paint = function (found) {
    this.lastFound = found;
    button.isConnected = false;
    this.doc.activeElement = this.doc.body;
  };
  const more = rail.moreKnowledgeFiles(button, rail.lastFound.imagesNext, 24);
  await started.promise;
  topic.version += 1;
  rail.handles.view = async name => name === 'topic_tools' ? { linked: [] } :
    { topic_id: topic.id, items: shortShelf, next_cursor: null, total: 4 };
  rail.topicChanged();
  release.resolve();
  await more;
  assert.equal(rail.lastFound.images.length, 4);
  assert.equal(rail.doc.activeElement, fallback);
  assert.equal(rail.filesFrom, null);
});

test('the rail starts with a secondary in flight and a refused rail pass releases queued work', async () => {
  const order = new RailReadOrder(), calls = [], first = pending(), visible = pending();
  const deferred = order.defer(async () => { calls.push('recorded action'); await first.promise; });
  await turn();
  const second = order.defer(() => calls.push('dimming'));
  const rail = order.whileVisible(async () => { calls.push('Pipeline'); await visible.promise; throw Error('unavailable'); });
  const refused = assert.rejects(rail, /unavailable/);
  await turn();
  assert.deepEqual(calls, ['recorded action', 'Pipeline']);
  visible.resolve();
  await Promise.all([second, refused]);
  assert.deepEqual(calls, ['recorded action', 'Pipeline', 'dimming']);
  first.resolve();
  await deferred;
});

test('a file change supersedes a cached image and message read at the same topic version', async () => {
  const kept = new Map();
  const rail = { kept, serial: 0, topicId: 'topic', retireReads: ThingsRail.prototype.retireReads, changed() {} };
  const readPlace = ThingsRail.prototype.readPlace.bind(rail);
  const filesChanged = ThingsRail.prototype.filesChanged.bind(rail);
  const place = { id: 'topic', version: 3 };
  const first = pending();
  const previous = readPlace(name => name === 'topic_messages' ? Promise.resolve({ items: [] }) : first.promise, place, 24);
  filesChanged();
  first.resolve({ items: [{ topic_id: 'topic', attachment: { id: 'file' }, tags: [] }] });
  await previous;
  assert.equal(rail.serial, 1, "the overtaken paint is invalidated");
  assert.equal(kept.has('topic'), false, 'a superseded result never repopulates the cache');
  const tags = [{ key: 'keep', name: 'Keep', tag_revision: 1 }];
  let reads = 0;
  const view = async name => {
    reads++;
    return { items: name === 'topic_images' ? [{ topic_id: 'topic', attachment: { id: 'file' }, tags }] : [] };
  };
  assert.deepEqual((await readPlace(view, place, 24)).images[0].tags, tags);
  await readPlace(view, place, 24);
  assert.equal(reads, 2, 'the existing pair is reused until another file change');
  filesChanged();
  await readPlace(view, place, 24);
  assert.equal(reads, 4);
});

test('a Files read overtaken by another rail run cannot repopulate the topic cache', async () => {
  const rail = { kept: new Map(), serial: 1 };
  const place = { id: 'topic', version: 3 };
  const images = pending();
  const previous = ThingsRail.prototype.readPlace.call(rail, name =>
    name === 'topic_messages' ? Promise.resolve({ items: [] }) : images.promise, place, 24);
  rail.serial += 1;
  images.resolve({ items: [] });
  await previous;
  assert.equal(rail.kept.has(place.id), false);
});

test('411 an off-topic file change drops only the named pair across page runs', () => {
  const shell = new Shell({ doc: null, win: null });
  const rail = { topicId: 'b', kept: new Map([['a', {}], ['b', {}]]), serial: 1,
    retireReads: ThingsRail.prototype.retireReads, filesChanged: ThingsRail.prototype.filesChanged,
    changed: () => assert.fail('an off-topic event cannot restart this rail') };
  shell.follow(rail);
  const checkpoint = after_seq => ({ instance_id: 'instance', actor_id: 'reader', authority_id: 'a', authority_epoch: 'e', after_seq });
  assert.deepEqual(shell.startFileChanges(checkpoint(5)), checkpoint(5));
  assert.deepEqual(shell.startFileChanges(checkpoint(8)), checkpoint(5), 'route startup cannot skip unseen actor changes');
  assert.equal(shell.fileChangesCovered(checkpoint(8)), false);
  shell.filesChanged('a', 7);
  shell.fileChangesRead(checkpoint(9));
  assert.deepEqual([...rail.kept.keys()], ['b']);
  assert.equal(rail.serial, 1);
  assert.equal(shell.fileChangesCovered(checkpoint(8)), true);
  shell.filesChanged('b', 8);
  assert.ok(rail.kept.has('b'), 'a replay from the older opening cannot evict an already checked pair');
});

test('411 the saved pair waits for actor coverage before it is used on return', async () => {
  const caughtUp = pending(), rail = { serial: 1, kept: new Map(), handles: null };
  const place = { id: 'a', version: 4 }, calls = [];
  const read = name => { calls.push(name); return {items: []}; };
  const readPlace = ThingsRail.prototype.readPlace.bind(rail, read, place, 24);
  await readPlace();
  let covered = false, reused = false;
  rail.handles = { fileChangesCovered: () => covered, awaitFileChanges: () => caughtUp.promise };
  const reopening = readPlace().then(result => { reused = true; return result; });
  await turn();
  assert.equal(reused, false);
  covered = true; caughtUp.resolve();
  await reopening;
  assert.deepEqual(calls, ['topic_messages', 'topic_images']);
});

test('411 a gap drops every saved pair and fences the in-flight fill', async () => {
  const shell = new Shell({ doc: null, win: null });
  const rail = { topicId: 'a', serial: 1, kept: new Map([['b', {}]]),
    retireReads: ThingsRail.prototype.retireReads, filesChanged: ThingsRail.prototype.filesChanged, changed() {} };
  shell.follow(rail);
  const images = pending();
  const pendingRead = ThingsRail.prototype.readPlace.call(rail, name =>
    name === 'topic_images' ? images.promise : { items: [] }, { id: 'a', version: 3 }, 24);
  shell.fileChangesGap();
  images.resolve({ items: [] });
  await pendingRead;
  assert.equal(rail.kept.size, 0);
});

test('411 a saved Files pair needs a current topic access check before paint', async () => {
  const place = { id: 'a', version: 4 };
  const rail = { serial: 2, kept: new Map([['a', { value: { messages: [], images: [{}] }, version: 4, limit: 24 }]]) };
  const read = ThingsRail.prototype.readPlace.bind(rail, () => assert.fail('a refused destination cannot read files'), place, 24);
  for (const code of ['FORBIDDEN', 'INVALID_BINDING', 'SESSION_REQUIRED']) {
    const refusal = Object.assign(Error(code), { code });
    await assert.rejects(read(Promise.resolve({ error: refusal })), { code });
  }
});

test('411 a busy Tools read falls back to fresh Files reads', async () => {
  const place = { id: 'a', version: 4 }, calls = [];
  const rail = { serial: 2, kept: new Map([['a', { value: { messages: [], images: [{}] }, version: 4, limit: 24 }]]) };
  const messages = [{ id: 'fresh' }], images = [{ topic_id: 'a', attachment: { id: 'new-image' } }];
  const view = async name => {
    calls.push(name);
    return { items: name === 'topic_messages' ? messages : images };
  };
  const error = { code: 'SERVER_BUSY' };
  const result = await ThingsRail.prototype.readPlace.call(rail, view, place, 24, Promise.resolve({ error }));
  assert.deepEqual(calls, ['topic_messages', 'topic_images']);
  assert.deepEqual(result, { place, messages, images });
});

test('411 the rail drops saved Files on an agent reader’s return', () => {
  for (const actor_kind of ['human', 'agent']) {
    const rail = Object.assign(Object.create(ThingsRail.prototype), {
      kept: new Map([['a', {}], ['b', {}]]), clear() {}, shows: () => false,
      folds: {}, sections: new Map([['notebook', { details: {} }]]), creators: new Map(),
    });
    rail.ready({
      route: { kind: 'topic' }, topic: { id: 'a' }, bootstrap: { actor_kind },
    });
    assert.equal(rail.kept.has('a'), actor_kind === 'human');
    assert.ok(rail.kept.has('b'));
  }
});

test('411 a workspace access change drops its closed topics and fences its active reads', async () => {
  const shell = new Shell({ doc: null, win: null });
  let reloads = 0;
  const place = (id, workspaceId) => ({ id, workspaceId, version: 4 });
  const rail = {
    handles: { workspaceId: 'y' }, topicId: 'b', serial: 1,
    kept: new Map([
      ['a', { value: { place: place('a', 'x') } }],
      ['c', { value: { place: place('c', 'z') } }],
    ]),
    retireReads: ThingsRail.prototype.retireReads, filesChanged: ThingsRail.prototype.filesChanged,
    fileWorkspaceChanged: ThingsRail.prototype.fileWorkspaceChanged,
    changed: () => { reloads++; },
  };
  shell.follow(rail);
  const images = pending();
  const reading = ThingsRail.prototype.readPlace.call(rail, name =>
    name === 'topic_messages' ? { items: [] } : images.promise, place('b', 'y'), 24);
  shell.fileWorkspaceChanged('x', 6);
  assert.equal(reloads, 0);
  assert.deepEqual([...rail.kept.keys()], ['c']);
  shell.fileWorkspaceChanged('y', 7);
  images.resolve({ items: [] });
  await reading;
  assert.equal(reloads, 1);
  assert.deepEqual([...rail.kept.keys()], ['c']);
  shell.fileChangesRead({ after_seq: 7 });
  shell.fileWorkspaceChanged('y', 7);
  assert.equal(reloads, 1);
});

test('411 a message edit discards only matching saved reads and fences an in-flight stale pair', async () => {
  const shell = new Shell({ doc: null, win: null });
  let reloads = 0;
  const rail = { topicId: 'b', serial: 1,
    kept: new Map([['a', { value: { messages: [{ id: 'ma' }] } }], ['c', { value: { messages: [{ id: 'mc' }] } }]]),
    messageEdited: ThingsRail.prototype.messageEdited, filesChanged: ThingsRail.prototype.filesChanged,
    retireReads: ThingsRail.prototype.retireReads,
    changed: () => { reloads++; },
  };
  shell.follow(rail);
  const pendingImages = pending();
  const reading = ThingsRail.prototype.readPlace.call(rail, name =>
    name === 'topic_messages' ? Promise.resolve({ items: [{ id: 'mb' }] }) : pendingImages.promise, { id: 'b', version: 1 }, 24);
  shell.messageEdited('ma', 6);
  assert.equal(reloads, 0);
  assert.deepEqual([...rail.kept.keys()], ['c']);
  shell.messageEdited('mb', 7);
  pendingImages.resolve({ items: [] });
  await assert.rejects(reading, /superseded/);
  assert.equal(reloads, 1);
  assert.deepEqual([...rail.kept.keys()], ['c']);
});


test('a rail tag pick stays in this document by topic and is dropped when the reader changes', () => {
  const shell = new Shell({ doc: null, win: null });
  const alice = { instance_id: 'one', actor: 'alice', actor_kind: 'human' };
  const tag = { key: 'garden', name: 'Garden' };
  shell.railTags(alice).set('first', tag);
  assert.equal(shell.railTags(alice).get('first'), tag);
  assert.equal(shell.railTags(alice).has('second'), false);
  assert.equal(new Shell({ doc: null, win: null }).railTags(alice).has('first'), false);
  assert.equal(shell.railTags({ ...alice, actor: 'bob' }).has('first'), false);
  assert.equal(shell.railTags(alice).has('first'), false);
  assert.equal(shell.railTags({ ...alice, actor_kind: 'agent' }), null);
});


test('259 a late More tags page cannot displace a new tag page or its selected switch', async () => {
  const doc = escapeDocument(), held = pending();
  const row = name => ({ key: name.toLowerCase(), name, count: 2, count_more: false });
  const garden = row('Garden'), notes = row('Notes'), seeds = row('Seeds');
  let picked = null;
  const panel = new DossierTagPanel({
    doc, read: () => held.promise, picked: () => picked, choose: tag => { picked = tag; panel.paint(); },
    afterRead: () => {}, failed: error => { throw error; },
  });
  const rail = doc.createElement('section');
  rail.id = 'things';
  doc.body.append(rail);
  rail.append(panel.root);
  panel.show(true);
  panel.learn({ items: [garden, notes], next_cursor: [1, 'notes'] });
  const earlier = panel.next();
  panel.controls.get(notes.key).button.onclick();
  panel.learn({ items: [garden], next_cursor: null });
  held.resolve({ items: [seeds], next_cursor: null });
  await earlier;
  assert.deepEqual([...panel.controls.keys()], ['garden', 'notes']);
  const selected = panel.controls.get(notes.key).button;
  assert.equal(selected.getAttribute('aria-pressed'), 'true');
  assert.equal(selected.getAttribute('aria-checked'), 'true');
  selected.onclick();
  assert.deepEqual([...panel.controls.keys()], ['garden']);
});

test('Knowledge discards the last Notebook and its write permission on a refused read', async () => {
  const { rail } = knowledgeFilesFixture();
  rail.readNotebook = async () => ({ items: [{ id: 'note' }], reader_may_write: true });
  await rail.reload();
  assert.equal(rail.lastFound.notebook[0].id, 'note');
  assert.equal(rail.lastFound.notebookMayWrite, true);
  rail.readNotebook = async () => { throw Object.assign(Error('Denied'), { code: 'FORBIDDEN' }); };
  await rail.reload();
  assert.equal(rail.lastFound.notebook, null);
  assert.equal(rail.lastFound.notebookMayWrite, false);
  assert.equal(rail.lastFound.images.length, 24);
});
