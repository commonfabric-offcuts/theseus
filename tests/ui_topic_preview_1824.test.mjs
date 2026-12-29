import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { bindingOf } from '../web/freshness.mjs';
import { TopicPreview } from '../web/topic-preview.mjs';

function fixture() {
  const doc = miniDocument();
  let redraw;
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), {style:{}});
  const row = doc.byId('destination'), list = doc.byId('messages');
  Object.assign(doc, {
    getElementById: doc.byId, body: doc.byId('body'), documentElement: doc.byId('html'),
    querySelector: () => null, defaultView: { MutationObserver: class {
      constructor(cb) { redraw = cb; }
      observe() {}
      disconnect() {}
    } },
  });
  for (const name of ['rail','main']) doc.byId(name).getBoundingClientRect = () => ({ left:0,right:260,width:900 });
  row.dataset.topicId = 't';
  const title = doc.createElement('span');
  title.className = 'topic-rail-title';
  title.firstChild = {nodeValue:'Authorized title'};
  row.append(title);
  list.getClientRects = () => [1];
  const card = doc.createElement('div');
  card.dataset.id = 'one';
  card.className = 'message-card';
  card.getClientRects = () => [1];
  card.querySelector = selector => selector === '.message-preview' ? {innerText:'Previously rendered'} : null;
  list.append(card);
  const handles = { api:{token:'here'}, topic:{id:'t',title:'Authorized title'},
    bootstrap:{actor:'reader',instance_id:'i', authority:{authority_epoch:1,authority_id:'a'}} };
  const preview = new TopicPreview(doc);
  return {preview, handles, row, title, redraw:() => redraw()};
}

test('1824 first visit and return show the same opening cue without copying message or quote text', () => {
  const {shell, preview, row, title, way} = switching();
  const source = shell.handles.topic;
  const finish = shell.showOpening(way);
  try {
    assert.match(preview.panel.text, /Opening…/);
  } finally {
    finish();
  }
  shell.handles.topic = {id:way.target.id, title:way.title};
  row.dataset.topicId = source.id;
  title.firstChild.nodeValue = source.title;
  const back = shell.showOpening({target:{kind:'topic',id:source.id}, title:source.title});
  try {
    assert.doesNotMatch(preview.panel.text, /Previously rendered/);
    assert.match(preview.panel.text, /Origin/);
    assert.match(preview.panel.text, /Opening…/);
    assert.equal(preview.panel.querySelector('a, button, input, textarea'), null);
  } finally {
    back();
  }
  assert.equal(preview.panel, null);
});

test('1882 phone opening keeps only decorative glyphs during transfer and removes them with the preview', () => {
  const { preview, handles, row } = fixture();
  const doc = preview.doc;
  const inputs = new EventTarget();
  doc.addEventListener = inputs.addEventListener.bind(inputs);
  doc.defaultView.matchMedia = () => ({ matches: true });
  preview.show(handles, row);
  const controls = preview.panel.querySelector('.preview-phone-controls');
  assert.equal(controls.getAttribute('aria-hidden'), 'true');
  assert.ok(controls.querySelector('.preview-draft').querySelector('svg'));
  assert.ok(controls.querySelector('.preview-right-rail').querySelector('svg'));
  assert.equal(controls.querySelector('button, a, [tabindex], [id]'), null);
  for (const selector of ['.preview-draft', '.preview-right-rail']) {
    const touch = new Event('pointerdown', { cancelable: true });
    controls.querySelector(selector).onpointerdown(touch);
    assert.equal(touch.defaultPrevented, false, 'WebKit must still deliver the tap');
    const press = new Event('mousedown', { cancelable: true });
    controls.querySelector(selector).onmousedown(press);
    assert.equal(press.defaultPrevented, true, 'the temporary panel must not take keyboard traversal');
  }
  const tap = { preventDefault() {}, stopPropagation() {} };
  controls.querySelector('.preview-draft').onclick(tap);
  assert.equal(preview.noteFor(handles.bootstrap, 't', 'here'), null, 'admission is still pending');
  inputs.dispatchEvent(new Event('pointerdown'));
  doc.body.replaceChildren();
  preview.transfer();
  assert.equal(preview.noteFor(handles.bootstrap, 't', 'here').requested, false);
  controls.querySelector('.preview-draft').onclick(tap);
  inputs.dispatchEvent(new Event('keydown'));
  assert.equal(preview.noteFor(handles.bootstrap, 't', 'here').requested, false);
  controls.querySelector('.preview-draft').onclick(tap);
  assert.equal(controls.isConnected, true);
  assert.equal(preview.noteFor(handles.bootstrap, 't', 'here').requested, true);
  assert.equal(preview.noteFor(handles.bootstrap, 'other', 'here'), null);
  assert.equal(preview.noteFor(handles.bootstrap, 't', 'new'), null);
  assert.equal(preview.noteFor({ ...handles.bootstrap, actor: 'other' }, 't', 'here'), null);
  const transferred = preview.noteFor(handles.bootstrap, 't', 'here');
  preview.close();
  inputs.dispatchEvent(new Event('keydown'));
  assert.equal(transferred.requested, true, 'the destination now owns the tap');
  assert.equal(preview.noteFor(handles.bootstrap, 't', 'here'), null);
  assert.equal(controls.isConnected, false);
  doc.defaultView.matchMedia = () => ({ matches: false });
  preview.show(handles, row);
  assert.equal(preview.panel.querySelector('.preview-phone-controls'), null);
  preview.close();
});

