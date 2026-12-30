import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dropCardImages, paintCardImages, paintFoldPicture } from '../web/card-images.mjs';
import { clearDesignedCard, paintDesignedCard } from '../web/designed-card.mjs';
import { TopicPins } from '../web/topic-pins.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
function section(first, next) {
  const start = app.indexOf(first), end = app.indexOf(next, start + first.length);
  assert.ok(start >= 0 && end > start, first);
  return app.slice(start, end);
}

test('the page runs all 41 retirement steps plus cleanup of the outgoing feed pictures', () => {
  const reply = {}, calls = [], ports = { isolatedChatReply: reply, messageEdit: {} };
  const expected = [
    'finishIsolatedChatReply', 'personPage.dispose', 'document.body.removeAttribute', 'topicPins.dispose', 'stopForYouActivation',
    'forYouWindow.dispose', 'closeTopicKnowledge', 'wikiFiling.close', 'dossierLift.close', 'desktopTopicBar.dispose',
    'participantsPanel.clearTopicUndo', 'stopImageUpdates', 'imageWindows.dispose', 'closeWindowAgentCard',
    'closeTopicAgents', 'teamRefresh.dispose', 'stopPeopleAdminSessionCheck', 'peopleAdminPage.leave',
    'dossierTags.close', 'actionTimings.dispose', 'anchorWatch.stop', 'roomy', 'clearPendingSends',
    'desktopJump.dispose', 'clearConnectionRows', 'leaveEdit', 'dropCardDocuments', 'retireFeedPictures', 'olderFeed.dispose', 'railSetting.dispose', 'openDossiers.dispose',
    'singleDossier.wheelhouse.clear', 'mentionNotices.dispose', 'notebookWindows.dispose', 'notebookSheet.retire',
    'outcomeColorPicker.dispose', 'conversationMenu.close', 'outcomeTitle.dispose', 'outcomeReferences.dispose',
    'outcomeWheelhouse.clear', 'outcomePageLayout.dispose', 'outcomePencil.dispose', 'paragraphSwitch.dispose',
    'readingChoices.dispose',
  ];
  for (const name of expected) {
    const path = name.split('.'), method = path.pop();
    const owner = path.reduce((object, key) => object[key] ??= {}, ports);
    owner[method] = (...args) => calls.push({ name, args });
  }
  // Call the real hook directly so Shell.move's catch cannot hide an early stop.
  const hook = section('retire: ids => {', 'connectionNotice: text =>');
  const run = new Function(...Object.keys(ports),
    'let retired = null; const page = {' + hook + '}; return ids => { page.retire(ids); return { retired, roomy }; };');
  const feed = { hidden: false }, ids = new Map([['messages', feed]]);
  const disposeDock = ports.openDossiers.dispose;
  ports.openDossiers.dispose = () => {
    assert.equal(feed.hidden, true, 'the outgoing feed no longer participates in Dock layout');
    assert.equal(ids.get('messages'), feed, 'pagehide can still reach the old feed');
    disposeDock();
  };
  const state = run(...Object.values(ports))(ids);
  assert.deepEqual(calls.map(call => call.name), expected);
  assert.deepEqual(calls[0].args, [reply, false], 'retirement cannot restore an outgoing reading position');
  assert.equal(calls.find(call => call.name === 'retireFeedPictures').args[0], ids);
  assert.equal(state.retired, ids);
  assert.equal(state.roomy, null);
  assert.deepEqual(calls.filter(call => call.args[0]?.retiring).map(call => call.name),
    ['topicPins.dispose', 'desktopTopicBar.dispose']);
});

