import test from 'node:test';
import assert from 'node:assert/strict';
import { Element, matches } from './fixtures/mini_dom.mjs';
import { Shell, Places, movesInPlace, hasRails, servedBuild } from '../web/in-place-navigation.mjs';
import { TopicNavigation, routeHref, routeKey, topicWikiTarget } from '../web/topic-navigation.mjs';
import { resolveTopicLink } from '../web/topic-link-route.mjs';
import { Api } from '../web/api.mjs';

const turn = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const held = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// DOM/history adapters only. Shell.move, restore, retirement, history and
// navigation decisions are actual product code; no browser geometry is claimed.
function fixture({ route = { kind: 'topic', id: 't1' }, served = null } = {}) {
  const doc = { title: 'Theseus', activeElement: null };
  class Dom extends Element {
    get nodeType() { return 1; }
    get ownerDocument() { return doc; }
    get childNodes() { return this.children; }
    get firstChild() { return this.children[0] ?? null; }
    get nextSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    matches(selector) { return selector === '[id]' ? Boolean(this.id) : selector === 'h1' ? this.tag === 'h1' : matches(this, selector); }
    querySelectorAll(selector) { return [...this.descendants()].filter(node => node.matches(selector)); }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    blur() { doc.activeElement = doc.body; }
    cloneNode(deep) {
      const clone = new Dom(this.tag, doc);
      Object.assign(clone, { id: this.id, className: this.className, textContent: this.textContent,
        dataset: { ...this.dataset }, attributes: { ...this.attributes }, hidden: this.hidden });
      if (deep) clone.append(...this.children.map(child => child.cloneNode(true)));
      return clone;
    }
  }
  const make = (tag, id = '', className = '') => Object.assign(new Dom(tag, doc), { id, className });
  doc.body = make('body'); doc.body.root = true; doc.documentElement = make('html');
  doc.activeElement = doc.body;
  doc.getElementById = id => doc.body.querySelector('#' + id);
  doc.querySelector = selector => selector === '#main h1' ? doc.getElementById('main').querySelector('h1') : doc.body.querySelector(selector);
  const layout = make('div', '', 'workspace-layout'), rail = make('aside', 'rail'), outline = make('section', 'outline');
  const keyRow = make('a', 'kept-key-row'), brand = make('div', '', 'brand'), foot = make('div', '', 'rail-foot');
  const main = make('main', 'main'), heading = make('h1', 'heading'), content = make('div', 'content');
  const things = make('aside', 'things'), thingsBackdrop = make('div', 'things-backdrop'), railBackdrop = make('div', 'rail-backdrop');
  outline.append(keyRow); rail.append(brand, outline, foot); main.append(heading, content);
  layout.append(rail, main, things, thingsBackdrop); doc.body.append(layout, railBackdrop);
  rail.scrollTop = 173; outline.scrollTop = 41;
  const win = new EventTarget(), events = [], retired = [], loaded = [];
  win.location = { href: new URL(routeHref(route), 'https://fixture/').href,
    assign: href => events.push(['assign', href]), reload: () => events.push(['reload']) };
  win.history = { state: null, went: [], entries: [],
    replaceState(state, _title, href) { this.state = state; if (href !== undefined) win.location.href = new URL(href, win.location.href).href; },
    pushState(state, title, href) { this.replaceState(state, title, href); this.entries.push(href); },
    go(delta) { this.went.push(delta); } };
  win.scrollTo = (...args) => events.push(['scroll', ...args]);
  let holdLoad = null, holding = false;
  const shell = new Shell({ doc, win, build: served ? 'A' : null, ...(served ? { served } : {}),
    reads: { depart: () => events.push(['depart']), stay: () => events.push(['stay']) },
    load: async number => { loaded.push(number); if (holdLoad) await holdLoad.promise; start(); } });
  // Installation has already supplied the template and persistent holders.
  // Retain the actual begin/ready/move/restore paths below.
  shell.install = () => {}; shell.installed = true; shell.pristine = doc.body.cloneNode(true);
  shell.title = doc.title; shell.places = new Places(win.history); shell.drawer = { close() {}, isOpen: () => false };
  function start() {
    const navigation = new TopicNavigation({ current: shell.route(), navigateTarget: (target, still) => {
      if (!shell.go(target, still)) shell.leave(routeHref(target));
    } });
    shell.begin({ open: (target, title) => navigation.openTarget(target, title), retire: ids => retired.push(ids),
      refused: why => events.push(['refused', why.message]), updated: reload => events.push(['updated', reload]) });
    shell.guard(() => holding);
    doc.getElementById('content').textContent = routeHref(shell.route());
    shell.ready({ view: async () => ({}), workspaceId: shell.route().kind === 'workspace' ? shell.route().id : null });
  }
  start();
  const pop = async (href, index) => { win.location.href = new URL(href, win.location.href).href; await shell.popstate({ state: { aimPlace: index } }); await turn(); };
  return { shell, doc, win, rail, outline, keyRow, main, events, retired, loaded, pop,
    hold: value => { holding = value; }, holdLoad: () => { holdLoad = held(); return holdLoad; } };
}

