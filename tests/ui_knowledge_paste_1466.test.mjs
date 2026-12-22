import assert from 'node:assert/strict';
import test from 'node:test';
import { KnowledgePaste, pasteData, pasteTarget } from '../web/knowledge-paste.mjs';
import { WorkspaceLinks } from '../web/workspace-links.mjs';
import { RailFiles } from '../web/rail-files.mjs';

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
  const beside = {activeElement: other, querySelector: sel => sel.includes('dialog[open]') ? {} : null};
  assert.equal(pasteTarget({target: other}, beside), true, 'a nonmodal sheet beside Knowledge does not block paste');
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

const bootstrap = {instance_id: 'one', actor: 'person', authority: {authority_id: 'a', authority_epoch: 1}};
const committed = (request, result) => ({...request, recorded: true, status: 'committed', result});

test('a visible message preview remains a preview after pasting its URL', async () => {
  const handles = {}, links = Object.assign(Object.create(WorkspaceLinks.prototype), {
    rail: {handles, knowledgeResources: {}}, pencil: {}, form: {hidden: true},
    write: () => assert.fail('created a removable override for an existing preview'),
  });
  links.section([{url: 'HTTPS://EXAMPLE.ORG:443', title: 'A shared link'}], {reader_may_write: true, items: []});
  assert.equal(await links.paste(handles, 'https://example.org/'), null);
});

test('an unchanged shelf read preserves the pasted tile signature used by Remove', async () => {
  const handles = {bootstrap, workspaceId: 'workspace'}, url = 'https://example.org/';
  const link = {seq: 2, url, title: 'example.org', revision: 1, removed: false, by: 'person', ms: 10};
  const links = Object.assign(Object.create(WorkspaceLinks.prototype), {
    rail: {handles, knowledgeResources: {}, knowledgeShelf: {}}, pencil: {}, form: {hidden: true},
    commands: {send: async (_, req) => committed(req, {workspace_id: 'workspace', link})},
  });
  const shelf = items => links.section([], {items, reader_may_write: true}).rows;
  shelf([]);
  await links.paste(handles, url);
  const pending = shelf([]);
  assert.equal(pending.length, 1);
  assert.equal(JSON.stringify(pending), JSON.stringify(shelf([{...link, tags: []}])));
  assert.notDeepEqual(pending, shelf([{...link, revision: 2, title: 'Renamed', tags: []}]));
  assert.deepEqual(shelf([{...link, revision: 3, removed: true, tags: []}]), []);
});

test('repeat pastes share one Link write and Undo, even before the rail reads the new revision', async () => {
  const handles = {bootstrap, workspaceId: 'workspace'}, url = 'https://example.org/';
  const sent = [], links = Object.assign(Object.create(WorkspaceLinks.prototype), {
    rail: {handles, knowledgeResources: {}}, pencil: {}, form: {hidden: true},
    commands: {async send(scope, req) {
      sent.push(req.expected.link_revision);
      return committed(req, {workspace_id: scope.workspaceId, link: {...req.args, revision: req.expected.link_revision + 1}});
    }},
  });
  const empty = {items: [], reader_may_write: true};
  links.section([], empty);
  const [added, second] = await Promise.all([links.paste(handles, url), links.paste(handles, url)]);
  assert.equal(second, null);
  assert.equal(added.revision, 1);
  links.section([], empty); // A late repaint from before the write.
  assert.equal(await links.paste(handles, url), null);
  await links.write(handles, added, true);
  links.section([], {...empty, items: [added]});
  assert.equal((await links.paste(handles, url)).revision, 3);
  assert.deepEqual(sent, [0, 1, 2]);
});

test('a recorded file paste refusal releases the batch but an unconfirmed upload keeps Retry', async () => {
  const handles = {topic: {id: 'topic'}, addFilesAllowed: () => true, bootstrap: {...bootstrap, limits: {}}};
  let rejected, metadata;
  const storage = new Map();
  const sessionStorage = {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)};
  const respond = async request => {
    if (!rejected) throw Error('Lost response');
    if (rejected === request.kind) return {...request, recorded: true, status: 'rejected', error: {message: rejected}};
    if (request.kind === 'media.begin') {
      metadata = request.args;
      return committed(request, {...request.target, state: 'pending', media_revision: 1});
    }
    return committed(request, {...request.target, ...metadata, state: 'ready', media_revision: 2});
  };
  handles.api = {command: respond, upload: respond};
  const files = Object.assign(Object.create(RailFiles.prototype), {
    rail: {handles, win: {sessionStorage}}, batches: new Map(), paint() {},
  });
  const image = new File(['image'], 'test.png', {type: 'image/png'}), failures = [];
  const send = () => files.addFiles(handles, [image], error => failures.push(error.message));
  for (rejected of ['media.begin', 'media.publish', 'message.post']) {
    await send();
    assert.equal(files.batch(handles), null);
    assert.equal(storage.size, 0);
  }
  rejected = null;
  await send();
  assert.deepEqual(failures, ['media.begin', 'media.publish', 'message.post', 'Lost response']);
  assert.equal(files.batch(handles).error, 'Lost response');
});

test('lost Page receipts retry only identical text under the same authority and never block other writing', async () => {
  const requests = [], handles = {bootstrap, topic: {id: 'topic'}};
  const paste = Object.assign(Object.create(KnowledgePaste.prototype), {current: () => false});
  const create = body => paste.createPage(handles, {title: 'Notes', body});
  handles.api = {async command(req) { requests.push(req); throw Error('Lost response'); }};
  await assert.rejects(create('Notes\nOne'), /Paste the same writing/);
  await assert.rejects(create('Notes\nTwo'), /Paste the same writing/);
  handles.api = {async command(req) {
    requests.push(req);
    return committed(req, {...req.target, revision: 1});
  }};
  await create('Notes\nThree');
  await create('Notes\nOne');
  assert.deepEqual(requests[3], requests[0]);
  handles.bootstrap = {...bootstrap, authority: {...bootstrap.authority, authority_epoch: 2}};
  await create('Notes\nTwo');
  assert.equal(requests[4].expected.authority.authority_epoch, 2);
  assert.notEqual(requests[4].operation_id, requests[1].operation_id);
  await create('Notes\nTwo');
  assert.notEqual(requests[5].operation_id, requests[4].operation_id, 'confirmed writing can be intentionally pasted again');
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