test('a retiring designed pin, folded row and hidden pop-out and Reader copies release their own observers before late intersections', t => {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
  const events = [], frames = new Set(), watched = new Set();
  let latePicture, lateResize, latePin;
  const originalObserver = globalThis.IntersectionObserver;
  t.after(() => {
    if (originalObserver) globalThis.IntersectionObserver = originalObserver;
    else delete globalThis.IntersectionObserver;
  });
  globalThis.IntersectionObserver = class {
    constructor(callback) { latePicture = callback; }
    observe(tile) { watched.add(tile); }
    unobserve(tile) { assert.ok(watched.delete(tile)); events.push('picture'); }
  };
  const win = doc.defaultView = Object.assign(new EventTarget(), {
    IntersectionObserver: class {
      constructor(callback) { latePin = callback; }
      disconnect() { events.push('pins'); }
    },
    ResizeObserver: class {
      constructor(callback) { lateResize = callback; }
      observe() {}
      disconnect() { events.push('layout'); }
    },
    requestAnimationFrame(callback) { frames.add(callback); return callback; },
    cancelAnimationFrame(callback) { assert.ok(frames.delete(callback)); events.push('frame'); },
  });
  const host = doc.byId('topic-pins');
  host.ownerDocument = doc;
  const pins = new TopicPins({ host, current: () => true });
  const card = doc.createElement('article'), words = doc.createElement('p');
  words.className = 'message-preview';
  words.before = (...nodes) => nodes.forEach(node => card.insertBefore(node, words));
  card.append(words);
  host.append(card);
  const item = { id: 'a', body: '', revision: 1, attachments: [{ id: 'map', content_type: 'image/jpeg' }],
    design: { family: 'broadsheet', face: 'playfair-display', crop: 'whole', loudness: 1, seed: 3,
      palette: { ground: '#ffffff', ink: '#000000', accent: '#336699' } } };
  const download = { active: true, downloads: new Set([() => events.push('download')]), strip: { remove: assert.fail } };
  const cardDocumentStates = new Map([[card, download]]);
  const ports = {
    cardDocumentStates, clearDesignedCard, dropCardImages, bootstrap: {}, colorShown: null,
    paintCardColor() {}, paintPinnedAuthor() {}, paintMessageEntry() {}, feedMessages() {},
    agentTalk() {}, whisperPeople: () => ({}), paintReading() {}, cardRead() {}, goToMessage() {},
    messageCards: { paintBody: () => paintDesignedCard(card, item, { author: 'Owner', loadImage: assert.fail }) },
  };
  const owners = section('function dropCardDocuments(', 'function paintCardDocuments(') +
    section('function paintPinnedCard(', 'function paintFeedDesign(');
  const paint = new Function(...Object.keys(ports), owners + 'return paintPinnedCard;')(...Object.values(ports));
  const release = paint(card, item, () => true);
  const row = { nodes: new Map([['a', { card, release }]]) };
  pins.rows.set('pin', row);
  pins.workspacePages.add('page');
  pins.wikiPages.add('wiki');
  pins.pinNotices.set('pin', () => events.push('notice'));
  pins.menuState = { row, menu: { root: host, close: () => events.push('menu') } };
  pins.pinsChanged = pins.replaceCards = assert.fail;
  pins.started = true;
  pins.schedule(true);
  const strip = card.querySelector('.card-images'), tile = strip.children[0];
  const frame = card.querySelector('.designed-card'), toggle = card.querySelector('.designed-card-toggle');
  assert.ok(frame.contains(strip));
  assert.ok(frame.listeners.click && toggle.listeners.click);
  assert.ok(words.listeners.beforematch && strip.listeners.load && strip.listeners.error);
  assert.equal(frames.size, 1);
  assert.ok(pins.timer);
  const feed = doc.byId('messages'), ordinary = doc.createElement('article'), folded = doc.createElement('div');
  feed.append(ordinary, folded);
  ordinary.hidden = folded.hidden = true;
  paintCardImages(ordinary, item, assert.fail);
  paintFoldPicture(folded, item, ordinary);
  const fullTile = ordinary.querySelector('.card-image'), foldTile = folded.querySelector('.fold-picture');
  assert.ok(fullTile && foldTile);
  // A pop-out moves the actual entry out of the feed while the tile is still waiting.
  const windows = doc.byId('message-windows'), reader = doc.byId('reader');
  windows.append(ordinary);
  paintCardImages(reader, item, assert.fail);
  const readerTile = reader.querySelector('.card-image');
  assert.ok(readerTile);
  assert.deepEqual(watched, new Set([tile, fullTile, foldTile, readerTile]));
  const children = [...host.descendants()], feedChildren = [...feed.descendants()];
  pins.dispose({ retiring: true });
  assert.deepEqual(watched, new Set([fullTile, foldTile, readerTile]));
  const retirePictures = new Function('clearDesignedCard', 'dropCardImages',
    section('function retireFeedPictures(', 'function paintPinnedCard(') + 'return retireFeedPictures;')(clearDesignedCard, dropCardImages);
  retirePictures(new Map());
  retirePictures(new Map([['messages', feed], ['message-windows', windows], ['reader', reader]]));
  assert.ok(windows.contains(fullTile));
  assert.ok(reader.contains(readerTile));
  assert.deepEqual([...feed.descendants()], feedChildren);
  assert.equal(watched.size, 0);
  assert.equal(pins.abort.signal.aborted, true);
  assert.equal(pins.timer, null);
  assert.equal(download.active, false);
  for (const saved of [pins.rows, row.nodes, pins.workspacePages, pins.wikiPages, pins.pinNotices, cardDocumentStates])
    assert.equal(saved.size, 0);
  assert.equal(words.listeners.beforematch, undefined);
  assert.equal(frame.listeners.click, undefined);
  assert.equal(toggle.listeners.click, undefined);
  assert.equal(strip.listeners.load, undefined);
  assert.equal(strip.listeners.error, undefined);
  assert.equal(host.hidden, false);
  assert.deepEqual([...host.descendants()], children);
  const fresh = doc.createElement('article');
  paintCardImages(fresh, item, assert.fail);
  const freshTile = fresh.querySelector('.card-image');
  latePicture([tile, fullTile, foldTile, readerTile].map(target => ({ target, isIntersecting: true })));
  assert.deepEqual(watched, new Set([freshTile]));
  for (const old of [tile, fullTile, foldTile, readerTile]) assert.equal(old.querySelector('img.image-thumb'), null);
  latePin([{ target: { loadThumbnail: assert.fail }, isIntersecting: true }]);
  lateResize();
  win.dispatchEvent(new Event('resize'));
  assert.equal(frames.size, 0);
  assert.deepEqual(events.sort(), ['download', 'frame', 'layout', 'menu', 'notice', 'picture', 'picture', 'picture', 'picture', 'pins']);
  dropCardImages(fresh);
  assert.equal(watched.size, 0);
});