test('901 every topic, Conversation, outcome and root pair moves in place; other routes still load', () => {
  const routes = [{ kind: 'topic', id: 't' }, { kind: 'conversation', id: 'w' }, { kind: 'workspace', id: 'w' }, { kind: 'root' }];
  for (const from of routes) for (const to of routes) assert.equal(movesInPlace(from, to), true, from.kind + ' to ' + to.kind);
  for (const other of [{ kind: 'pipeline', id: 'w' }, { kind: 'health' }, { kind: 'cards', id: 'n' }, { kind: 'create', intent: 'i' }, null]) {
    for (const route of routes) assert.deepEqual([movesInPlace(route, other), movesInPlace(other, route)], [false, false]);
  }
  assert.equal(hasRails({ kind: 'root' }), false, 'root presentation stays unchanged');
  assert.equal(hasRails({ kind: 'workspace', id: 'w' }), true);
});

test('901 actual move retains rail, outline, scroll and key row while replacing main and retiring old IDs', async () => {
  const f = fixture(); f.keyRow.focus(); f.shell.by = 'keys';
  const oldContent = f.doc.getElementById('content'); oldContent.textContent = 'old run';
  let hidden = 0; const pagehide = () => hidden++;
  f.win.addEventListener('pagehide', pagehide); f.shell.scope.add(f.win, 'pagehide', pagehide);
  await f.shell.open({ kind: 'workspace', id: 'w2' }, 'Two'); await turn();
  assert.equal(f.loaded.length, 1);
  assert.equal(f.doc.getElementById('rail') === f.rail, true);
  assert.equal(f.doc.getElementById('outline') === f.outline, true);
  assert.equal(f.doc.getElementById('main') === f.main, false);
  assert.deepEqual([f.rail.scrollTop, f.outline.scrollTop], [173, 41]);
  assert.equal(f.doc.activeElement === f.keyRow, true);
  assert.equal(f.retired[0].get('content') === oldContent, true);
  assert.equal(f.retired[0].has('kept-key-row'), false);
  oldContent.textContent = 'late old response';
  assert.equal(f.doc.getElementById('content').textContent, '?workspace=w2');
  assert.equal(hidden, 1); f.win.dispatchEvent(new Event('pagehide')); assert.equal(hidden, 1);
  assert.deepEqual(f.win.history.entries, ['?workspace=w2']);
  assert.equal(f.events.some(([name]) => name === 'assign' || name === 'reload'), false);
});

test('a hidden retiring feed stays intact through pagehide and leaves before rail restoration without yielding', async () => {
  for (const hidden of [true, false]) {
    const f = fixture(), feed = f.doc.getElementById('content').cloneNode(false);
    feed.id = 'messages'; feed.hidden = hidden;
    const message = feed.cloneNode(false); message.id = 'outgoing-message';
    feed.append(message); f.main.append(feed);
    const events = [], brand = f.rail.querySelector('.brand');
    const onHide = () => events.push(['pagehide', message.isConnected]);
    f.win.addEventListener('pagehide', onHide); f.shell.scope.add(f.win, 'pagehide', onHide);
    const removeBrand = brand.remove.bind(brand);
    brand.remove = () => { events.push(['rail', message.isConnected]); removeBrand(); };
    const removeMain = f.main.remove.bind(f.main);
    f.main.remove = () => {
      events.push(['main', message.isConnected]);
      removeMain();
      queueMicrotask(() => events.push(['next turn', Boolean(f.doc.getElementById('main'))]));
    };
    const transfer = f.shell.topicPreview.transfer.bind(f.shell.topicPreview);
    f.shell.topicPreview.transfer = () => {
      events.push(['preview', Boolean(f.doc.getElementById('main'))]);
      transfer();
    };
    f.keyRow.focus(); f.shell.by = 'keys';
    await f.shell.open({ kind: 'topic', id: 't2' }); await turn();
    assert.deepEqual(events, [
      ['pagehide', true], ...(hidden ? [['main', true], ['rail', false]] : [['rail', true], ['main', true]]),
      ['preview', true], ['next turn', true],
    ]);
    assert.equal(f.retired[0].get('outgoing-message'), message);
    assert.equal(f.main.contains(message), true);
    assert.equal(f.doc.getElementById('main').contains(message), false);
    assert.equal(f.doc.activeElement, f.keyRow);
    assert.deepEqual([f.rail.scrollTop, f.outline.scrollTop], [173, 41]);
  }
});

