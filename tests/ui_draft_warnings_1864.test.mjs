import assert from 'node:assert/strict';
import test from 'node:test';
import { DraftWarnings } from '../web/app-session.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function fixture() {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  doc.defaultView = { innerHeight: 800, IntersectionObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } };
  const binding = { instance_id: 'home', actor_id: 'person', authority_id: 'abc', authority_epoch: 1 };
  const editor = { key: 'garden', dirty: true, context: {
    topicId: 'garden', kind: 'reply', sourceRef: { kind: 'message', id: 'rose' },
  } };
  const save = { error: { code: 'CONNECTION_UNKNOWN' } };
  const session = { editor, unsettledSave: () => save };
  const actions = [], options = { blocked: () => false, field: () => null, open: draft => actions.push(draft) };
  const lines = () => doc.body.querySelectorAll('.draft-save-warning');
  return { doc, binding, editor, save, session, actions, options, lines };
}

test('1864 one offscreen warning survives repeated callbacks, follows its source and clears on confirmation', () => {
  const f = fixture();
  let blocked = false, top = 10, title = 'Garden plans';
  const field = { getBoundingClientRect: () => ({ top, bottom: top + 40, width: 200, height: 40 }) };
  const owner = new DraftWarnings(f.doc, f.binding, { ...f.options, field: () => field, blocked: () => blocked });
  const update = () => owner.update(f.session, () => title);
  update();
  assert.equal(f.lines().length, 0);
  top = 900;
  owner.paint();
  const [line] = f.lines();
  assert.match(line.children[0].textContent, /Garden plans/);
  title = 'Garden dates';
  for (let i = 0; i < 17; ++i) update();
  assert.equal(f.lines().length, 1);
  assert.equal(f.lines()[0], line);
  assert.match(line.children[0].textContent, /Garden dates/);
  assert.equal(line.children[1].textContent, 'Open draft');
  line.children[1].onclick();
  assert.deepEqual(f.actions[0].source, f.editor.context.sourceRef);
  blocked = true;
  owner.paint();
  assert.equal(f.lines().length, 0);
  blocked = false;
  owner.paint();
  assert.equal(f.lines().length, 1);
  f.editor.dirty = false;
  update();
  assert.equal(f.lines().length, 0);
  owner.dispose();
});

test('1864 in-place switches retain only unresolved destinations for the same actor and runtime', () => {
  for (const different of [{ actor_id: 'visitor' }, { instance_id: 'other' }, { authority_epoch: 2 }]) {
    const f = fixture();
    const first = new DraftWarnings(f.doc, f.binding, f.options);
    first.update(f.session, () => 'Garden plans');
    first.dispose();
    const next = new DraftWarnings(f.doc, f.binding, f.options);
    next.paint();
    assert.equal(f.lines().length, 1);
    f.save.error = { code: 'INVALID_ARGUMENT' };
    next.update(f.session, () => 'Garden plans');
    assert.equal(f.lines().length, 0);
    f.save.error = { code: 'CONNECTION_UNKNOWN' };
    next.update(f.session, () => 'Garden plans');
    next.dispose();
    const other = new DraftWarnings(f.doc, { ...f.binding, ...different }, f.options);
    first.update(f.session, () => 'Stale page');
    other.paint();
    assert.equal(f.lines().length, 0);
    other.dispose();
  }
});

test('1864 a held connection silences the rail error and retry control without losing the last dossier list', () => {
  const items = new Map([['rose', { title: 'Garden plans' }]]);
  const page = { items, error: Error('no reply') };
  const rail = Object.assign(Object.create(OpenDossiers.prototype), {
    unfiltered: page, paint() { this.status = this.listStatus(page); },
  });
  rail.setReconnecting(true);
  assert.equal(rail.status.words, '');
  assert.equal(rail.status.hideMore, true);
  assert.equal(rail.railPage.items.get('rose').title, 'Garden plans');
  rail.setReconnecting(false);
  assert.equal(rail.status.words, 'Could not load Dossiers.');
  assert.equal(rail.status.moreWords, 'Try again');
});

test('1864 Open draft carries the message editor through one accepted move only for the same destination', () => {
  for (const kind of ['note', 'reply']) {
    const f = fixture();
    f.editor.context.kind = kind;
    const owner = new DraftWarnings(f.doc, f.binding, f.options);
    owner.update(f.session, () => 'Garden plans');
    f.lines()[0].children[1].onclick();
    const [draft] = f.actions;
    owner.dispose();
    const next = new DraftWarnings(f.doc, f.binding, f.options);
    const target = { kind: 'topic', id: draft.topicId, message: draft.source.id };
    const urls = [];
    const shell = Object.assign(Object.create(Shell.prototype), {
      page: {}, places: { push: url => urls.push(url) }, listeners: [],
      move() { this.ready({ initialRoute: target }, { deferNavigation: true }); },
    });
    const way = { target, noteOpening: { draftKey: draft.key } };
    shell.proceed(way, true);
    const key = shell.handles.draftKey;
    assert.equal(next.messageMode(key, 'garden', 'rose'), kind);
    assert.equal(next.messageMode(key, 'garden', 'bud'), null);
    assert.equal(next.messageMode(key, 'library', 'rose'), null);
    assert.equal(urls.length, 1);
    assert.doesNotMatch(urls[0], /draftKey|note|reply/);
    shell.move();
    assert.equal(next.messageMode(shell.handles.draftKey, 'garden', 'rose'), null);
    shell.proceed({ ...way, popped: true }, true);
    assert.equal(next.messageMode(shell.handles.draftKey, 'garden', 'rose'), null);
    next.dispose();
    const other = new DraftWarnings(f.doc, { ...f.binding, actor_id: 'visitor' }, f.options);
    assert.equal(other.messageMode(key, 'garden', 'rose'), null);
    other.dispose();
  }
});
