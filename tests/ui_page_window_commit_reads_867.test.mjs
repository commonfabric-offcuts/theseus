import test from 'node:test';
import assert from 'node:assert/strict';
import { NotebookWindows } from '../web/notebook-windows.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';
import { deckBody } from '../web/deck.mjs';
import { miniDocument, matches } from './fixtures/mini_dom.mjs';

function setupEnv(t) {
  const doc = miniDocument(), saved = new Map();
  const set = (name, value) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  const make = doc.createElement;
  doc.createElement = tag => {
    const n = make(tag);
    n.ownerDocument = doc;
    n.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    n.scrollTop = 0; n.scrollHeight = n.clientHeight = n.offsetHeight = 100;
    Object.defineProperty(n, 'parentElement', { get: () => n.parent });
    n.contains = other => n === other || [...n.descendants()].includes(other);
    n.matches = selector => matches(n, selector);
    n.getBoundingClientRect = () => ({ left: 10, top: 10, right: 510, bottom: 410, height: 400, width: 500 });
    n.getClientRects = () => [n.getBoundingClientRect()];
    n.before = other => n.parent?.insertBefore(other, n);
    n.replaceWith = other => { n.before(other); n.remove(); };
    n.after = (...others) => {
      const next = n.parent?.children[n.parent.children.indexOf(n) + 1];
      for (const other of others) n.parent?.insertBefore(other, next);
    };
    n.setSelectionRange = (start, end) => { n.selectionStart = start; n.selectionEnd = end; };
    n.select = () => { n.selectionStart = 0; n.selectionEnd = (n.value ?? '').length; };
    n.querySelectorAll = selector => {
      const own = /^:scope\s*>\s*(.+)$/.exec(selector), parts = (own?.[1] ?? selector).split(/\s*>\s*/);
      const admits = (el, simple) => {
        const values = [...simple.matchAll(/\[([\w-]+)="([^"]*)"\]/g)];
        const plain = simple.replace(/\[([\w-]+)="[^"]*"\]/g, '[$1]');
        return matches(el, plain) && values.every(([, key, value]) =>
          key.startsWith('data-') ? el.dataset[key.slice(5)] === value : el.getAttribute(key) === value);
      };
      let found = (own ? n.children : [...n.descendants()]).filter(el => admits(el, parts[0]));
      for (const part of parts.slice(1)) found = found.flatMap(el => el.children).filter(el => admits(el, part));
      return found;
    };
    n.querySelector = selector => n.querySelectorAll(selector)[0] ?? null;
    return n;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  doc.body = doc.createElement('body'); doc.body.root = true; doc.activeElement = doc.body;
  doc.documentElement = doc.createElement('html');
  doc.getElementById = id => doc.byId(id);
  doc.querySelector = selector => doc.body.querySelector(selector);
  doc.getSelection = () => ({ isCollapsed: true });
  doc.visibilityState = 'visible';
  doc.hasFocus = () => true;
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};

  const sessionMap = new Map();
  const sessionStorage = {
    getItem: k => sessionMap.has(k) ? sessionMap.get(k) : null,
    setItem: (k, v) => sessionMap.set(k, String(v)),
    removeItem: k => sessionMap.delete(k),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 960,
    sessionStorage,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ marginTop: '0px', marginBottom: '0px', visibility: 'visible' }),
  };
  doc.defaultView = win;

  const held = new Set(), records = new Map(), lifetimes = [];
  const request = result => { const r = { result: structuredClone(result) }; queueMicrotask(() => r.onsuccess?.()); return r; };
  const db = {
    close() {},
    transaction() {
      const tx = {
        objectStore: name => ({
          get: key => request(records.get(name + key)),
          put: (value, key) => records.set(name + key, structuredClone(value)),
          delete: key => records.delete(name + key),
          index: () => ({ openKeyCursor: () => request(null) }),
        }),
      };
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
      return tx;
    },
  };
  const navigator = {
    platform: 'MacIntel',
    locks: {
      request(name, _opts, fn) {
        const lifetime = (async () => {
          if (held.has(name)) return fn(null);
          held.add(name);
          try { return await fn({ name }); } finally { held.delete(name); }
        })();
        lifetimes.push(lifetime);
        return lifetime;
      },
    },
  };
  const indexedDB = { open() { const r = { result: db }; queueMicrotask(() => r.onsuccess?.()); return r; } };
  const IDBKeyRange = { only: key => key };

  set('document', doc);
  set('window', win);
  set('location', new URL('https://fixture.invalid/?topic=t-open'));
  set('addEventListener', () => {});
  set('removeEventListener', () => {});
  set('sessionStorage', sessionStorage);
  set('localStorage', { getItem: () => null, setItem() {} });
  set('matchMedia', win.matchMedia);
  set('navigator', navigator);
  set('indexedDB', indexedDB);
  set('IDBKeyRange', IDBKeyRange);

  const layer = doc.createElement('div');
  doc.body.append(layer);

  const bootstrap = {
    instance_id: 'i-867',
    actor: 'reader',
    authority: { authority_id: 'auth-867', authority_epoch: 'epoch-867' },
  };

  const notebooks = new Map();
  const pages = new Map();
  const rooms = new Map();
  const reads = [];
  const commands = [];

  function definePage(id, topicId, { title = `Page ${id}`, body = `## First\n\nBody of ${id}\n`, draft = false, agents = [], reader_may_write = true } = {}) {
    if (!notebooks.has(topicId)) notebooks.set(topicId, { version: 1, reader_may_write });
    rooms.set(topicId, { topicId, agents: [...agents] });
    pages.set(id, {
      instance_id: bootstrap.instance_id,
      source_ref: { kind: 'memory', id, revision: 1 },
      owner_scope: { kind: 'topic', id: topicId },
      topic_id: topicId,
      title,
      body,
      draft,
      deleted: false,
      starred: true,
      star_revision: 1,
      attachments: [],
      references: [],
      reader_may_write,
      reader_may_delete: true,
      commit_seq: 1,
    });
  }

  let failNextRoomFor = null;
  let holdNextRevise = null;
  const view = async (name, args) => {
    reads.push({ name, args: structuredClone(args) });
    if (name === 'memory_items') {
      const nb = notebooks.get(args.owner_scope.id);
      return {
        instance_id: bootstrap.instance_id,
        items: [],
        reader_may_write: nb.reader_may_write,
        next_cursor: null,
        relevant_versions: { notebook: nb.version },
      };
    }
    if (name === 'memory_current') {
      const p = pages.get(args.item_id);
      const nb = notebooks.get(p.owner_scope.id);
      return structuredClone({ ...p, reader_may_write: !p.deleted && nb.reader_may_write, relevant_versions: { notebook: nb.version } });
    }
    if (name === 'memory_status') {
      const p = pages.get(args.item_id);
      const nb = notebooks.get(p.owner_scope.id);
      return structuredClone({
        instance_id: p.instance_id,
        source_ref: p.source_ref,
        deleted: p.deleted,
        starred: p.starred,
        star_revision: p.star_revision,
        reader_may_delete: p.reader_may_delete,
        reader_may_write: !p.deleted && nb.reader_may_write,
      });
    }
    if (name === 'topic') {
      if (failNextRoomFor === args.topic_id) {
        failNextRoomFor = null;
        throw Error('transient topic failure');
      }
      const r = rooms.get(args.topic_id);
      return { participants: r.agents.map(actor_id => ({ actor_id, kind: 'agent', enabled: true })) };
    }
    throw Error(`Unexpected view ${name}`);
  };

  const api = {
    view,
    command: async envelope => {
      commands.push(structuredClone(envelope));
      if (envelope.kind === 'memory.revise') {
        if (holdNextRevise) {
          const gate = holdNextRevise;
          holdNextRevise = null;
          await gate;
        }
        const p = pages.get(envelope.target.item_id);
        const nb = notebooks.get(p.owner_scope.id);
        p.source_ref.revision += 1;
        Object.assign(p, structuredClone(envelope.args));
        nb.version += 1;
        return {
          instance_id: bootstrap.instance_id,
          operation_id: envelope.operation_id,
          kind: envelope.kind,
          status: 'committed',
          recorded: true,
          result: { item_id: p.source_ref.id, revision: p.source_ref.revision, source_ref: structuredClone(p.source_ref), notebook_version: nb.version },
        };
      }
      if (envelope.kind === 'memory.star') {
        const p = pages.get(envelope.target.item_id);
        if (envelope.expected.star_revision !== p.star_revision) {
          return {
            instance_id: bootstrap.instance_id,
            operation_id: envelope.operation_id,
            kind: envelope.kind,
            status: 'rejected',
            recorded: false,
            error: { code: 'REVISION_CONFLICT', message: 'Star changed elsewhere.' },
          };
        }
        p.starred = Boolean(envelope.args.starred);
        p.star_revision += 1;
        return {
          instance_id: bootstrap.instance_id,
          operation_id: envelope.operation_id,
          kind: envelope.kind,
          status: 'committed',
          recorded: true,
          result: { item_id: p.source_ref.id, starred: p.starred, star_revision: p.star_revision },
        };
      }
      throw Error(`Unexpected command ${envelope.kind}`);
    },
  };

  const askIn = async scope => {
    const { participants } = await view('topic', { topic_id: scope.id });
    return { topicId: scope.id, agents: participants.filter(p => p.kind === 'agent' && p.enabled).map(p => p.actor_id) };
  };

  const windows = new NotebookWindows({
    layer,
    api,
    bootstrap,
    scope: JSON.stringify(['topic', 't-open', null]),
    current: () => true,
    openFull: () => {},
    openMobile: () => {},
    open: () => {},
    dock: () => {},
    read: view,
    readPage: async () => null,
    readSource: ref => view('source', ref),
    created: () => {},
    make: (id, host, header, mode, closeDeleted) => new NotebookPage({
      doc, host, header, item: id, mode, closeDeleted, api, bootstrap,
      read: (name, args) => windows.readView(name, args),
      send: () => { throw Error('Unexpected send'); },
      askIn,
      place: async scope => ({ href: '/?topic=' + scope.id, title: 'Place ' + scope.id }),
      viewPreference: { get: () => mode ?? 'cards', set() {} },
      shortKeys: true,
      idSuffix: '-win-' + id,
    }),
  });

  t.after(async () => {
    try {
      windows.dispose();
      await Promise.all(lifetimes);
    } finally {
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  });

  return {
    windows, definePage, pages, notebooks, rooms, reads, commands,
    setFailNextRoom: tid => { failNextRoomFor = tid; },
    setHoldNextRevise: promise => { holdNextRevise = promise; },
  };
}

test('867 0, 1 and 3 windows on agentless topics read only 1 memory_items probe per Notebook on unrelated commits', async t => {
  const env = setupEnv(t);
  env.definePage('p1', 't-agentless-1', { agents: [] });
  env.definePage('p2', 't-agentless-2', { agents: [] });
  env.definePage('p3', 't-agentless-3', { agents: [] });

  // 0 windows: two consecutive refreshes read nothing
  env.reads.length = 0;
  await env.windows.refresh();
  await env.windows.refresh();
  assert.deepEqual(env.reads, []);

  // 1 window on an agentless topic: open discovers room once; two unrelated commits do 1 memory_items probe each
  assert.equal(await env.windows.open('p1'), true);
  const w1 = env.windows.windows.get('p1').page;
  assert.equal(w1.roomConfirmed, true);
  assert.deepEqual(w1.room, { topicId: 't-agentless-1', agents: [] });
  const chatItem = w1.cardMenuItems(w1.cardRef(0)).find(x => x.key === 'chat');
  assert.equal(chatItem.disabled, true);
  assert.equal(chatItem.description, 'No agent in this topic yet');

  for (let pass = 0; pass < 2; pass++) {
    env.reads.length = 0;
    await env.windows.refresh();
    assert.deepEqual(env.reads.map(r => r.name), ['memory_items']);
  }

  // 3 windows across 3 distinct agentless topics: each unrelated commit does 3 memory_items probes and 0 status/topic reads
  assert.equal(await env.windows.open('p2'), true);
  assert.equal(await env.windows.open('p3'), true);
  for (let pass = 0; pass < 2; pass++) {
    env.reads.length = 0;
    await env.windows.refresh();
    assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_items', 'memory_items']);
  }
});

test('867 3 windows in the same Notebook share 1 memory_items probe per unrelated commit', async t => {
  const env = setupEnv(t);
  env.definePage('s1', 't-shared', { agents: [] });
  env.definePage('s2', 't-shared', { agents: [] });
  env.definePage('s3', 't-shared', { agents: [] });

  for (const id of ['s1', 's2', 's3']) assert.equal(await env.windows.open(id), true);

  for (let pass = 0; pass < 2; pass++) {
    env.reads.length = 0;
    await env.windows.refresh();
    assert.deepEqual(env.reads, [{ name: 'memory_items', args: { owner_scope: { kind: 'topic', id: 't-shared' }, limit: 1 } }]);
  }
});

test('867 failed room discovery heals on commit, changed pages/deletions/permissions update, and saved drafts persist', async t => {
  const env = setupEnv(t);
  env.definePage('p1', 't-room', { agents: [], draft: true });
  env.setFailNextRoom('t-room');

  assert.equal(await env.windows.open('p1'), true);
  const page = env.windows.windows.get('p1').page;
  assert.equal(page.roomConfirmed, false);
  assert.equal(page.drafted(), true);

  // Next unrelated commit retries the failed room read once and confirms the agentless topic, then stops polling topic
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'topic']);
  assert.equal(page.roomConfirmed, true);
  assert.deepEqual(page.room, { topicId: 't-room', agents: [] });

  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items']);

  // Keep a local unsaved card draft across an unrelated commit, then flush it:
  // the self-save's own commit must probe only memory_items without re-reading memory_current or topic.
  page.edit(0);
  page.editing.field.value = 'First\n\nLocal draft words';
  page.save();
  assert.equal(page.writing.dirty, true);
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items']);
  assert.match(page.writing.value.body, /Local draft words/);
  page.finish();
  env.reads.length = 0;
  await page.writing.flush();
  assert.equal(page.writing.dirty, false);
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items'], 'self-save commit does not re-read memory_current or topic');

  // External revision to the page updates memory_current when the Notebook version moves,
  // while confirmed agentless rooms still do not re-read topic on Notebook edits.
  const p = env.pages.get('p1');
  p.source_ref.revision += 1;
  p.body = '## First\n\nUpdated from elsewhere\n';
  env.notebooks.get('t-room').version += 1;

  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_current']);
  assert.match(deckBody(page.deck), /Updated from elsewhere/);

  // External page deletion and restore propagate on Notebook version bumps;
  // unrelated commits while deleted still probe only memory_items.
  p.source_ref.revision += 1;
  p.deleted = true;
  env.notebooks.get('t-room').version += 1;
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_current']);
  assert.equal(page.writing.deleted, true);

  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items']);

  p.source_ref.revision += 1;
  p.deleted = false;
  env.notebooks.get('t-room').version += 1;
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_current']);
  assert.equal(page.writing.deleted, false);

  // Permission change (e.g. outcome reached -> reader_may_write: false) without notebook version bump updates status
  env.notebooks.get('t-room').reader_may_write = false;
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_status']);
  assert.equal(page.readOnly, true);
});