test('901 root arrival and return use actual ready lifecycle and the same retained outline', async () => {
  const f = fixture({ route: { kind: 'workspace', id: 'w1' } });
  await f.shell.open({ kind: 'root' }); await turn();
  assert.equal(f.shell.handles.route.kind, 'root');
  assert.equal(f.doc.documentElement.hasAttribute('data-rails'), false);
  assert.equal(f.doc.getElementById('outline') === f.outline, true);
  await f.shell.open({ kind: 'topic', id: 't2' }); await turn();
  assert.equal(f.shell.handles.route.kind, 'topic');
  assert.equal(f.doc.getElementById('outline') === f.outline, true);
  assert.equal(f.rail.scrollTop, 173);
  assert.deepEqual(f.win.history.entries, ['/', '?topic=t2']);
});

test('901 actual back and forward traverse workspace and root without adding entries', async () => {
  const f = fixture();
  await f.shell.open({ kind: 'workspace', id: 'w' }); await turn();
  await f.shell.open({ kind: 'root' }); await turn();
  await f.pop('?workspace=w', 1); assert.equal(f.shell.handles.route.kind, 'workspace');
  await f.pop('/', 2); assert.equal(f.shell.handles.route.kind, 'root');
  assert.deepEqual(f.win.history.entries, ['?workspace=w', '/']);
  assert.equal(f.events.some(([name]) => name === 'assign' || name === 'reload'), false);
});

test('901 a second back while an outcome load is held is settled by the actual next run', async () => {
  const f = fixture();
  await f.shell.open({ kind: 'workspace', id: 'w' }); await turn();
  await f.shell.open({ kind: 'root' }); await turn();
  const load = f.holdLoad();
  await f.pop('?workspace=w', 1); await f.pop('?topic=t1', 0);
  assert.ok(f.shell.owed, 'the second Back waits for the run already loading');
  assert.equal(f.shell.owed.pop, true);
  load.resolve(); await turn();
  assert.equal(f.shell.handles.route.kind, 'topic');
  assert.equal(f.shell.handles.route.id, 't1');
  assert.equal(f.shell.owed, null);
  assert.equal(f.events.some(([name]) => name === 'reload'), false);
});

test('901 registered Notebook writing guard refuses in-place departure and keeps the original page', async () => {
  const f = fixture({ route: { kind: 'workspace', id: 'w' } }); f.hold(true);
  await f.shell.open({ kind: 'root' }); await turn();
  assert.equal(f.loaded.length, 0);
  assert.equal(f.doc.getElementById('main') === f.main, true);
  assert.match(f.events.find(([name]) => name === 'refused')?.[1] ?? '', /writing.*saved|saved.*writing/i);
  assert.deepEqual(f.win.history.entries, []);
  f.hold(false); await f.shell.open({ kind: 'root' }); await turn();
  assert.equal(f.loaded.length, 1);
});

test('a second Wiki Back owns history when the first view finishes loading', async () => {
  const f = fixture();
  const home = topicWikiTarget('t1', 'wiki-harbor');
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  const beacon = topicWikiTarget('t1', 'wiki-harbor', 'kp-beacon');
  for (const route of [home, pier, beacon]) f.shell.rememberTopicView(route);
  const pierRead = held(), homeRead = held();
  f.shell.page.open = async route => {
    if (route.wikiPage) await pierRead.promise;
    else await homeRead.promise;
    f.shell.rememberTopicView(route);
  };

  const first = f.pop(routeHref(pier), 2);
  await turn();
  const second = f.pop(routeHref(home), 1);
  pierRead.resolve();
  await first;
  assert.equal(f.shell.popping?.to, 1);
  homeRead.resolve();
  await second;
  assert.equal(f.shell.at, routeKey(home));
  assert.equal(f.shell.placeOfRun, 1);
  assert.deepEqual(f.win.history.entries, [home, pier, beacon].map(routeHref));
  assert.deepEqual(f.win.history.went, []);
});

