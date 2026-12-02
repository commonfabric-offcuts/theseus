import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RailReadOrder } from '../web/rail-read-order.mjs';
import { reloader } from '../web/live.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { Shell } from '../web/in-place-navigation.mjs';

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
  const rail = { kept, filesEpoch: 0, serial: 0, topicId: 'topic', changed() {} };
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

test('picking another tag drops the previous rail rows before any new reads finish', () => {
  const sections = new Map(['notebook', 'prs', 'images', 'waiting', 'previews', 'tools', 'pipeline'].map(id => {
    const body = { children: ['previous row'], replaceChildren() { this.children = []; } };
    return [id, { body, sum: { textContent: '1' }, details: { hidden: false }, drawn: 'previous' }];
  }));
  const rail = { sections, serial: 4, paintTagBar() {}, changed() {} };
  ThingsRail.prototype.tagChanged.call(rail);
  assert.equal(rail.serial, 5);
  for (const part of sections.values()) {
    assert.equal(part.details.hidden, true);
    assert.equal(part.drawn, null);
    assert.deepEqual(part.body.children, []);
  }
});

test('a detached filtered Open list cannot start a queued read', () => {
  const rowBox = { isConnected: true };
  const filter = { railOnly: true, readCurrent: () => true, doc: { visibilityState: 'visible' },
    rail: { list: { box: rowBox }, part: { details: { open: true } }, visible: () => true } };
  assert.equal(OpenDossiers.prototype.seen.call(filter), true);
  rowBox.isConnected = false;
  assert.equal(OpenDossiers.prototype.seen.call(filter), false);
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


test('a visible read for the previous tag cannot repaint after a switch', async () => {
  const held = pending(), paints = [];
  const rail = {
    handles: { workspaceId: 'workspace' }, paint: found => paints.push(found.tag.key),
    holder: { removeAttribute() {} }, message: { hidden: true }, retry: { hidden: true },
    readTaggedSection: async (_view, _name, _query, tag) => tag.key === 'first' ? held.promise : { items: [] },
  };
  let selected = 'first';
  const begin = key => ThingsRail.prototype.loadTagged.call(rail, null, () => key === selected, { key, name: key }, 'topic');
  const first = begin('first');
  selected = 'second';
  await begin('second');
  held.resolve({ items: [] });
  await first;
  assert.deepEqual(paints, ['second']);
});


test('a picked tag whose topic loses access cannot fall through to ordinary sections', async () => {
  let cleared = false;
  const rail = {
    handles: { pickedTag: () => ({ key: 'keep', name: 'Keep' }), readable: () => false,
      view: () => assert.fail('no old or ordinary reads after access is lost') },
    clear: () => { cleared = true; },
  };
  assert.equal(await ThingsRail.prototype.load.call(rail), true);
  assert.equal(cleared, true);
});


test('tagged Files fill the requested page without borrowing from the next page', async () => {
  const limits = [], tag = { key: 'keep', name: 'Keep' };
  const query = { topic_id: 'topic', name: tag.name };
  const view = async (_name, args) => {
    limits.push(args.limit);
    // Same message, in SQLite BINARY descending order across the BMP boundary.
    const cursor = limits.length === 1 ? [3, '\u{10000}'] : [3, '\uE000'];
    return { topic_id: 'topic', key: tag.key, items: [{ attachment: { id: cursor[1] } }], next_cursor: cursor };
  };
  const answer = await ThingsRail.prototype.readTaggedSection.call({}, view, 'topic_files_by_tag', query, tag, 2, 2);
  assert.deepEqual(limits, [2, 1]);
  assert.deepEqual(answer.items.map(row => row.attachment.id), ['\u{10000}', '\uE000']);
  assert.deepEqual(answer.next_cursor, [3, '\uE000']);
});

test('tagged Links reject a foreign workspace or an unfinished outcome limit', async () => {
  const tag = { key: 'keep', name: 'Keep' }, query = { topic_id: 'topic', name: tag.name };
  const rail = { handles: { workspaceId: 'workspace' } };
  const read = workspace => ThingsRail.prototype.readTaggedSection.call(rail,
    async () => ({ topic_id: 'topic', workspace_id: workspace, key: tag.key, items: [{ seq: 2 }], next_cursor: 2 }),
    'topic_links_by_tag', query, tag, 1, 1);
  await assert.rejects(read('elsewhere'), /confirm the tagged section/);
  await assert.rejects(read('workspace'), /exceeded the outcome limit/);
});
