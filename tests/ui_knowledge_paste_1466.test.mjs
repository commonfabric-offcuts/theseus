import assert from 'node:assert/strict';
import test from 'node:test';
import { KnowledgePaste, pasteData, pasteTarget } from '../web/knowledge-paste.mjs';
import { WorkspaceLinks } from '../web/workspace-links.mjs';

const clipboard = (text, files = []) => ({
  files, getData(type) { assert.equal(type, 'text/plain'); return text; },
});

test('image files win over the clipboard text and HTML representations', () => {
  const images = ['one', 'two'].map(name => new File(['data'], name + '.png', {type: 'image/png'}));
  const mixed = [...images, new File(['text'], 'note.txt', {type: 'text/plain'})];
  assert.deepEqual(pasteData(clipboard('https://example.org', mixed)), {kind: 'files', files: images});
  const items = images.map(file => ({kind: 'file', getAsFile: () => file}));
  assert.deepEqual(pasteData({items}), {kind: 'files', files: images});
  assert.equal(pasteData(clipboard('', mixed.slice(2))), null);
});

test('only one complete HTTP(S) address creates a link', () => {
  assert.deepEqual(pasteData(clipboard(' \nHTTPS://Example.ORG/p?q=1#z\t')), {kind: 'link', url: 'https://example.org/p?q=1#z'});
  assert.deepEqual(pasteData(clipboard('http://example.org')), {kind: 'link', url: 'http://example.org/'});
  for (const body of ['Check https://example.com today', 'https://one.test\nhttps://two.test', 'http://',
    'https:example.org', 'www.example.org', 'ftp://example.org', 'https://a b', 'https://user@host/', 'https:///a']) {
    assert.equal(pasteData(clipboard(body)).kind, 'page', body);
  }
  for (const value of ['', ' \r\n\t ']) assert.equal(pasteData(clipboard(value)), null);
  assert.equal(pasteData(null), null);
});

test('a page keeps the complete clipboard body and at most 60 Unicode characters of its first nonblank line', () => {
  const title = 'a'.repeat(59) + '🌼';
  const body = '  \r\n  ' + title + 'extra words\r\n  next line  \n';
  assert.deepEqual(pasteData(clipboard(body)), {kind: 'page', title, body});
  assert.equal(pasteData(clipboard(' \r  A note   \rmore')).title, 'A note');
});

test('the focused element and paste target independently protect editing, dialogs and consumed events', () => {
  const editor = {closest: () => true}, other = {closest: () => null};
  const eligible = (target, activeElement, modal = null, defaultPrevented = false) =>
    pasteTarget({target, defaultPrevented}, {activeElement, querySelector: () => modal});
  assert.equal(eligible(other, other), true);
  assert.equal(eligible(editor, other), false);
  assert.equal(eligible(other, editor), false);
  assert.equal(eligible(other, other, other), false);
  assert.equal(eligible(other, other, null, true), false);
});

test('the hint and paste require the active, writable topic and its own resources', async () => {
  const handles = {topic: {id: 'one'}}, resources = {}, hint = {};
  const paste = Object.assign(Object.create(KnowledgePaste.prototype), {
    owner: {active: () => true, resources, topic: handles.topic}, hint, writable: () => true,
    rail: {handles, knowledgeResources: resources, files: {available: () => true}, links: {mayWrite: true},
      creators: new Map([['topic', {available: true}]])},
  });
  paste.refresh();
  assert.equal(hint.hidden, false);
  const event = {get clipboardData() { assert.fail('read a clipboard outside writable Knowledge'); }};
  for (const [object, key, value] of [
    [paste, 'writable', () => false], [paste.owner, 'active', () => false],
    [paste.rail, 'knowledgeResources', {}], [paste.rail, 'handles', {topic: {id: 'two'}}],
    [paste.rail.links, 'mayWrite', false], [paste.rail.files, 'available', () => false],
    [paste.rail.creators.get('topic'), 'available', false],
  ]) {
    const old = object[key];
    object[key] = value;
    paste.refresh();
    assert.equal(hint.hidden, true, key);
    await paste.paste(event);
    object[key] = old;
  }
});

test('pasting an equivalent saved link never overwrites its title or offers destructive Undo', async () => {
  const handles = {}, url = 'https://example.org/';
  const record = {url: 'https://EXAMPLE.org', title: 'Travel notes', revision: 3, removed: false};
  const links = Object.assign(Object.create(WorkspaceLinks.prototype), {
    rail: {handles}, records: [record], mayWrite: true,
    write: () => assert.fail('overwrote a saved link'),
  });
  assert.equal(await links.paste(handles, url), null);
  record.removed = true;
  links.write = async (scope, row) => {
    assert.equal(scope, handles);
    assert.deepEqual(row, {url: record.url, title: 'example.org', revision: 3});
    return {...row, removed: false, revision: 4};
  };
  assert.equal((await links.paste(handles, url)).revision, 4);
});

test('Undo never deletes a newer page revision, discards a local change or closes another page', async () => {
  const page = {writing: {images: []}, closeDeleted: () => assert.fail('closed a changed page')};
  const id = 'pasted', handles = {bootstrap: {instance_id: 'one', authority: {authority_id: 'a', authority_epoch: 1}}};
  const paste = Object.assign(Object.create(KnowledgePaste.prototype), {
    openedPage: item => { assert.equal(item, id); return page; },
    current: () => true, rail: {changed() {}},
  });
  for (const [object, key] of [[page, 'hasPendingRename'], [page.writing, 'hasLocal'], [page.writing, 'busy']]) {
    object[key] = true;
    await assert.rejects(paste.undoPage(handles, id), /has changed/);
    object[key] = false;
  }
  handles.api = {command: async request => {
    assert.equal(request.kind, 'memory.delete');
    assert.deepEqual(request.target, {item_id: id});
    assert.equal(request.expected.item_revision, 1);
    page.writing.hasLocal = true;
    return {...request, recorded: true, status: 'committed', result: {item_id: id, revision: 2, deleted: true}};
  }};
  await assert.rejects(paste.undoPage(handles, id), /still open/);
});