test('Forward to the shown Wiki page supersedes the pending Back read', async () => {
  const f = fixture();
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  const beacon = topicWikiTarget('t1', 'wiki-harbor', 'kp-beacon');
  for (const route of [pier, beacon]) f.shell.rememberTopicView(route);
  const read = held(), arrivals = [];
  let generation = 0, shown = beacon;
  f.shell.page.open = async route => {
    const mine = ++generation;
    arrivals.push(route);
    if (route.wikiPage === pier.wikiPage) await read.promise;
    if (mine === generation) {
      shown = route;
      f.shell.rememberTopicView(route);
    }
  };

  const back = f.pop(routeHref(pier), 1);
  await turn();
  await f.pop(routeHref(beacon), 2);
  read.resolve();
  await back;
  assert.deepEqual(arrivals, [pier, beacon]);
  assert.deepEqual(shown, beacon);
  assert.equal(f.shell.popping, null);
  assert.deepEqual(f.win.history.went, []);
});

test('a Contents choice takes the address while an earlier Back read is held', async () => {
  const f = fixture();
  const home = topicWikiTarget('t1', 'wiki-harbor');
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  const beacon = topicWikiTarget('t1', 'wiki-harbor', 'kp-beacon');
  for (const route of [home, pier]) f.shell.rememberTopicView(route);
  const read = held();
  f.shell.page.open = async () => { await read.promise; };

  const back = f.pop(routeHref(home), 1);
  await turn();
  f.shell.rememberTopicView(beacon, { explicit: true });
  read.resolve();
  await back;
  assert.equal(f.shell.at, routeKey(beacon));
  assert.equal(f.win.history.entries.at(-1), routeHref(beacon));
  assert.deepEqual(f.win.history.went, []);
});

test('an outline Feed choice during Back is an explicit move', async () => {
  const f = fixture();
  const feed = { kind: 'topic', id: 't1' };
  const home = topicWikiTarget('t1', 'wiki-harbor');
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  for (const route of [home, pier]) f.shell.rememberTopicView(route);
  const read = held(), contexts = [];
  f.shell.page.open = async (route, _title, { popped = false } = {}) => {
    contexts.push(popped);
    if (route.wiki) await read.promise;
    else f.shell.rememberTopicView(feed, { explicit: !popped });
  };

  const back = f.pop(routeHref(home), 1);
  await turn();
  await f.shell.open(feed, 'Feed');
  read.resolve();
  await back;
  assert.deepEqual(contexts, [true, false]);
  assert.equal(f.shell.at, routeKey(feed));
  assert.equal(f.win.history.entries.at(-1), routeHref(feed));
  assert.deepEqual(f.win.history.went, []);
});

test('an explicit Wiki choice waits for an already requested history restoration', async () => {
  const f = fixture();
  const home = topicWikiTarget('t1', 'wiki-harbor');
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  const beacon = topicWikiTarget('t1', 'wiki-harbor', 'kp-beacon');
  for (const route of [home, pier]) f.shell.rememberTopicView(route);
  const read = held();
  f.shell.page.open = async () => { await read.promise; };

  const back = f.pop(routeHref(home), 1);
  await turn();
  read.resolve();
  await back;
  assert.equal(f.shell.places.restoring, 2);
  let remembered = false;
  f.shell.rememberTopicView(beacon, { explicit: true, remembered: () => { remembered = true; } });
  assert.equal(f.shell.at, routeKey(pier));
  assert.equal(remembered, false);
  await f.pop(routeHref(pier), 2);
  assert.equal(f.shell.at, routeKey(beacon));
  assert.equal(f.shell.placeOfRun, 3);
  assert.equal(f.win.history.entries.at(-1), routeHref(beacon));
  assert.deepEqual(f.win.history.went, [1]);
  assert.equal(remembered, true);
});

test('a newer destination can replace a Wiki choice waiting for history restoration', async () => {
  const f = fixture();
  const home = topicWikiTarget('t1', 'wiki-harbor');
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  const beacon = topicWikiTarget('t1', 'wiki-harbor', 'kp-beacon');
  for (const route of [home, pier]) f.shell.rememberTopicView(route);
  f.shell.page.open = async () => false;
  await f.pop(routeHref(home), 1);
  let current = true;
  f.shell.rememberTopicView(beacon, { explicit: true, current: () => current });
  current = false;
  await f.pop(routeHref(pier), 2);
  assert.equal(f.shell.at, routeKey(pier));
  assert.equal(f.win.history.entries.at(-1), routeHref(pier));
  assert.deepEqual(f.win.history.went, [1]);
});

