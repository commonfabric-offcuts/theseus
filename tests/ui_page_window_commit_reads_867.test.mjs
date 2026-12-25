import test from 'node:test';
import assert from 'node:assert/strict';
import { NotebookWindows } from '../web/notebook-windows.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';
import { NotebookSheet } from '../web/notebook-sheet.mjs';
import { NotebookRailMenu } from '../web/notebook-rail-menu.mjs';
import { RecordedActionChanges } from '../web/recorded-refresh.mjs';
import { SidebarChanges } from '../web/sidebar-refresh.mjs';
import { OutcomeChanges } from '../web/outcome-refresh.mjs';
import { deckBody } from '../web/deck.mjs';
import { miniDocument, matches } from './fixtures/mini_dom.mjs';

function setupEnv(t, { admission = false, externalStarChanges = false } = {}) {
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
    n.cloneNode = deep => {
      const clone = doc.createElement(tag);
      clone.className = n.className; clone.textContent = n.textContent;
      for (const [key, value] of Object.entries(n.attributes)) clone.setAttribute(key, value);
      if (deep) clone.append(...n.children.map(c => typeof c === 'object' ? c.cloneNode(true) : c));
      return clone;
    };
    if (tag === 'dialog') {
      n.open = false;
      n.close = () => { n.open = false; n.removeAttribute('open'); };
      n.showModal = () => { n.open = true; n.modal = true; n.setAttribute('open', ''); };
      n.show = () => { n.open = true; n.modal = false; n.setAttribute('open', ''); };
    }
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
  doc.getElementById = id => doc.body.querySelector('#' + id) ?? doc.byId(id);
  const pencil = doc.createElement('svg'); pencil.setAttribute('viewBox', '0 0 24 24'); pencil.setAttribute('data-pencil-glyph', '');
  const pencilPath = doc.createElement('path'); pencilPath.setAttribute('d', 'M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z M13.5 6.5l4 4');
  pencil.append(pencilPath); doc.byId('new-message').append(pencil);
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
  set('scrollX', 0);
  set('scrollY', 0);
  set('scrollTo', () => {});
  set('getComputedStyle', win.getComputedStyle);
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
    ...(admission ? {
      transport: {
        read_admission: {
          version: 1,
          header: 'X-AIM-Read-Class',
          foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
          background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 },
        },
      },
    } : {}),
  };

  const notebooks = new Map();
  const pages = new Map();
  const rooms = new Map();
  const reads = [];
  const commands = [];
  const changeRows = [];
  let changeSeq = 0;

  function recordChange(scopeKind, scopeId, resourceKind, resourceId, version) {
    changeSeq += 1;
    changeRows.push({ seq: changeSeq, scope_kind: scopeKind, scope_id: scopeId, resource_kind: resourceKind, resource_id: resourceId, version });
  }

  function externalStar(id, starred) {
    const p = pages.get(id);
    p.starred = Boolean(starred);
    p.star_revision += 1;
    recordChange('actor', bootstrap.actor, 'memory_star', id, p.star_revision);
    return p.star_revision;
  }

  function definePage(id, topicId, { title = `Page ${id}`, body = `## First\n\nBody of ${id}\n`, draft = false, starred = true, star_revision = starred ? 1 : 0, agents = [], reader_may_write = true } = {}) {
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
      starred,
      star_revision,
      attachments: [],
      references: [],
      reader_may_write,
      reader_may_delete: true,
      commit_seq: 1,
    });
  }

  let failNextRoomFor = null;
  let holdNextRevise = null;
  const holdNextStatus = new Map();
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
      const snapshot = structuredClone({
        instance_id: p.instance_id,
        source_ref: p.source_ref,
        deleted: p.deleted,
        starred: p.starred,
        star_revision: p.star_revision,
        reader_may_delete: p.reader_may_delete,
        reader_may_write: !p.deleted && nb.reader_may_write,
      });
      const intercept = holdNextStatus.get(args.item_id);
      if (intercept) {
        holdNextStatus.delete(args.item_id);
        intercept.snapshotted();
        await intercept.gate;
      }
      return snapshot;
    }
    if (name === 'topic') {
      if (failNextRoomFor === args.topic_id) {
        failNextRoomFor = null;
        throw Error('transient topic failure');
      }
      const r = rooms.get(args.topic_id);
      return { participants: r.agents.map(actor_id => ({ actor_id, kind: 'agent', enabled: true })) };
    }
    if (name === 'changes') {
      const { scope, cursor = null } = args;
      const head = changeSeq;
      const covered_versions = scope.kind === 'actor' ? {}
        : scope.kind === 'workspace' ? { workspace: 1, notebook: notebooks.get(scope.id)?.version ?? 0 }
        : { topic: 1, notebook: notebooks.get(scope.id)?.version ?? 0 };
      const checkpoint = {
        v: 1,
        kind: 'checkpoint',
        instance_id: bootstrap.instance_id,
        actor_id: bootstrap.actor,
        authority_id: bootstrap.authority.authority_id,
        authority_epoch: bootstrap.authority.authority_epoch,
        scope: structuredClone(scope),
        after_seq: head,
      };
      if (!cursor) {
        return { instance_id: bootstrap.instance_id, scope: structuredClone(scope), baseline: true, items: [], has_more: false, continuation: null, checkpoint, covered_versions };
      }
      const items = changeRows
        .filter(r => r.scope_kind === scope.kind && r.scope_id === scope.id && r.seq > cursor.after_seq && r.seq <= head)
        .map(({ seq, resource_kind, resource_id, version }) => ({ seq, resource_kind, resource_id, version }));
      return { instance_id: bootstrap.instance_id, scope: structuredClone(scope), baseline: false, items, has_more: false, continuation: null, checkpoint, covered_versions };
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
        recordChange('actor', bootstrap.actor, 'memory_star', p.source_ref.id, p.star_revision);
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
    externalStarChanges: () => externalStarChanges,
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

  const extraCleanups = [];
  t.after(async () => {
    try {
      for (const fn of extraCleanups) fn();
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
    doc, bootstrap, api, view, askIn, windows, definePage, externalStar, recordChange, pages, notebooks, rooms, reads, commands,
    onCleanup: fn => extraCleanups.push(fn),
    setFailNextRoom: tid => { failNextRoomFor = tid; },
    setHoldNextRevise: promise => { holdNextRevise = promise; },
    holdNextStatusFor: itemId => {
      let release, snapshotted;
      const ready = new Promise(resolve => { snapshotted = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      holdNextStatus.set(itemId, { gate, snapshotted });
      return { ready, release };
    },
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

test('867 cross-tab or batch memory_star change updates only the affected page menu Star <-> Unstar via existing actor changes without pressing first', async t => {
  const env = setupEnv(t, { admission: true, externalStarChanges: true });
  env.notebooks.set('w-open', { version: 1, reader_may_write: true });
  env.notebooks.set('t-open', { version: 1, reader_may_write: true });
  env.definePage('p1', 't-star-1', { starred: false, star_revision: 0, agents: [] });
  env.definePage('p2', 't-star-2', { starred: false, star_revision: 0, agents: [] });
  env.definePage('s1', 't-star-1', { starred: false, star_revision: 0, agents: [] });

  // Mount NotebookSheet alongside floating NotebookWindows, fed by the shell's RecordedActionChanges
  const sheet = new NotebookSheet({
    doc: env.doc,
    read: env.view,
    fullHref: id => '/?page=' + id,
    openStack: async () => false,
    goBack: () => {},
    make: (id, host, header, suffix) => new NotebookPage({
      doc: env.doc, host, header, item: id, mode: 'cards', api: env.api, bootstrap: env.bootstrap,
      read: env.view, send: () => { throw Error('Unexpected send'); }, askIn: env.askIn,
      place: async scope => ({ href: '/?topic=' + scope.id, title: 'Place ' + scope.id }),
      viewPreference: { get: () => 'cards', set() {} }, idSuffix: suffix,
    }),
  });
  env.onCleanup(() => sheet.retire());

  const observeStars = stars => Promise.all([
    env.windows.observeMemoryStars(stars),
    sheet.observeMemoryStars(stars),
  ]);
  const recorded = new RecordedActionChanges({
    bootstrap: env.bootstrap,
    workspaceId: 'w-open',
    topicId: 't-open',
    read: env.view,
    current: () => true,
    onMemoryStars: observeStars,
  });
  await recorded.baseline();

  assert.equal(await env.windows.open('p1'), true);
  assert.equal(await env.windows.open('p2'), true);
  await sheet.open('s1');
  const w1 = env.windows.windows.get('p1').page;
  const w2 = env.windows.windows.get('p2').page;
  const sp = sheet.current;
  const starMenuLabel = p => p.menuItems().find(x => x.key === 'star').label;

  assert.equal(starMenuLabel(w1), 'Star');
  assert.equal(starMenuLabel(w2), 'Star');
  assert.equal(starMenuLabel(sp), 'Star');
  assert.equal(sheet.starButton.getAttribute('aria-label'), 'Star');

  // Unrelated commit: RecordedActionChanges reads its 3 scopes; windows.refresh() reads ONLY 2 memory_items probes (0 memory_status)
  env.reads.length = 0;
  const unrelatedBatch = await recorded.next();
  unrelatedBatch.accept();
  assert.deepEqual(env.reads.map(r => r.name), ['changes', 'changes', 'changes']);
  env.reads.length = 0;
  await env.windows.refresh();
  await sheet.followed(sp);
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_items', 'memory_items']);

  // External star on p1 (from another tab or memory.batch): Notebook version and reader_may_write unchanged.
  // Only p1 reads memory_status; p2 and s1 do 0 memory_status reads; p1 menu updates to "Unstar" without pressing first!
  env.externalStar('p1', true);
  env.reads.length = 0;
  const starBatch1 = await recorded.next();
  starBatch1.accept();
  await env.windows.refresh();
  await sheet.followed(sp);
  const statusReads1 = env.reads.filter(r => r.name === 'memory_status');
  assert.deepEqual(statusReads1, [{ name: 'memory_status', args: { item_id: 'p1' } }], 'only the starred page refreshes memory_status');
  assert.equal(starMenuLabel(w1), 'Unstar', 'open window menu updates to Unstar before pressing');
  assert.equal(w1.writing.pageState.star_revision, 1);
  assert.equal(starMenuLabel(w2), 'Star');

  // First press on "Unstar" in w1 now has fresh star_revision=1 and commits cleanly without REVISION_CONFLICT!
  const unstarChoice = w1.menuItems().find(x => x.key === 'star');
  assert.equal(unstarChoice.label, 'Unstar');
  await unstarChoice.act();
  assert.equal(w1.writing.actionError, null);
  assert.equal(w1.writing.pageState.starred, false);
  assert.equal(w1.writing.pageState.star_revision, 2);
  assert.equal(starMenuLabel(w1), 'Star');

  // Drain own star change, then verify external star -> external unstar on both floating window p1 and sheet s1 without pressing!
  (await recorded.next()).accept();
  env.externalStar('p1', true);
  env.externalStar('s1', true);
  const starBatch2 = await recorded.next();
  starBatch2.accept();
  await env.windows.refresh();
  await sheet.followed(sp);
  assert.equal(starMenuLabel(w1), 'Unstar');
  assert.equal(starMenuLabel(sp), 'Unstar');
  assert.equal(sheet.starButton.getAttribute('aria-label'), 'Unstar');

  env.externalStar('p1', false);
  env.externalStar('s1', false);
  env.reads.length = 0;
  const unstarBatch = await recorded.next();
  unstarBatch.accept();
  await env.windows.refresh();
  await sheet.followed(sp);
  assert.deepEqual(env.reads.filter(r => r.name === 'memory_status').map(r => r.args.item_id).sort(), ['p1', 's1']);
  assert.equal(starMenuLabel(w1), 'Star', 'open window menu updates back to Star after external unstar');
  assert.equal(starMenuLabel(sp), 'Star', 'sheet menu updates back to Star after external unstar');
  assert.equal(sheet.starButton.getAttribute('aria-label'), 'Star');

  // Also verify SidebarChanges and OutcomeChanges forward memory_star identically
  const seenSidebar = [], seenOutcome = [];
  const sidebar = new SidebarChanges({
    bootstrap: env.bootstrap, read: env.view, current: () => true,
    context: () => ({ scopes: [], topics: new Map(), starredTopics: new Set(), pages: new Map() }),
    onMemoryStars: stars => { if (stars) seenSidebar.push([...stars.entries()]); },
  });
  (await sidebar.next()).accept();
  const outcome = new OutcomeChanges({
    api: env.api, bootstrap: env.bootstrap, workspaceId: 'w-open', current: () => true,
    onMemoryStars: stars => { if (stars) seenOutcome.push([...stars.entries()]); },
  });
  await outcome.baseline();
  env.externalStar('p2', true);
  (await sidebar.next()).accept();
  (await outcome.next()).accept();
  assert.deepEqual(seenSidebar, [[['p2', 1]]]);
  assert.deepEqual(seenOutcome, [[['p2', 1]]]);

  // Folded floating window stays quiet on external star until unfolded
  const e2 = env.windows.windows.get('p2');
  e2.frame.state.folded = true;
  e2.folded = true;
  env.externalStar('p2', false);
  env.reads.length = 0;
  (await recorded.next()).accept();
  await env.windows.refresh();
  assert.deepEqual(env.reads.filter(r => r.name === 'memory_status'), [], 'folded window does not read memory_status while folded');
  e2.frame.state.folded = false;
  e2.frame.layout();
  await e2.refreshing;
  assert.equal(starMenuLabel(w2), 'Star', 'unfolding refreshes deferred star update');
});

test('867 standalone NotebookWindows and NotebookSheet (without shell actor changes) update Star <-> Unstar via their own actor changes cursors', async t => {
  const env = setupEnv(t, { admission: true, externalStarChanges: false });
  env.definePage('p1', 't-solo-1', { starred: false, star_revision: 0, agents: [] });
  env.definePage('p2', 't-solo-2', { starred: false, star_revision: 0, agents: [] });
  env.definePage('s1', 't-solo-1', { starred: false, star_revision: 0, agents: [] });

  const sheet = new NotebookSheet({
    doc: env.doc,
    read: env.view,
    bootstrap: env.bootstrap,
    externalStarChanges: () => false,
    fullHref: id => '/?page=' + id,
    openStack: async () => false,
    goBack: () => {},
    make: (id, host, header, suffix) => new NotebookPage({
      doc: env.doc, host, header, item: id, mode: 'cards', api: env.api, bootstrap: env.bootstrap,
      read: env.view, send: () => { throw Error('Unexpected send'); }, askIn: env.askIn,
      place: async scope => ({ href: '/?topic=' + scope.id, title: 'Place ' + scope.id }),
      viewPreference: { get: () => 'cards', set() {} }, idSuffix: suffix,
    }),
  });
  env.onCleanup(() => sheet.retire());

  assert.equal(await env.windows.open('p1'), true);
  assert.equal(await env.windows.open('p2'), true);
  await sheet.open('s1');
  const w1 = env.windows.windows.get('p1').page;
  const w2 = env.windows.windows.get('p2').page;
  const sp = sheet.current;
  const starMenuLabel = p => p.menuItems().find(x => x.key === 'star').label;
  assert.equal(starMenuLabel(w1), 'Star');
  assert.equal(starMenuLabel(sp), 'Star');

  env.externalStar('p1', true);
  env.externalStar('s1', true);
  env.reads.length = 0;
  await env.windows.refresh();
  await sheet.followed(sp);
  assert.deepEqual(env.reads.filter(r => r.name === 'memory_status').map(r => r.args.item_id).sort(), ['p1', 's1']);
  assert.equal(starMenuLabel(w1), 'Unstar');
  assert.equal(starMenuLabel(w2), 'Star');
  assert.equal(starMenuLabel(sp), 'Unstar');

  // Close sheet s1, externally unstar s1 while closed, and reopen s1 -> catches up to Star!
  sheet.close();
  env.externalStar('p1', false);
  env.externalStar('s1', false);
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.filter(r => r.name === 'memory_status'), [{ name: 'memory_status', args: { item_id: 'p1' } }]);
  assert.equal(starMenuLabel(w1), 'Star');

  await sheet.open('s1');
  assert.equal(starMenuLabel(sp), 'Star', 'reopened standalone NotebookSheet catches up external unstar');
  assert.equal(sheet.starButton.getAttribute('aria-label'), 'Star');

  // Rail menu on a folded window syncs monotonic source.star_revision (0 extra reads),
  // and adopting a closed sheet page into a floating window catches up deferred star state!
  const e1 = env.windows.windows.get('p1');
  e1.frame.state.folded = true;
  e1.folded = true;
  env.externalStar('p1', true);
  const railMenu = new NotebookRailMenu({
    loaded: id => id === 'p1' ? w1 : null,
    open: async () => true,
    layout: () => ({ canDock: () => true, docked: true, dossiers: true }),
    mode: () => 'cards',
    current: () => true,
    changed: () => {},
    notice: () => {},
    noticeLine: () => null,
  });
  const freshP1 = await env.view('memory_current', { item_id: 'p1' });
  const railChoices = railMenu.items(freshP1, () => {}, env.doc, env.doc.createElement('div'));
  assert.equal(railChoices.find(x => x.key === 'star').label, 'Unstar', 'rail menu syncs fresh star_revision onto folded loaded page');

  sheet.close();
  env.externalStar('s1', true);
  assert.equal(sheet.detach(sp), true);
  assert.equal(await env.windows.open('s1', { adopted: sp }), true);
  assert.equal(starMenuLabel(sp), 'Unstar', 'floating an adopted closed sheet page catches up external star');
});

test('867 overlapping external star then unstar drains follow-up status across open window, folded-then-unfolded window, and adopted closed sheet', async t => {
  const env = setupEnv(t, { admission: true, externalStarChanges: true });
  env.notebooks.set('w-open', { version: 1, reader_may_write: true });
  env.notebooks.set('t-open', { version: 1, reader_may_write: true });
  env.definePage('p1', 't-overlap-1', { starred: false, star_revision: 0, agents: [] });
  env.definePage('p2', 't-overlap-2', { starred: false, star_revision: 0, agents: [] });
  env.definePage('s1', 't-overlap-3', { starred: false, star_revision: 0, agents: [] });

  const sheet = new NotebookSheet({
    doc: env.doc,
    read: env.view,
    fullHref: id => '/?page=' + id,
    openStack: async () => false,
    goBack: () => {},
    make: (id, host, header, suffix) => new NotebookPage({
      doc: env.doc, host, header, item: id, mode: 'cards', api: env.api, bootstrap: env.bootstrap,
      read: env.view, send: () => { throw Error('Unexpected send'); }, askIn: env.askIn,
      place: async scope => ({ href: '/?topic=' + scope.id, title: 'Place ' + scope.id }),
      viewPreference: { get: () => 'cards', set() {} }, idSuffix: suffix,
    }),
  });
  env.onCleanup(() => sheet.retire());

  const pendingNotifications = [];
  const recorded = new RecordedActionChanges({
    bootstrap: env.bootstrap,
    workspaceId: 'w-open',
    topicId: 't-open',
    read: env.view,
    current: () => true,
    onMemoryStars: stars => {
      pendingNotifications.push(Promise.all([
        env.windows.observeMemoryStars(stars),
        sheet.observeMemoryStars(stars),
      ]));
    },
  });
  await recorded.baseline();

  assert.equal(await env.windows.open('p1'), true);
  assert.equal(await env.windows.open('p2'), true);
  await sheet.open('s1');
  const w1 = env.windows.windows.get('p1').page;
  const w2 = env.windows.windows.get('p2').page;
  const sp = sheet.current;
  const starMenuLabel = p => p.menuItems().find(x => x.key === 'star').label;

  // Path 1: Open floating window receives star (rev 1), first memory_status snapshots rev 1 and stays in flight;
  // unstar (rev 2) and followed refresh arrive before response 1 lands. Must drain rev 2 and settle at "Star"!
  const holdOpen = env.holdNextStatusFor('p1');
  env.externalStar('p1', true);
  env.reads.length = 0;
  pendingNotifications.length = 0;
  (await recorded.next()).accept();
  await holdOpen.ready;

  env.externalStar('p1', false);
  (await recorded.next()).accept();
  const followedOpen = env.windows.refresh();
  await Promise.resolve();
  holdOpen.release();
  await Promise.all([...pendingNotifications, followedOpen]);

  assert.deepEqual(
    env.reads.filter(r => r.name === 'memory_status'),
    [{ name: 'memory_status', args: { item_id: 'p1' } }, { name: 'memory_status', args: { item_id: 'p1' } }],
    'open window drains exactly one targeted follow-up status read and leaves unaffected window p2 untouched'
  );
  assert.equal(w1.writing.pageState.star_revision, 2);
  assert.equal(w1.writing.pageState.starred, false);
  assert.equal(starMenuLabel(w1), 'Star', 'open window settles at Star after overlapping star -> unstar');
  assert.equal(starMenuLabel(w2), 'Star');

  // Pressing Star on w1 after overlapping external star -> unstar commits cleanly at rev 3 without REVISION_CONFLICT
  await w1.menuItems().find(x => x.key === 'star').act();
  assert.equal(w1.writing.actionError, null);
  assert.equal(w1.writing.pageState.star_revision, 3);
  assert.equal(starMenuLabel(w1), 'Unstar');
  (await recorded.next()).accept();
  await Promise.all(pendingNotifications.splice(0));

  // Path 2: Folded floating window starred while folded (0 status reads while folded), then unfolded;
  // while unfold's catch-up memory_status (snapshotted at rev 1) is in flight, external unstar (rev 2) arrives!
  const e2 = env.windows.windows.get('p2');
  e2.frame.state.folded = true;
  e2.folded = true;
  env.externalStar('p2', true);
  env.reads.length = 0;
  (await recorded.next()).accept();
  await Promise.all(pendingNotifications.splice(0));
  assert.deepEqual(env.reads.filter(r => r.name === 'memory_status'), [], 'folded window issues 0 status reads while folded');

  const holdUnfold = env.holdNextStatusFor('p2');
  e2.frame.state.folded = false;
  e2.frame.layout();
  await holdUnfold.ready;

  env.externalStar('p2', false);
  (await recorded.next()).accept();
  const followedUnfold = env.windows.refresh();
  await Promise.resolve();
  holdUnfold.release();
  await Promise.all([...pendingNotifications.splice(0), e2.refreshing, followedUnfold]);

  assert.deepEqual(
    env.reads.filter(r => r.name === 'memory_status'),
    [{ name: 'memory_status', args: { item_id: 'p2' } }, { name: 'memory_status', args: { item_id: 'p2' } }],
    'unfolding window drains overlapping unstar arriving during unfold catch-up'
  );
  assert.equal(w2.writing.pageState.star_revision, 2);
  assert.equal(w2.writing.pageState.starred, false);
  assert.equal(starMenuLabel(w2), 'Star', 'unfolded window settles at Star after overlapping star -> unstar');

  // Path 3: Closed NotebookSheet starred while closed (0 status reads while closed), then adopted into a floating window;
  // while adoption's catch-up memory_status (snapshotted at rev 1) is in flight, external unstar (rev 2) arrives!
  sheet.close();
  env.externalStar('s1', true);
  env.reads.length = 0;
  (await recorded.next()).accept();
  await Promise.all(pendingNotifications.splice(0));
  assert.deepEqual(env.reads.filter(r => r.name === 'memory_status'), [], 'closed sheet issues 0 status reads while closed');

  const holdAdopt = env.holdNextStatusFor('s1');
  assert.equal(sheet.detach(sp), true);
  const adopting = env.windows.open('s1', { adopted: sp });
  await holdAdopt.ready;

  env.externalStar('s1', false);
  (await recorded.next()).accept();
  const followedAdopt = env.windows.refresh();
  await Promise.resolve();
  holdAdopt.release();
  assert.equal(await adopting, true);
  await Promise.all([...pendingNotifications.splice(0), followedAdopt]);

  assert.deepEqual(
    env.reads.filter(r => r.name === 'memory_status'),
    [{ name: 'memory_status', args: { item_id: 's1' } }, { name: 'memory_status', args: { item_id: 's1' } }],
    'adopted closed sheet drains overlapping unstar arriving during adoption catch-up'
  );
  assert.equal(sp.writing.pageState.star_revision, 2);
  assert.equal(sp.writing.pageState.starred, false);
  assert.equal(starMenuLabel(sp), 'Star', 'adopted window settles at Star after overlapping star -> unstar');
});

test('867 actor workspace ownership change refreshes reader_may_delete without extra reads on unrelated commits', async t => {
  const env = setupEnv(t, { admission: true, externalStarChanges: true });
  env.notebooks.set('w-open', { version: 1, reader_may_write: true });
  env.notebooks.set('t-open', { version: 1, reader_may_write: true });
  env.definePage('p1', 't-state-1', { agents: [] });
  env.definePage('p2', 't-state-2', { agents: [] });
  env.pages.get('p1').reader_may_delete = false;

  const recorded = new RecordedActionChanges({
    bootstrap: env.bootstrap,
    workspaceId: 'w-open',
    topicId: 't-open',
    read: env.view,
    current: () => true,
    onMemoryStars: stars => env.windows.observeMemoryStars(stars),
  });
  await recorded.baseline();

  assert.equal(await env.windows.open('p1'), true);
  assert.equal(await env.windows.open('p2'), true);
  const w1 = env.windows.windows.get('p1').page;
  assert.equal(w1.menuItems().some(x => x.key === 'delete'), false);

  // Outcome ownership handoff emits actor workspace change without bumping notebook version or flipping reader_may_write
  env.pages.get('p1').reader_may_delete = true;
  env.recordChange('actor', env.bootstrap.actor, 'workspace', 'w-open', 2);
  env.reads.length = 0;
  (await recorded.next()).accept();
  await env.windows.refresh();
  assert.equal(w1.menuItems().some(x => x.key === 'delete'), true, 'Delete page appears after outcome ownership handoff');

  // Subsequent unrelated commits still do 0 memory_status reads
  env.reads.length = 0;
  (await recorded.next()).accept();
  env.reads.length = 0;
  await env.windows.refresh();
  assert.deepEqual(env.reads.map(r => r.name), ['memory_items', 'memory_items']);

  // Also test exact same-microtask boundary overlap (P1 red-team check):
  // queue observeStarVersion(rev+1) right on the microtask where readStatus #1 resolves
  const holdMicro = env.holdNextStatusFor('p2');
  env.externalStar('p2', true);
  const firstRun = env.windows.observeMemoryStars(new Map([['p2', env.pages.get('p2').star_revision]]));
  await holdMicro.ready;
  let secondRun;
  holdMicro.release();
  env.externalStar('p2', false);
  secondRun = env.windows.observeMemoryStars(new Map([['p2', env.pages.get('p2').star_revision]]));
  await Promise.all([firstRun, secondRun]);
  const w2 = env.windows.windows.get('p2').page;
  assert.equal(w2.writing.pageState.starred, false);
  assert.equal(w2.menuItems().find(x => x.key === 'star').label, 'Star', 'same-turn microtask overlap drains follow-up unstar');

  // Also test outcome.reach (workspace-scoped workspace change) clearing Undo delete on an open deleted page
  env.pages.get('p1').source_ref.revision += 1;
  env.pages.get('p1').deleted = true;
  env.pages.get('p1').reader_may_delete = true;
  env.notebooks.get('t-state-1').version += 1;
  await env.windows.refresh();
  assert.equal(w1.menuItems().some(x => x.key === 'restore'), true);

  env.pages.get('p1').reader_may_delete = false;
  env.notebooks.get('t-state-1').reader_may_write = false;
  env.recordChange('workspace', 'w-open', 'workspace', 'w-open', 3);
  (await recorded.next()).accept();
  await env.windows.refresh();
  assert.equal(w1.menuItems().some(x => x.key === 'restore'), false, 'outcome.reach workspace change clears Undo delete on deleted page');
});
