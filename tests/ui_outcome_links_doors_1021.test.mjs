import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { withReaderArchive } from './fixtures/reader_archive.mjs';
import { WorkspaceLinks } from '../web/workspace-links.mjs';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';
import { KnowledgeShelf } from '../web/knowledge-shelf.mjs';
import { dismissMenuIn } from '../web/message-menu.mjs';

// Actual registered owners on a small DOM; no native input/layout claim.
function events(node) {
  const listeners = new Map();
  node.addEventListener = (type, fn, capture = false) => listeners.set(type, [...listeners.get(type) ?? [], { fn, capture: capture === true }]);
  node.removeEventListener = (type, fn) => listeners.set(type, (listeners.get(type) ?? []).filter(item => item.fn !== fn));
  node.emit = (type, event, capture = false) => {
    for (const item of [...listeners.get(type) ?? []]) if (item.capture === capture) { item.fn(event); if (event.immediate) break; }
  };
  return node;
}
function event(target, extra = {}) {
  return { target, defaultPrevented: false, stopped: false, immediate: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
    stopImmediatePropagation() { this.immediate = this.stopped = true; }, ...extra };
}
function fixture(actorKind) {
  const doc = events(miniDocument()), make = doc.createElement;
  doc.createElement = tag => {
    const el = events(make(tag)); el.style = {}; el.ownerDocument = doc;
    el.contains = node => node === el || [...el.descendants()].includes(node);
    el.after = (...nodes) => { const parent = el.parent; for (const node of nodes) node.remove(); parent.children.splice(parent.children.indexOf(el) + 1, 0, ...nodes); for (const node of nodes) node.parent = parent; };
    el.getBoundingClientRect = () => ({ top: 0, left: 0, right: 80, bottom: 60, width: 80, height: 60 });
    return el;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  doc.body = doc.createElement('body'); doc.body.root = true; doc.getSelection = () => ({ isCollapsed: true });
  doc.querySelectorAll = selector => selector === 'dialog:modal' ? [] : doc.body.querySelectorAll(selector);
  withReaderArchive(doc);
  // The borrowed pencil is an inert fixture node; no glyph/paint claim here.
  const get = doc.getElementById, pencil = () => { const svg = doc.createElement('svg'); svg.cloneNode = pencil; return svg; };
  doc.getElementById = id => id === 'new-message' ? { querySelector: () => pencil() } : get(id);
  const win = doc.defaultView = { matchMedia: () => ({ matches: true }), getComputedStyle: () => ({ zIndex: '5' }), navigator: { clipboard: { writeText: async () => {} } } };
  const details = doc.createElement('details'), summary = doc.createElement('summary'), body = doc.createElement('div');
  details.append(summary, body); doc.body.append(details); const part = { details, summary, body };
  const handles = { workspaceId: 'w1', bootstrap: { actor_kind: actorKind } }, rail = { doc, win, handles, sections: new Map([['previews', part]]), host: details,
    message: doc.createElement('p'), changed() {}, close() { this.closed = true; } };
  const links = new WorkspaceLinks(rail), record = { seq: 1, url: 'https://example.test/work', title: 'Old title', revision: 1, removed: false };
  const paint = (rows, writable = true) => { body.replaceChildren(links.section([], { items: rows, reader_may_write: writable }).node()); return body.querySelector('a[data-outcome-link]'); };
  const anchor = paint([record]);
  const press = async label => { const button = links.openMenu.root.children.find(node => node.textContent === label); assert.ok(button, label); button.onclick(event(button)); await new Promise(resolve => setImmediate(resolve)); };
  return { doc, win, rail, part, links, record, anchor, paint, press, cleanup: () => links.openMenu?.close(false) };
}

test('1021 registered door clears held suppression at a new document gesture or consumed release', t => {
  for (const clear of ['pointerdown', 'pointercancel', 'keydown', 'release']) {
    const f = fixture(); t.after(f.cleanup);
    let tick; const set = globalThis.setTimeout, cancel = globalThis.clearTimeout;
    try {
      globalThis.setTimeout = fn => { tick = fn; return 1; }; globalThis.clearTimeout = () => {};
      const down = event(f.anchor, { pointerType: 'touch', clientX: 2, clientY: 3 });
      f.doc.emit('pointerdown', down, true); f.part.body.emit('pointerdown', down); tick();
      f.doc.emit('pointerup', event(f.anchor), true);
      if (clear === 'release') f.doc.emit('click', event(f.links.openMenu.root.children[0]), true);
      else f.doc.emit(clear, event(f.doc.body, { pointerType: 'mouse', key: 'ArrowDown' }), true);
      const click = event(f.anchor); f.part.body.emit('click', click, true);
      assert.equal(click.defaultPrevented, false, clear);
    } finally { globalThis.setTimeout = set; globalThis.clearTimeout = cancel; }
  }
});

test('1021 capture Escape closes its own sheet while later document observers see keyboard intent', t => {
  const f = fixture(); t.after(f.cleanup); f.links.menu(f.anchor); f.doc.activeElement = f.anchor;
  let observed = false; f.doc.addEventListener('keydown', () => { observed = true; }, true);
  const key = event(f.anchor, { key: 'Escape' }); f.doc.emit('keydown', key, true);
  assert.equal(f.links.openMenu.root.isConnected, false); assert.equal(f.doc.activeElement, f.anchor);
  assert.equal(key.defaultPrevented, true); assert.equal(key.stopped, true); assert.equal(key.immediate, false);
  assert.equal(observed, true); assert.notEqual(f.rail.closed, true);
});

test('1021 Rename over Add retains the current exact draft for reopening', t => {
  const f = fixture(); t.after(f.cleanup); f.links.edit(null, f.links.pencil);
  f.links.url.value = 'https://draft.test/?ids[]=1'; f.links.title.value = 'Unsent current title';
  f.links.edit(f.record, f.anchor); f.links.close(false); f.links.edit(null, f.links.pencil);
  assert.equal(f.links.url.value, 'https://draft.test/?ids[]=1'); assert.equal(f.links.title.value, 'Unsent current title');
});

test('1021 busy Add keeps its response and exact writing when menu Rename is attempted', async t => {
  const f = fixture(); t.after(f.cleanup); let reject;
  f.links.edit(null, f.links.pencil); f.links.url.value = 'https://pending.test/'; f.links.title.value = 'Pending Add';
  f.links.write = () => new Promise((_resolve, failed) => { reject = failed; });
  const serial = f.links.serial, pending = f.links.submit();
  try {
    f.links.edit(f.record, f.anchor);
    assert.equal(f.links.record, null); assert.equal(f.links.serial, serial);
    assert.equal(f.links.url.value, 'https://pending.test/'); assert.equal(f.links.title.value, 'Pending Add');
  } finally { reject(Error('INVALID_ARGUMENT: Add refused')); await pending; }
  assert.equal(f.links.notice.hidden, false); assert.match(f.links.notice.textContent, /Add refused/);
  assert.equal(f.links.busy, false); assert.equal(f.links.title.readOnly, false);
});

for (const choice of ['Open', 'Rename', 'Remove']) test('1021 '+choice+' resolves the repainted current tile at act time', async t => {
  const f = fixture(); t.after(f.cleanup); const clicked = [], writes = [];
  f.anchor.click = () => clicked.push('detached'); f.links.menu(f.anchor);
  const latest = { ...f.record, title: 'Changed by teammate', revision: 4 }, fresh = f.paint([latest]); fresh.click = () => clicked.push('current');
  f.links.write = async (_handles, row, removed) => { writes.push({ row, removed }); };
  await f.press(choice);
  if (choice === 'Open') assert.deepEqual(clicked, ['current']);
  if (choice === 'Rename') { assert.equal(f.links.title.value, latest.title); assert.equal(f.links.record.revision, 4); assert.equal(f.links.opener, fresh); }
  if (choice === 'Remove') { assert.equal(writes[0].row.revision, 4); assert.equal(writes[0].removed, true); }
});

for (const failure of ['REVISION_CONFLICT', 'TOO_MANY_LINKS', 'Copy failure']) test('1021 menu '+failure+' uses the Links-owned status across repaint', async t => {
  const f = fixture(); t.after(f.cleanup); f.links.write = async () => { throw Error(failure); };
  if (failure === 'Copy failure') f.win.navigator.clipboard.writeText = async () => { throw Error('denied'); };
  f.links.menu(f.anchor); await f.press(failure === 'Copy failure' ? 'Copy link' : 'Remove');
  f.paint([{ ...f.record, title: 'Live repaint', revision: 2 }]); f.rail.message.hidden = true;
  assert.equal(f.links.feedback.hidden, false); assert.match(f.links.feedback.textContent, failure === 'Copy failure' ? /could not copy/i : new RegExp(failure));
});

test('1021 a tile removed while its sheet is open cannot perform an old Remove', async t => {
  const f = fixture(); t.after(f.cleanup); let writes = 0; f.links.write = async () => { writes++; };
  f.links.menu(f.anchor); f.paint([]); await f.press('Remove'); assert.equal(writes, 0);
});


test('a tagged saved Link explains its current names in the menu of a closed outcome', t => {
  const f = fixture('human'); t.after(f.cleanup);
  const tagged = f.paint([{ ...f.record, tags: [{ name: 'Reading notes' }, { name: 'For next week' }] }], false);
  assert.equal(tagged.getAttribute('aria-label'), 'Old title, tags: Reading notes, For next week');
  f.links.menu(tagged);
  const choice = f.links.openMenu.root.children.find(node => node.textContent.startsWith('Tags…'));
  assert.ok(choice);
  assert.equal(choice.disabled, true);
  assert.equal(choice.querySelector('small').textContent, 'Reading notes, For next week');
});


test('Escape can close the rail-owned menu after its anchor was repainted', t => {
  const f = fixture(); t.after(f.cleanup);
  f.rail.host.id = 'things';
  f.links.menu(f.anchor);
  f.paint([{ ...f.record, title: 'Repainted link', revision: 2 }]);
  assert.equal(f.anchor.isConnected, false);
  assert.equal(dismissMenuIn(f.rail.host), true);
  assert.equal(f.links.openMenu.root.isConnected, false);
});

test('1510 a Knowledge link uses one exact batch target, including preview revision zero', async t => {
  const f = fixture(), sent = [];
  t.after(f.cleanup);
  f.rail.knowledgeShelf = {};
  f.rail.dossierSetMenu = { removeLinks: (handles, targets) => sent.push({ handles, targets }) };
  f.links.write = () => assert.fail('used the non-undoable rail write');
  for (const revision of [1, 0]) {
    f.anchor.linkRecord = { ...f.record, revision };
    f.links.menu(f.anchor);
    await f.press('Remove');
    assert.deepEqual(sent.at(-1), { handles: f.rail.handles, targets: [{ url: f.record.url, revision }] });
  }
  assert.equal(sent.length, 2);
});

test('1510 Knowledge omits read-only Remove and refuses a permission change or replacement tile', async t => {
  const f = fixture(), sent = [];
  t.after(f.cleanup);
  f.rail.knowledgeShelf = {};
  f.rail.dossierSetMenu = { removeLinks: (...args) => sent.push(args) };
  f.links.write = (...args) => sent.push(args);
  f.links.mayWrite = false;
  f.links.menu(f.anchor);
  assert.ok(!f.links.openMenu.root.children.some(el => el.textContent === 'Remove'));
  f.links.openMenu.close(false);
  f.links.mayWrite = true;
  f.links.menu(f.anchor);
  f.links.mayWrite = false;
  await f.press('Remove');
  assert.match(f.links.feedback.textContent, /changed/);
  f.links.mayWrite = true;
  f.links.menu(f.anchor);
  const fresh = f.links.anchor({ ...f.record, revision: 2 });
  f.part.body.replaceChildren(fresh);
  await f.press('Remove');
  assert.match(f.links.feedback.textContent, /changed/);
  assert.deepEqual(sent, []);
});

test('1553 only public Knowledge links offer Discuss on the tile and the preview', t => {
  const f = fixture();
  t.after(f.cleanup);
  f.rail.links = f.links;
  const owner = Object.assign(Object.create(TopicKnowledge.prototype), {
    doc: f.doc, topic: { id: 't1' }, discussResource() {},
  });
  const shelf = f.rail.knowledgeShelf = Object.assign(Object.create(KnowledgeShelf.prototype), {
    owner, doc: f.doc, rail: f.rail, win: f.win, node: owner.node.bind(owner), button: owner.button.bind(owner),
  });
  for (const field of ['whisper', 'topic_title_whisper', null]) {
    const item = field ? { ...f.record, revision: 0, shared: { url: f.record.url, [field]: true } } : f.record;
    const { line, head } = shelf.tile({ key: 'link:' + item.url, kind: 'link', item });
    for (const parent of [line, head]) {
      assert.equal(parent.children.some(el => el.className === 'topic-pin-discuss'), !field);
    }
  }
});

test('1510 a private Knowledge share only opens and cannot become a public Link', async t => {
  const f = fixture();
  t.after(f.cleanup);
  f.rail.knowledgeShelf = {};
  for (const field of ['whisper', 'topic_title_whisper']) {
    const row = f.links.anchor({ url: f.record.url, title: 'Private', revision: 0, shared: { url: f.record.url, [field]: true } });
    let opened = 0;
    row.openResource = () => opened++;
    f.part.body.replaceChildren(row);
    assert.equal(row.dataset.outcomeLink, undefined);
    assert.equal(row.linkRecord, undefined);
    f.links.menu(row);
    assert.deepEqual(f.links.openMenu.root.children.filter(el => el.onclick).map(el => el.textContent), ['Open in window']);
    await f.press('Open in window');
    assert.equal(opened, 1);
  }
});

test('1665 Link menus put the topic pin after Copy, and only save previews when permitted', async t => {
  const f = fixture('human'), saved = [], pins = [];
  t.after(f.cleanup);
  const handles = f.rail.handles;
  handles.linkPinItems = (seq, save) => [{ glyph: seq ? 'unpin' : 'pin', label: seq ? 'Unpin' : 'Pin to top',
    act: async () => pins.push(seq ?? await save()) }];
  f.links.write = async (_handles, row) => { saved.push(row); return { ...row, seq: 17, revision: 1, removed: false }; };
  const show = anchor => {
    f.links.menu(anchor);
    return f.links.openMenu.root.children.map(node => node.textContent);
  };
  assert.ok(!show(f.anchor).includes('Unpin'));
  f.links.openMenu.close(false);
  handles.topic = { id: 't1' };
  const reader = f.paint([f.record], false);
  const labels = show(reader);
  assert.equal(labels[labels.indexOf('Copy link') + 1], 'Unpin');
  await f.press('Unpin');
  assert.deepEqual(pins, [1]);
  const preview = { url: f.record.url, title: 'Current title', revision: 0 };
  assert.ok(!show(f.paint([preview], false)).includes('Pin to top'));
  f.links.openMenu.close(false);
  const writable = show(f.paint([preview]));
  assert.equal(writable[writable.indexOf('Copy link') + 1], 'Pin to top');
  await f.press('Pin to top');
  assert.deepEqual(saved, [preview]);
  assert.deepEqual(pins, [1, 17]);
  show(f.paint([preview]));
  f.links.mayWrite = false;
  await f.press('Pin to top');
  assert.equal(saved.length, 1);
  assert.equal(pins.length, 2);
});

test('1665 preview pin ignores repeated clicks until the save completes and permits a retry on failure', async t => {
  const f = fixture('human');
  t.after(f.cleanup);
  const handles = f.rail.handles, pins = [], held = Promise.withResolvers();
  handles.topic = { id: 't1' };
  handles.linkPinItems = (_seq, save) => [{ label: 'Pin to top', glyph: 'pin', act: async () => pins.push(await save()) }];
  const preview = { url: f.record.url, title: 'Current title', revision: 0 };
  const anchor = f.paint([preview]);
  let saves = 0;
  f.links.write = async () => ++saves === 1 ? held.promise : { ...preview, seq: 17, revision: 1 };
  const press = () => { f.links.menu(anchor); return f.press('Pin to top'); };
  await press();
  await press();
  assert.equal(saves, 1);
  assert.deepEqual(pins, []);
  held.reject(Error('Save refused'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.links.feedback.textContent, 'Save refused');
  await press();
  assert.equal(saves, 2);
  assert.deepEqual(pins, [17]);
});