test('a new view press works while a completed Wiki Back finishes reading', async () => {
  const f = fixture();
  const feed = { kind: 'topic', id: 't1' };
  const home = topicWikiTarget('t1', 'wiki-harbor');
  const pier = topicWikiTarget('t1', 'wiki-harbor', 'kp-pier');
  for (const route of [home, pier]) f.shell.rememberTopicView(route);
  const sections = held();
  f.shell.page.open = async route => {
    f.shell.rememberTopicView(route);
    await sections.promise;
  };

  const back = f.pop(routeHref(home), 1);
  await turn();
  f.shell.rememberTopicView(feed);
  sections.resolve();
  await back;
  assert.equal(f.shell.at, routeKey(feed));
  assert.equal(f.win.history.entries.at(-1), routeHref(feed));
  assert.deepEqual(f.win.history.went, []);
});

test('901 writing becoming held during the build read refuses and a refused Back restores its history place', async () => {
  const answer = held(), f = fixture({ route: { kind: 'workspace', id: 'w' }, served: () => answer.promise });
  await f.shell.open({ kind: 'root' });
  f.hold(true); answer.resolve('A'); await turn();
  assert.equal(f.loaded.length, 0); assert.deepEqual(f.win.history.entries, []);
  await f.pop('?topic=t', -1);
  assert.deepEqual(f.win.history.went, [1]);
  assert.equal(f.loaded.length, 0);
});

test('901 a changed build still loads safely or keeps held writing with the existing update notice', async () => {
  for (const holding of [false, true]) {
    const f = fixture({ route: { kind: 'workspace', id: 'w' }, served: async () => 'B' }); f.hold(holding);
    await f.shell.open({ kind: 'root' }); await turn();
    assert.equal(f.loaded.length, 0);
    assert.equal(f.events.some(([name]) => name === 'assign'), !holding);
    assert.equal(f.events.some(([name]) => name === 'updated'), holding);
  }
});

test('1005 a shared queued read retired by navigation is never dispatched; the new run reads',async()=>{
  const {shell}=fixture(),gate=held(),entered=held(),calls=[];
  shell.ready({view:async(name)=>{calls.push(name);if(name==='held'){entered.resolve();await gate.promise;}return{name};}});
  const first=shell.view('held',{});await entered.promise;
  let current=true;const old=shell.view('retired',{},'foreground',()=>current);
  const rejected=assert.rejects(old,error=>error.code==='READ_SUPERSEDED');current=false;
  gate.resolve();await first;await rejected;assert.deepEqual(calls,['held']);
  assert.deepEqual(await shell.view('new',{},'foreground'),{name:'new'});assert.deepEqual(calls,['held','new']);
});

test('1005 retained topics come from the followed outline without the rails installer',()=>{
 const {shell}=fixture();assert.equal(shell.outline,null);
 const topic={id:'t1',workspace_id:'w1'},bootstrap={instance_id:'i1'},rail={},calls=[];
 shell.follow({ready(){}});
 const outline={topicsFor(...args){calls.push(args);return rail;}};
 const unfollow=shell.follow(outline);assert.equal(shell.outline,outline);
 assert.equal(shell.outline.topicsFor(bootstrap,topic,20),rail);assert.deepEqual(calls,[[bootstrap,topic,20]]);
 unfollow();assert.equal(shell.outline,null,'no stale owner survives removal');
});

test('449 source reads resume when an authored opening has to wait for the build', async () => {
  const retry = held(), holds = [];
  let checks = 0;
  const f = fixture({ served: async () => ++checks === 1 ? undefined : 'A' });
  f.shell.pause = () => retry.promise;
  const opening = {
    holdSourceReads: () => {
      holds.push('held');
      return { release: () => holds.push('released'), cancel: () => holds.push('cancelled') };
    },
    confirm: async () => false,
  };
  assert.equal(f.shell.go({ kind: 'topic', id: 't2' }, () => true, 'Topic', 0, opening), true);
  await turn();
  assert.deepEqual(holds, ['held', 'released']);
  assert.deepEqual(f.win.history.entries, []);
  retry.resolve();
  await turn();
  assert.deepEqual(holds, ['held', 'released']);
  assert.deepEqual(f.win.history.entries, []);
});



const ordinaryOpeningBootstrap = {
  build: 'A', instance_id: 'instance', actor: 'reader',
  authority: { authority_id: 'authority', authority_epoch: 'epoch' },
  transport: { read_admission: {
    version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 },
  } },
};