// Resolve the raw read first. view validates it, then the queued move runs
// before the continuation in refresh or load can use the answer.
function delayedPinRead() {
  const doc = miniDocument(), host = doc.byId('topic-pins'), events = [];
  host.ownerDocument = doc;
  doc.defaultView = {
    IntersectionObserver: class {
      observe() { events.push('observe'); }
      disconnect() { events.push('disconnect'); }
    },
    requestAnimationFrame() { events.push('frame'); },
  };
  let resolve, ownsPage = true;
  const raw = new Promise(done => { resolve = done; });
  const pins = new TopicPins({ host, topicId: 't', bootstrap: { instance_id: 'i' },
    read: name => { events.push(name); return raw; }, current: () => ownsPage });
  pins.pinsChanged = () => events.push('notify');
  pins.reconcile = () => events.push('reconcile');
  pins.paintPanel = () => events.push('paint');
  pins.panelBody = () => events.push('error');
  return { pins, host, events, finish(answer, move) {
    resolve({ instance_id: 'i', topic_id: 't', ...answer });
    if (move) queueMicrotask(move);
  }, retire: () => pins.dispose({ retiring: true }), lose: () => { ownsPage = false; } };
}

test('a resolved summary cannot reconcile or dispose again after retirement or loss of ownership', async () => {
  for (const move of ['retire', 'lose']) for (const answer of [{ pins: [] }, { error: { code: 'FORBIDDEN' } }]) {
    const f = delayedPinRead(), task = f.pins.start();
    f.finish(answer, f[move]);
    assert.equal(await task, false);
    assert.deepEqual(f.events, move === 'retire' ? ['topic_pins', 'disconnect'] : ['topic_pins']);
    assert.equal(f.host.hidden, false);
    if (move === 'lose') f.retire();
  }
});

test('a live forbidden summary still clears pins and notifies once', async () => {
  const f = delayedPinRead(), task = f.pins.start();
  f.finish({ error: { code: 'FORBIDDEN' } });
  assert.equal(await task, false);
  assert.deepEqual(f.events, ['topic_pins', 'disconnect', 'notify']);
  assert.equal(f.host.hidden, true);
  assert.equal(f.host.childElementCount, 0);
});

test('a retired pin stops at the first page even with a cursor and two pages requested', async () => {
  for (const move of ['retire', 'lose', 'replace']) {
    const f = delayedPinRead(), head = f.host.ownerDocument.createElement('div');
    const row = { head, heading: head, pin: { kind: 'dossier', root_id: 'a' }, read: 0, items: new Map(), pages: 0 };
    const task = f.pins.load(row, null, f.pins.current, 2);
    f.finish({ items: [{ id: 'a', topic_id: 't', stack_position: { root_id: 'a' } }], next_cursor: 12 },
      move === 'replace' ? () => { row.read++; } : f[move]);
    await task;
    assert.deepEqual(f.events, move === 'retire' ? ['topic_messages', 'disconnect'] : ['topic_messages']);
    assert.equal(row.pages, 0);
    assert.equal(row.items.size, 0);
    if (move !== 'retire') f.retire();
  }
});

test('standalone pin disposal restores the host, releases the card and notifies once', () => {
  const doc = miniDocument(), host = doc.byId('topic-pins');
  host.ownerDocument = doc;
  const pins = new TopicPins({ host, current: () => true }), events = [];
  const row = { nodes: new Map([['a', { release: options => events.push(options) }]]) };
  pins.rows.set('pin', row);
  pins.pinsChanged = () => events.push('changed');
  pins.dispose();
  assert.equal(host.hidden, true);
  assert.equal(host.childElementCount, 0);
  assert.equal(row.nodes.size, 0);
  assert.deepEqual(events, [undefined, 'changed']);
});
