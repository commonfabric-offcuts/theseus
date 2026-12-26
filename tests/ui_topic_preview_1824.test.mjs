import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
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
  return {preview, handles, card, row, title, redraw:() => redraw()};
}

test('1824 only visible committed card text returns, without live controls, draft or history', () => {
  const {preview, handles, row, card} = fixture();
  preview.show(handles,row);
  assert.match(preview.panel.text, /Opening…/);
  preview.close();
  preview.remember(handles);
  preview.show(handles,row);
  assert.match(preview.panel.text, /Previously rendered/);
  assert.doesNotMatch(preview.panel.text, /Opening…/);
  assert.equal(preview.panel.querySelector('a, button, input, textarea'), null);
  card.querySelector = () => ({innerText:'unsent'});
  preview.remember(handles);
  preview.show(handles,row);
  assert.doesNotMatch(preview.panel.text,/unsent|Previously rendered/);
  preview.close();
  assert.equal(preview.panel, null);
});

test('1824 a new token, reader or authority cannot reuse a prior feed, and withdrawal removes the provisional title', () => {
  for (const change of [h => h.api.token = 'elsewhere', h => h.bootstrap.actor = 'other',
    h => h.bootstrap.authority.authority_epoch++]) {
    const {preview, handles, row, redraw, title} = fixture();
    preview.remember(handles);
    change(handles);
    preview.show(handles, row);
    assert.doesNotMatch(preview.panel.text, /Previously rendered/);
    title.firstChild.nodeValue = 'Renamed';
    redraw();
    assert.equal(preview.panel, null);
    assert.equal(preview.feeds.size, 0);
    handles.topicReadAllowed = () => false;
    preview.show(handles, row);
    assert.equal(preview.panel, null);
  }
});

test('1824 the latest press owns the preview, and a fenced reader loses it immediately', () => {
  const {preview, handles, row, title, redraw} = fixture();
  preview.remember(handles);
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