test('1752 a newer ordinary switch starts before its superseded opening answers', { timeout: 5000 }, async t => {
  const oldRead = held(), first = held(), second = held();
  const skipped = 't-' + 'b'.repeat(32), latest = 't-' + 'c'.repeat(32);
  const bootstrap = ordinaryOpeningBootstrap;
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/bootstrap') return Response.json(bootstrap);
    const { name, args } = JSON.parse(options.body);
    assert.equal(name, 'topic_opening');
    reads.push(args.topic_id);
    if (args.topic_id === skipped) {
      first.resolve();
      await oldRead.promise;
      return expiredOpeningSession();
    } else {
      assert.equal(args.topic_id, latest);
      second.resolve();
    }
    return Response.json({ instance_id: bootstrap.instance_id, error: { code: 'UNKNOWN_VIEW' } });
  });
  const f = fixture({ served: async () => 'A' });
  f.doc.body.dataset.ready = 'yes';
  Object.assign(f.shell.handles, { api: new Api('fixture-session'), bootstrap });
  const route = id => ({ kind: 'topic', id });
  const ready = held();
  let fences = 0;
  f.shell.page.sessionRefused = () => { fences++; };
  f.shell.follow({ ready: handles => { if (handles.route.id === latest) ready.resolve(); } });
  try {
    assert.equal(await f.shell.open(route(skipped), 'Skipped'), true);
    await first.promise;
    await turn();
    assert.equal(f.shell.route().id, 't1');
    assert.equal(f.doc.getElementById('main'), f.main);
    assert.equal(f.doc.body.dataset.ready, 'yes');
    const choosing = f.shell.open(route(latest), 'Latest');
    await second.promise;
    await choosing;
    oldRead.resolve();
    await ready.promise;
    assert.equal(fences, 0, 'a reply for the superseded request does not fence the latest move');
    assert.deepEqual(reads, [skipped, latest]);
    assert.deepEqual(f.win.history.entries, [routeHref(route(latest))]);
    assert.equal(f.retired.length, 1);
  } finally {
    oldRead.resolve();
  }
});

const expiredOpeningSession = () => Response.json({
  error: { code: 'PERSON_SESSION_REQUIRED', message: 'The browser session ended.' },
}, { status: 401 });

for (const route of ['/api/bootstrap', '/api/view']) {
  test(`1752 a session refusal from ${route} fences the source before the build or sibling read settles`, { timeout: 5000 }, async t => {
    const build = held(), sibling = held(), reached = held();
    const bootstrap = ordinaryOpeningBootstrap, target = { kind: 'topic', id: 't-' + 'e'.repeat(32) };
    const requests = [];
    t.mock.method(globalThis, 'fetch', async path => {
      requests.push(path);
      if (path === route) {
        reached.resolve();
        return expiredOpeningSession();
      }
      await sibling.promise;
      return expiredOpeningSession();
    });
    const f = fixture({ served: () => build.promise });
    Object.assign(f.shell.handles, { api: new Api('fixture-session'), bootstrap });
    let fences = 0;
    f.shell.page.sessionRefused = () => { fences++; };
    try {
      assert.equal(await f.shell.open(target, 'Session ended'), true);
      await reached.promise;
      await new Promise(setImmediate);
      assert.deepEqual(requests, ['/api/bootstrap', '/api/view']);
      assert.equal(fences, 1);
      assert.equal(f.shell.route().id, 't1');
      assert.deepEqual(f.win.history.entries, []);
      sibling.resolve();
      await new Promise(setImmediate);
      assert.equal(fences, 1);
    } finally {
      build.resolve(bootstrap.build);
      sibling.resolve();
    }
  });
}

test('1752 a destination refusal cannot hide a changed bootstrap identity', { timeout: 5000 }, async t => {
  const bootstrapAnswer = held(), refused = held();
  const bootstrap = ordinaryOpeningBootstrap, target = { kind: 'topic', id: 't-' + 'e'.repeat(32) };
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === '/api/bootstrap') {
      await bootstrapAnswer.promise;
      return Response.json({ ...bootstrap, actor: 'another-reader' });
    }
    refused.resolve();
    return Response.json({ error: { code: 'FORBIDDEN', message: 'The destination is unavailable.' } }, { status: 403 });
  });
  const f = fixture({ served: async () => bootstrap.build });
  Object.assign(f.shell.handles, { api: new Api('fixture-session'), bootstrap });
  let fences = 0;
  f.shell.page.sessionRefused = () => { fences++; };
  try {
    assert.equal(await f.shell.open(target, 'Refused destination'), true);
    await refused.promise;
    await new Promise(setImmediate);
    bootstrapAnswer.resolve();
    await new Promise(setImmediate);
    assert.equal(fences, 1);
    assert.deepEqual(f.win.history.entries, []);
    assert.ok(!f.events.some(([event]) => event === 'refused'));
  } finally {
    bootstrapAnswer.resolve();
  }
});