test('867 page move clears stale room on failed destination read, probes destination during Text conflict, and heals star conflict', async t => {
  const env = setupEnv(t);
  env.definePage('m1', 't-origin', { agents: ['origin-agent'] });
  env.notebooks.set('t-dest', { version: 5, reader_may_write: true });
  env.rooms.set('t-dest', { topicId: 't-dest', agents: ['dest-agent'] });
  env.notebooks.set('t-third', { version: 9, reader_may_write: true });
  env.rooms.set('t-third', { topicId: 't-third', agents: [] });

  assert.equal(await env.windows.open('m1'), true);
  const page = env.windows.windows.get('m1').page;
  assert.deepEqual(page.room, { topicId: 't-origin', agents: ['origin-agent'] });

  // External move to t-dest with a transient destination topic read failure:
  // must immediately drop origin-agent so Chat cannot target the old topic, then heal on next commit.
  const p = env.pages.get('m1');
  p.owner_scope = { kind: 'topic', id: 't-dest' };
  p.topic_id = 't-dest';
  p.source_ref.revision += 1;
  env.notebooks.get('t-origin').version += 1;
  env.notebooks.get('t-dest').version += 1;
  env.setFailNextRoom('t-dest');

  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_current', 'topic']);
  assert.equal(page.room, null, 'stale origin room must not survive move when destination read fails');
  assert.equal(page.roomConfirmed, false);
  const chatWhileUnconfirmed = page.cardMenuItems(page.cardRef(0)).find(x => x.key === 'chat');
  assert.equal(chatWhileUnconfirmed.disabled, true);

  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'topic']);
  assert.deepEqual(page.room, { topicId: 't-dest', agents: ['dest-agent'] });
  assert.equal(page.roomConfirmed, true);

  // Move to t-third while holding an unmergeable Text-mode local edit (conflict):
  // subsequent unrelated commits must probe t-third (pageState.owner_scope), never loop on t-dest vs t-third!
  page.switchView('text');
  page.text.value = '## First\n\nLocal conflicting text edit';
  page.textEdited();
  assert.equal(page.writing.dirty, true);

  p.owner_scope = { kind: 'topic', id: 't-third' };
  p.topic_id = 't-third';
  p.source_ref.revision += 1;
  p.body = '## First\n\nRemote conflicting edit after move\n';
  env.notebooks.get('t-dest').version += 1;
  env.notebooks.get('t-third').version += 1;

  env.reads.length = 0;
  await env.windows.refresh();
  assert.equal(Boolean(page.writing.conflict), true);
  assert.deepEqual(page.room, { topicId: 't-third', agents: [] }, 'move during local conflict must immediately switch room to destination');
  assert.equal(page.header.eyebrow.text, '← Place t-third');
  const chatDuringConflict = page.cardMenuItems(page.cardRef(0)).find(x => x.key === 'chat');
  assert.equal(chatDuringConflict.disabled, true);

  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads, [{ name: 'memory_items', args: { owner_scope: { kind: 'topic', id: 't-third' }, limit: 1 } }]);

  // Resolve conflict with "Use saved version": room and header stay on t-third, never reverting to t-dest
  const useSaved = [...page.conflictPanel.children].find(n => n.textContent === 'Use saved version');
  assert.ok(useSaved);
  await useSaved.onclick();
  page.switchView('cards');
  assert.deepEqual(page.room, { topicId: 't-third', agents: [] });
  assert.equal(page.header.eyebrow.text, '← Place t-third');
  assert.equal(page.header.title.contains(page.titleControl), true);
  assert.equal(page.header.title.textContent, '', 'paintHeader must not write raw textContent when titleControl owns header.title');

  // Active rename input (titleBox) survives paintHeader() on a move commit
  assert.equal(page.rename(), true);
  assert.equal(page.header.title.contains(page.titleBox), true);
  await page.paintHeader();
  assert.equal(page.header.title.contains(page.titleBox), true);
  assert.equal(page.header.title.textContent, '');
  await page.endRename(false);

  // Cross-tab / batch star change while an autosave (writing.running) is concurrently in flight:
  // rejected memory.star waits for writing.running and heals star_revision via readStatus({force: true}).
  let releaseRevise;
  env.setHoldNextRevise(new Promise(resolve => { releaseRevise = resolve; }));
  page.edit(0);
  page.editing.field.value = 'First\n\nConcurrent save while starring';
  page.save();
  page.finish();
  const saving = page.writing.flush();
  assert.ok(page.writing.running);

  p.starred = false;
  p.star_revision = 4;
  env.reads.length = 0;
  const starAttempt = page.pageAction('memory.star', { starred: false });
  await Promise.resolve();
  await Promise.resolve();
  releaseRevise();
  await Promise.all([saving, starAttempt]);
  assert.equal(env.reads.some(r => r.name === 'memory_status'), true);
  assert.equal(page.writing.pageState.starred, false);
  assert.equal(page.writing.pageState.star_revision, 4);

  await page.pageAction('memory.star', { starred: true });
  assert.equal(page.writing.pageState.starred, true);
  assert.equal(page.writing.pageState.star_revision, 5);
});