test('1824 changing token, reader or authority while opening withdraws the provisional title', () => {
  for (const change of [h => h.api.token = 'elsewhere', h => h.bootstrap.actor = 'other',
    h => h.bootstrap.authority.authority_epoch++]) {
    const {preview, handles, row, redraw} = fixture();
    preview.show(handles, row);
    assert.match(preview.panel.text, /Authorized title/);
    change(handles);
    redraw();
    assert.equal(preview.panel, null);
    handles.topicReadAllowed = () => false;
    preview.show(handles, row);
    assert.equal(preview.panel, null);
  }
});

test('1824 the latest press owns the preview, and a fenced reader loses it immediately', () => {
  const {preview, handles, row, title, redraw} = fixture();
  preview.show(handles, row);
  const previous = preview.panel;
  title.firstChild.nodeValue = 'Another topic';
  row.dataset.topicId = 'next';
  preview.show(handles, row);
  assert.equal(previous.isConnected, false);
  assert.match(preview.panel.text, /Another topic/);
  assert.doesNotMatch(preview.panel.text, /Authorized title|Previously rendered/);
  handles.readable = () => false;
  redraw();
  assert.equal(preview.panel, null);
});

function switching() {
  const {preview, handles, row, title, redraw} = fixture();
  const doc = preview.doc, shell = Object.create(Shell.prototype);
  handles.topic = {id:'s', title:'Origin'};
  doc.byId('outline').querySelectorAll = () => [row];
  const line = doc.byId('topic-switch-status');
  line.hidden = true;
  const build = Promise.withResolvers(), destination = Promise.withResolvers(), notices = [];
  const way = {keepSource:true, target:{kind:'topic',id:'t'}, title:'Authorized title'};
  Object.assign(shell, {doc, handles, build:'b', topicPreview:preview, stay() {},
    page:{refused() { this.denied = true; }, connectionNotice(words) { notices.push(words); return true; }},
    waitForBuild:() => build.promise, prepareOpening() {
      this.opening = {bootstrap:Promise.resolve(handles.bootstrap), binding:bindingOf(handles.bootstrap)};
      return destination.promise;
    }});
  return {preview, row, title, redraw, line, shell, way, build, destination, notices};
}

test('1824 a denied destination stays unnamed while the build and send guard wait', async () => {
  const {preview, line, shell, way, build, destination, notices} = switching();
  const move = shell.checkMove(way);
  assert.ok(preview.panel);
  destination.reject(Object.assign(Error('Unavailable'), {code:'FORBIDDEN'}));
  try {
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.equal(preview.panel, null);
    assert.equal(line.textContent, 'Opening topic…');
    assert.equal(shell.pausesSend(), true);
    assert.equal(line.textContent, 'Opening topic…');
    shell.reconnectingTo(way);
    assert.doesNotMatch(notices.at(-1), /Authorized title/);
  } finally {
    build.resolve('b');
    await move;
  }
  assert.equal(shell.page.denied, true);
});

test('1824 withdrawing a preview scrubs already drawn slow and reconnect notices', () => {
  const {preview, line, shell, way, title, redraw, notices} = switching();
  const finish = shell.showOpening(way);
  try {
    shell.pausesSend();
    assert.match(line.textContent, /Authorized title/);
    shell.reconnectingTo(way);
    assert.match(notices.at(-1), /Authorized title/);
    title.firstChild.nodeValue = 'Withdrawn';
    redraw();
    assert.equal(preview.panel, null);
    assert.doesNotMatch(notices.at(-1), /Authorized title/);
    assert.equal(line.textContent, 'Opening topic…');
    shell.reconnecting(false);
    shell.pausesSend();
    assert.equal(line.textContent, 'Opening topic…');
  } finally {
    finish();
  }
});

test('1824 a later reconnect cannot reuse an unavailable title from a hidden fallback line', () => {
  const {shell, way, preview} = switching();
  const status = shell.doc.byId('topic-reconnecting');
  delete shell.page.connectionNotice;
  const finish = shell.showOpening(way);
  try {
    shell.reconnectingTo(way);
    assert.match(status.textContent, /Authorized title/);
    shell.reconnecting(false);
    preview.clear();
    shell.reconnecting(true);
    assert.doesNotMatch(status.textContent, /Authorized title/);
  } finally {
    finish();
  }
});