test('1752 an ordinary switch retries its opening after reconnecting on the same build', { timeout: 5000 }, async t => {
  const recovering = held(), settled = held();
  const bootstrap = ordinaryOpeningBootstrap, target = { kind: 'topic', id: 't-' + 'd'.repeat(32) };
  let recovered = false, builds = 0;
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/bootstrap') return Response.json(bootstrap);
    const { name, args } = JSON.parse(options.body);
    assert.equal(name, 'topic_opening');
    assert.equal(args.topic_id, target.id);
    reads.push(recovered);
    return recovered
      ? Response.json({ instance_id: bootstrap.instance_id, error: { code: 'UNKNOWN_VIEW' } })
      : Response.json({ error: { code: 'REQUEST_UNCONFIRMED' } }, { status: 503 });
  });
  const f = fixture({ served: async () => {
    if (++builds === 1) return undefined;
    await recovering.promise;
    recovered = true;
    return bootstrap.build;
  } });
  f.doc.body.dataset.ready = 'yes';
  Object.assign(f.shell.handles, { api: new Api('fixture-session'), bootstrap });
  f.shell.page.refused = why => settled.resolve(why.message);
  f.shell.follow({ ready: handles => { if (handles.route.id === target.id) settled.resolve(null); } });
  try {
    assert.equal(await f.shell.open(target, 'After recovery'), true);
    await turn();
    assert.deepEqual(reads, [false]);
    assert.equal(f.doc.getElementById('main'), f.main);
    assert.equal(f.doc.body.dataset.ready, 'yes');
    recovering.resolve();
    assert.equal(await settled.promise, null, "the current destination opens after reconnecting");
    assert.deepEqual(reads, [false, true]);
    assert.deepEqual(f.win.history.entries, [routeHref(target)]);
  } finally {
    recovering.resolve();
  }
});

test('689 a newer authored press starts opening before the source refreshes queued by the first', { timeout: 5000 }, async t => {
  const build = held(), first = held(), second = held();
  const calls = [], notices = [];
  const refreshes = ['outcome_light', 'workspace_members', 'pipeline'];
  const oldTopic = 't-' + 'a'.repeat(32), newTopic = 't-' + 'b'.repeat(32);
  const token = 'fixture-session', bootstrap = {
    build: 'A', instance_id: 'instance', actor: 'reader',
    authority: { authority_id: 'authority', authority_epoch: 'epoch' },
    transport: { read_admission: {
      version: 1, header: 'X-AIM-Read-Class',
      foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
      background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 },
    } },
  };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/bootstrap') return Response.json(bootstrap);
    const { name, args } = JSON.parse(options.body);
    assert.equal(name, 'topic_opening');
    const older = args.topic_id === oldTopic;
    assert.equal(args.topic_id, older ? oldTopic : newTopic);
    calls.push(older ? 'old opening' : 'new opening');
    (older ? first : second).resolve();
    await build.promise;
    return Response.json({ instance_id: bootstrap.instance_id, error: { code: 'FORBIDDEN' } });
  });
  const source = new Api(token, async (_path, options) => {
    const { name } = JSON.parse(options.body);
    calls.push(name);
    return Response.json(name);
  });
  const f = fixture({ served: () => build.promise });
  f.doc.body.dataset.ready = 'yes';
  Object.assign(f.shell.handles, { api: source, bootstrap });

  const go = id => {
    const route = { kind: 'topic', id };
    const note = {
      holdSourceReads: () => {
        const hold = source.holdOpeningReads();
        return { release: () => hold.finish(true), cancel: () => hold.finish(false) };
      },
      confirm: async (confirmOpening, current) => {
        try {
          return await resolveTopicLink(route, { instanceId: bootstrap.instance_id,
            current, confirm: true, confirmOpening, read: () => assert.fail('The prepared opening owns the read') });
        } catch (error) {
          notices.push(error.code);
          return null;
        }
      },
    };
    assert.equal(f.shell.go(route, () => true, 'A linked topic', 0, note), true);
  };
  let reads = [];
  try {
    go(oldTopic);
    await first.promise;
    reads = refreshes.map(name => source.view(name, { workspace_id: 'workspace' }));
    go(newTopic);
    await second.promise;
    assert.deepEqual(calls, ['old opening', 'new opening']);
    build.resolve('A');
    assert.deepEqual(await Promise.all(reads), refreshes);
    assert.deepEqual(calls, ['old opening', 'new opening', ...refreshes]);
    assert.deepEqual(notices, ['LINK_DESTINATION_UNAVAILABLE']);
    assert.equal(f.shell.route().id, 't1');
    assert.equal(f.doc.body.dataset.ready, 'yes');
  } finally {
    build.resolve('A');
    await Promise.allSettled(reads);
    await turn();
  }
});

test('449 a definitive opening refusal restores the source while the build is unavailable', async t => {
  for (const { label, code, supersede, firstBuildPending } of [
    { label: 'forbidden', code: 'FORBIDDEN' },
    { label: 'missing', code: 'NOT_FOUND' },
    { label: 'first build response pending', code: 'FORBIDDEN', firstBuildPending: true },
    { label: 'the latest click', code: 'FORBIDDEN', supersede: true },
  ]) {
    await t.test(label, async t => {
      const opening = held(), replaced = held(), retry = held(), retrying = held();
      const buildStarted = held(), buildAnswer = held();
      const calls = [], notices = [], reads = [];
      const token = 'session', bootstrap = {
        build: 'A', instance_id: 'instance', actor: 'reader',
        authority: { authority_id: 'authority', authority_epoch: 'epoch' },
        transport: { read_admission: {
          version: 1, header: 'X-AIM-Read-Class',
          foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
          background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 },
        } },
      };
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === '/api/build') {
          calls.push('build');
          buildStarted.resolve();
          if (firstBuildPending) await buildAnswer.promise;
          return new Response(null, { status: 503 });
        }
        if (url === '/api/bootstrap') return Response.json(bootstrap);
        const { name, args } = JSON.parse(options.body);
        calls.push(name);
        assert.equal(name, 'topic_opening');
        await (supersede && args.topic_id.endsWith('a') ? replaced : opening).promise;
        return Response.json({ instance_id: bootstrap.instance_id, error: { code } });
      });

      const f = fixture({ served: () => servedBuild() });
      f.doc.body.dataset.ready = 'yes';
      Object.assign(f.shell.handles, { api: { token }, bootstrap });
      f.shell.pause = () => { retrying.resolve(); return retry.promise; };
      const target = digit => ({ kind: 'topic', id: 't-' + digit.repeat(32) });
      const noteFor = route => ({
        holdSourceReads: () => {
          reads.push('hold');
          return { release: () => reads.push('release'), cancel: () => reads.push('cancel') };
        },
        confirm: async (confirmOpening, current) => {
          try {
            return await resolveTopicLink(route, {
              instanceId: bootstrap.instance_id, current, confirm: true, confirmOpening,
              read: async name => { calls.push(name); throw Error('Unexpected access read'); },
            });
          } catch (error) {
            notices.push(error.code);
            return null;
          }
        },
      });
      const first = target('a'), second = target('b');
      assert.equal(f.shell.go(first, () => true, 'First destination', 0, noteFor(first)), true);
      try {
        await (firstBuildPending ? buildStarted : retrying).promise;
        if (supersede) assert.equal(f.shell.go(second, () => true, 'Second destination', 0, noteFor(second)), true);
        opening.resolve();
        await new Promise(setImmediate);
        assert.deepEqual(notices, ['LINK_DESTINATION_UNAVAILABLE']);
        assert.equal(f.doc.body.dataset.ready, 'yes');
        assert.equal(f.shell.moving, false);
        assert.equal(f.shell.route().id, 't1');
        assert.deepEqual(f.win.history.entries, []);
        assert.deepEqual(reads, supersede ? ['hold', 'release', 'hold', 'release'] : ['hold', 'release']);
        buildAnswer.resolve();
        retry.resolve();
        replaced.resolve();
        await new Promise(setImmediate);
        assert.deepEqual(notices, ['LINK_DESTINATION_UNAVAILABLE']);
        assert.deepEqual([...calls].sort(), supersede
          ? ['build', 'build', 'topic_opening', 'topic_opening'] : ['build', 'topic_opening']);
      } finally {
        f.shell.pausePeopleMoves();
        buildAnswer.resolve();
        opening.resolve();
        replaced.resolve();
        retry.resolve();
        await turn();
      }
    });
  }
});

test('1859 plain, star and message switches pause old rail reads until the source stays or retires', async () => {
  const id = 't-' + 'b'.repeat(32), message = 'm-' + 'e'.repeat(32);
  for (const address of [{}, { message, land: 'dossier' }, { message }]) {
    for (const stay of [false, true]) {
      const build = held(), f = fixture({ served: () => build.promise });
      const calls = [];
      f.shell.handles.holdSourceReads = () => {
        calls.push('hold');
        return { release: () => calls.push('release'), cancel: () => calls.push('cancel') };
      };
      f.shell.go({ kind: 'topic', id, ...address }, () => true);
      try {
        await turn();
        assert.deepEqual(calls, ['hold']);
        f.hold(stay);
      } finally { build.resolve('A'); }
      await turn();
      assert.deepEqual(calls, ['hold', stay ? 'release' : 'cancel']);
    }
  }
});
