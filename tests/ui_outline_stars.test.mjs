import test from 'node:test';
import assert from 'node:assert/strict';
import { dossierRows, dossierTitle, OutlineDossiers, OutlineStarPages } from '../web/outline-dossiers.mjs';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { SessionRenewal } from '../web/session-renewal.mjs';
import { Api } from '../web/api.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const star = (n, id, name='') => ({star:n,topic_id:'t',dossier:{id,name,body:'**First words**\nMore'}});
test('outline dossiers preserve star order and real identity, and use the feed title rule', () => {
  const stars=[star(8,'a','Same title'),star(7,'b','Same title'),star(6,'a','Same title')];
  assert.deepEqual(dossierRows(stars).map(s=>s.dossier.id),['a','b']);
  assert.deepEqual(dossierRows([]),[]);
  assert.equal(dossierTitle(stars[0].dossier),'Same title');
  assert.equal(dossierTitle(star(1,'z').dossier),'First words');
  assert.equal(dossierTitle({name:'',body:'',attachments:[]}),'Untitled dossier');
});
test('448 an outline star can reuse the drawn dossier only while its navigation stays current', () => {
  const doc = miniDocument(), box = doc.byId('dossiers'), opened = [];
  const outline = { doc, handles: {}, open: target => opened.push(target) };
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), { outline, epoch: 1 });
  const state = { id: 't', stars: [star(1, 'root')], box, links: new Map(), next: null };
  const click = () => state.links.get('root').onclick({ button: 0, preventDefault() {} });
  subject.paint(state);
  click();
  const first = opened[0].drawnStarredDossier;
  assert.equal(first(), true);
  assert.deepEqual(structuredClone(opened[0]), { kind: 'topic', id: 't', message: 'root', land: 'dossier' });
  state.stale = true;
  assert.equal(first(), false, 'known stale stars must use the anchored read');
  click();
  assert.equal(opened[1].drawnStarredDossier, undefined);
  state.stale = false;
  click();
  const deferred = opened[2].drawnStarredDossier;
  assert.equal(deferred(), true);
  subject.epoch++;
  assert.equal(deferred(), false, 'a queued navigation cannot reuse a different outline run');
});
test('869 Option-click opens the starred dossier window without following the rail link', () => {
  const doc = miniDocument(), box = doc.byId('dossiers'), windows = [], navigations = [], notices = [];
  const outline = { doc, handles: {
    floatStarredDossier: (target, opener) => { windows.push({ target, opener }); return true; }
  }, open: target => navigations.push(target), menus: { notice: words => notices.push(words) } };
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), { outline, epoch: 1 });
  const state = { id: 't', stars: [star(1, 'root')], box, links: new Map(), next: null };
  subject.paint(state);
  const link = state.links.get('root');
  const click = modifiers => {
    let prevented = false;
    link.onclick({ button: 0, ...modifiers, preventDefault() { prevented = true; } });
    return prevented;
  };

  assert.equal(click({ altKey: true }), true);
  assert.deepEqual(windows, [{ target: { kind: 'topic', id: 't', message: 'root', land: 'dossier' }, opener: link }]);
  assert.equal(click({ altKey: true, metaKey: true }), false);
  assert.equal(click({ altKey: true, defaultPrevented: true }), false);
  assert.equal(windows.length, 1);
  assert.deepEqual(navigations, []);
  assert.equal(click({}), true);
  assert.equal(navigations[0].message, 'root');
  assert.equal(windows.length, 1);
  outline.handles.floatStarredDossier = () => false;
  assert.equal(click({ altKey: true }), true, 'a refused window consumes the Option-click');
  assert.equal(navigations.length, 1);
  assert.deepEqual(notices, ['The dossier window could not be opened here.']);
});
test('1415 only an unmodified Option-click floats the starred note, including when opening is refused', () => {
  const doc = miniDocument(), windows = [], navigations = [], notices = [];
  const outline = { doc, handles: {
    floatStarredPage: (id, opener) => { windows.push({ id, opener }); return true; }
  }, open: target => navigations.push(target), menus: { notice: words => notices.push(words) } };
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), { outline, pageStars: true });
  const note = { item_id: 'note', title: 'Trail log', owner_scope: { kind: 'topic', id: 'elsewhere' } };
  const state = { id: 't', stars: [note], box: doc.byId('pages'), links: new Map(), next: null };
  subject.paint(state);
  const link = state.links.get('note');
  const click = modifiers => {
    let prevented = false;
    link.onclick({ button: 0, ...modifiers, preventDefault() { prevented = true; } });
    return prevented;
  };
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }, { defaultPrevented: true }]) {
    assert.equal(click({ altKey: true, ...extra }), false);
  }
  assert.equal(click({ metaKey: true }), false);
  assert.equal(click({ altKey: true }), true);
  assert.deepEqual(windows, [{ id: 'note', opener: link }]);
  assert.deepEqual(notices, []);
  outline.handles.floatStarredPage = () => false;
  assert.equal(click({ altKey: true }), true, 'a refused window must not follow the note link');
  assert.deepEqual(notices, ['The note window could not be opened here.']);
  assert.deepEqual(navigations, []);
  assert.equal(click({}), true);
  assert.deepEqual(navigations, [{ kind: 'topic', id: 'elsewhere', page: 'note' }]);
});
test('1415 repainting a starred note keeps its pressed title attached while updating its text', () => {
  const doc = miniDocument(), note = { item_id: 'log', title: 'Trail log' };
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), { outline: { doc }, pageStars: true });
  const state = { id: 't', stars: [note], box: doc.byId('pages'), links: new Map(), next: null };
  subject.paint(state);
  const link = state.links.get('log'), words = link.querySelector('.ol-dossier-words');
  link.replaceChildren = () => assert.fail('removed the pressed title from the link');
  subject.paint(state);
  note.title = 'Bridge log';
  subject.paint(state);
  assert.equal(words.text, note.title);
  assert.equal(link.getAttribute('aria-label'), 'Starred page: Bridge log');
});
test('1054 the composer backdrop cannot redirect an Option-click to a star moved under the pointer', () => {
  const rect = { left: 0, right: 120, top: 0, bottom: 44 };
  const pressed = { getBoundingClientRect: () => rect };
  const moved = {};
  const opened = [];
  let hit = moved;
  const outline = {
    host: { querySelectorAll: () => [pressed] },
    doc: {
      getElementById: () => pressed,
      elementFromPoint: () => ({ closest: () => hit }),
    },
  };
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), {
    outline, openWindow: link => opened.push(link),
  });
  const event = { button: 0, altKey: true, clientX: 10, clientY: 15 };
  assert.equal(subject.starBehindBackdrop(event), pressed);
  assert.equal(subject.openWindowFromBackdrop({ ...event, altKey: false }, pressed), false);
  assert.equal(subject.openWindowFromBackdrop(event, pressed), false);
  assert.deepEqual(opened, []);
  hit = pressed;
  assert.equal(subject.openWindowFromBackdrop(event, pressed), true, 'only a forwarded press changes focus return');
  assert.deepEqual(opened, [pressed]);
});
const fixture = () => {
  const queue=[], calls=[];
  const subject=Object.create(OutlineDossiers.prototype);
  const handles={bootstrap:{instance_id:'instance'}};
  subject.epoch=1; subject.outline={handles,read:async(name,args,lane)=>{calls.push({name,args,lane}); return await queue.shift()();}};
  subject.paint=()=>{};
  const attrs={};
  const state={id:'t',box:{setAttribute:(k,v)=>attrs[k]=v},stars:[],extent:null,next:null,busy:null,loaded:false};
  const page=(items,next_cursor=null)=>()=>({instance_id:'instance',items,next_cursor});
  return {subject,state,queue,calls,page,attrs};
};
test('scoped reads page only the loaded extent; More and live refresh deduplicate across boundaries',async()=>{
  const f=fixture();
  f.queue.push(f.page([star(10,'a'),star(9,'b')],9)); await f.subject.load(f.state);
  f.queue.push(f.page([star(8,'a'),star(7,'c')],7)); await f.subject.load(f.state,true);
  assert.deepEqual(dossierRows(f.state.stars).map(s=>s.dossier.id),['a','b','c']);
  f.queue.push(f.page([star(11,'d'),star(10,'a')],10),f.page([star(9,'b'),star(7,'c')],7));
  await f.subject.load(f.state);
  assert.deepEqual(dossierRows(f.state.stars).map(s=>s.dossier.id),['d','a','b','c']);
  assert.deepEqual(f.calls.map(c=>c.args.cursor??null),[null,9,null,10]);
  assert.ok(f.calls.every(c=>c.name==='stars'&&c.args.topic_id==='t'&&c.args.limit===50&&c.lane==='foreground'));
  assert.equal(f.attrs['aria-busy'],'false');
});
test('a late answer after a page or actor change draws nothing and starts no queued read',async()=>{
  const f=fixture(); let release;
  f.queue.push(()=>new Promise(resolve=>release=resolve));
  const running=f.subject.load(f.state); await Promise.resolve();
  f.subject.load(f.state); // a commit noticed while the first read waits
  f.subject.epoch++;
  release(f.page([star(2,'private-old-actor')])()); await running;
  assert.deepEqual(f.state.stars,[]); assert.equal(f.calls.length,1);
});
test('a forbidden read clears titles, a transient error keeps them, and Retry recovers',async()=>{
  const f=fixture();f.state.stars=[star(1,'old')];
  f.queue.push(()=>{throw Object.assign(Error('busy'),{code:'DATABASE_BUSY'});});await f.subject.load(f.state);
  assert.equal(f.state.stars[0].dossier.id,'old');
  f.queue.push(()=>({instance_id:'instance',error:{code:'FORBIDDEN',message:'No permission'}}));await f.subject.load(f.state);
  assert.deepEqual(f.state.stars,[]);
  f.queue.push(f.page([star(2,'new')]));await f.subject.load(f.state);
  assert.equal(f.state.stars[0].dossier.id,'new');assert.equal(f.state.error,null);
});

for (const fails of [false, true]) test(`923 B2 refresh waits for a queued star read and returns its ${fails ? 'failure' : 'success'}`, async () => {
  const f = fixture(); let first, second, settled = false;
  f.subject.parents = () => [{ dataset: { topicId: 't' } }]; f.subject.sync = () => f.subject.parents();
  f.subject.states = new Map([['t', f.state]]);
  f.queue.push(() => new Promise(resolve => { first = resolve; }), () => new Promise((resolve, reject) => { second = fails ? reject : resolve; }));
  const busy = f.subject.load(f.state); await Promise.resolve();
  const refreshed = f.subject.refresh().then(value => { settled = true; return value; });
  first(f.page([star(1, 'old')])());
  await new Promise(setImmediate);
  assert.equal(f.calls.length, 2, 'a star change queues a newer read');
  assert.equal(settled, false, 'the dirty window cannot accept the stale read while the newer read is held');
  second(fails ? Error('Star read interrupted') : f.page([star(2, 'new')])());
  assert.deepEqual(await refreshed, [!fails]); await busy;
  assert.equal(f.state.stars[0].dossier.id, fails ? 'old' : 'new');
});

test('1005 navigation retains starred nodes and fences a late read before a fresh publication',async()=>{
  const f=fixture();f.subject.states=new Map([['t',f.state]]);f.state.stars=[star(1,'kept')];f.state.loaded=true;
  const box=f.state.box;let release;f.queue.push(()=>new Promise(done=>release=done));
  const old=f.subject.load(f.state);await Promise.resolve();f.subject.begin();
  assert.equal(f.state.box,box);assert.equal(f.state.stars[0].dossier.id,'kept');assert.equal(f.state.busy,null);
  release(f.page([star(2,'old-run')])());await old;assert.equal(f.state.stars[0].dossier.id,'kept');
  f.queue.push(f.page([star(3,'fresh')]));await f.subject.load(f.state);assert.equal(f.state.stars[0].dossier.id,'fresh');
});

test('the two visible star projections share one read and follow a byte-limited prefix', async () => {
  const handles = { bootstrap: { instance_id: 'instance' } }, calls = [];
  const outline = { handles, async read(name, { topic_ids }) {
    calls.push({ name, topic_ids });
    const topic_id = topic_ids[0];
    return { instance_id: 'instance', items: [{ topic_id, stars: topic_id + '-dossiers', memory_stars: topic_id + '-pages', image_stars: topic_id + '-pictures' }],
      next_cursor: topic_ids.length > 1 ? topic_id : null };
  } };
  const pages = new OutlineStarPages(outline);
  const answers = await Promise.all([
    pages.first(handles, 'stars', 't', () => true),
    pages.first(handles, 'memory_stars', 't', () => true),
    pages.first(handles, 'memory_stars', 'u', () => true),
    pages.first(handles, 'image_stars', 't', () => true),
    pages.first(handles, 'image_stars', 'u', () => true),
  ]);
  assert.deepEqual(answers, ['t-dossiers', 't-pages', 'u-pages', 't-pictures', 'u-pictures']);
  assert.deepEqual(calls, [
    { name: 'outline_star_pages', topic_ids: ['t', 'u'] },
    { name: 'outline_star_pages', topic_ids: ['u'] },
  ]);
});

test('2127 a late projection joins only a current batch and keeps its own row refusal', async () => {
  const handles = { bootstrap: { instance_id: 'instance' }, api: new Api('session') };
  const pending = Promise.withResolvers(), sent = Promise.withResolvers(), calls = [];
  const pages = new OutlineStarPages({ handles, async read(_name, { topic_ids }) {
    calls.push(topic_ids);
    if (calls.length === 1) { sent.resolve(); await pending.promise; }
    return { instance_id: 'instance', next_cursor: null, items: topic_ids.map(topic_id =>
      topic_id === 'u' ? { topic_id, error: { code: 'FORBIDDEN' } } :
        { topic_id, stars: 'dossiers', memory_stars: 'notes', image_stars: 'pictures-' + calls.length }) };
  } });
  const read = (name, id = 't') => pages.first(handles, name, id, () => true);
  const first = read('stars'), revoked = read('stars', 'u');
  await sent.promise;
  const notes = read('memory_stars'), unavailable = read('image_stars', 'u');
  handles.api.invalidateViews(); // A write or live change after dispatch.
  const pictures = read('image_stars');
  pending.resolve();
  const refusal = { instance_id: 'instance', error: { code: 'FORBIDDEN' } };
  assert.deepEqual(await Promise.all([first, revoked, notes, unavailable, pictures]),
    ['dossiers', refusal, 'notes', refusal, 'pictures-2']);
  assert.deepEqual(calls, [['t', 'u'], ['t']]);
});

test('2127 joined jobs share a transport failure but a retry gets a new batch', async () => {
  const handles = { bootstrap: { instance_id: 'instance' } };
  const sent = Promise.withResolvers(), held = Promise.withResolvers();
  let calls = 0;
  const pages = new OutlineStarPages({ handles, async read() {
    if (++calls === 1) { sent.resolve(); return held.promise; }
    return { instance_id: 'instance', items: [{ topic_id: 't', stars: 'fresh' }], next_cursor: null };
  } });
  const read = () => pages.first(handles, 'stars', 't', () => true);
  const first = read();
  await sent.promise;
  const results = Promise.allSettled([first, read()]);
  held.reject(Error('Lost contact'));
  assert.deepEqual((await results).map(row => row.reason?.message), ['Lost contact', 'Lost contact']);
  assert.equal(await read(), 'fresh');
  assert.equal(calls, 2);
});

for (const timing of ['pending', 'settled']) test(`2127 the opening refresh shares a ${timing} viewport read only until a change`, async () => {
  const { subject, state, calls, queue, page } = fixture();
  const { outline } = subject;
  outline.handles.bootstrap.read_formats = { outline_star_pages: ['outline-star-pages-v1'] };
  outline.handles.api = new Api('session');
  outline.starPages = new OutlineStarPages(outline);
  outline.openingStarReads = new WeakMap();
  subject.states = new Map([['t', state]]);
  subject.sync = () => [{ dataset: { topicId: 't' } }];
  state.visible = state.inViewport = true;
  const sent = Promise.withResolvers(), held = Promise.withResolvers();
  queue.push(() => { sent.resolve(); return held.promise; },
    page([{ topic_id: 't', stars: page([star(2, 'new')])() }]));
  const initial = subject.load(state);
  await sent.promise;
  const finish = () => held.resolve(page([{ topic_id: 't', stars: page([star(1, 'old')])() }])());
  if (timing === 'settled') { finish(); await initial; }
  const refresh = () => subject.refresh(new Set([state.busy]));
  const opening = refresh();
  if (timing === 'settled') {
    assert.deepEqual(await opening, [true]);
    assert.equal(calls.length, 1);
  } else assert.ok(!state.again, 'a pending viewport read covers this first pass');
  outline.handles.api.invalidateViews();
  const changed = refresh();
  if (timing === 'pending') finish();
  assert.deepEqual(await changed, [true]);
  assert.deepEqual(await opening, [true]);
  assert.equal(calls.length, 2);
  assert.equal(state.stars[0].dossier.id, 'new');
});

async function heldStarRead({ scoped = false, more = false } = {}) {
  const f = fixture(), { subject, state, queue, page } = f;
  const { outline } = subject, { bootstrap } = outline.handles;
  bootstrap.actor = 'reader';
  bootstrap.read_formats = { outline_star_pages: ['outline-star-pages-v1'] };
  const api = outline.handles.api = new Api('prior');
  const renewal = new SessionRenewal({ api, bootstrap });
  outline.starPages = new OutlineStarPages(outline);
  outline.openingStarReads = new WeakMap();
  subject.states = new Map([['t', state]]);
  subject.place = () => {};
  subject.sync = () => [{ dataset: { topicId: 't' } }];
  Object.assign(state, { visible: true, inViewport: true, loaded: true, stars: [star(5, 'retained')], next: 5 });
  const sent = Promise.withResolvers(), held = Promise.withResolvers(), paints = [];
  subject.paint = () => paints.push(state.stars.map(s => s.dossier.id));
  const batch = id => page([{ topic_id: 't', stars: page([star(3, id)])() }])();
  queue.push(() => { sent.resolve(api.token); return held.promise; });
  const first = subject.load(state, more, null, { scoped });
  assert.equal(await sent.promise, 'prior');
  return { ...f, api, held, first, paints, batch,
    renew: () => assert.equal(renewal.confirm(bootstrap, 'current', 0), 'renewed'),
    refresh: scoped => subject.refresh(new Set([state.busy]), scoped ? new Set(['t']) : null) };
}

for (const outcome of ['answer', 'failure']) {
  test(`2186 a queued refresh waits for new stars after a retired batch ${outcome}`, async () => {
    const f = await heldStarRead();
    const sent = Promise.withResolvers(), fresh = Promise.withResolvers();
    f.queue.push(() => { sent.resolve(f.api.token); return fresh.promise; });
    f.renew();
    const queued = f.refresh();
    if (outcome === 'answer') f.held.resolve(f.batch('retired'));
    else f.held.reject(Error('Old session'));
    assert.equal(await Promise.race([queued, sent.promise]), 'current');
    assert.deepEqual(f.paints, []);
    assert.equal(f.attrs['aria-busy'], 'true');
    fresh.resolve(f.batch('fresh'));
    assert.deepEqual(await Promise.all([f.first, queued]), [true, [true]]);
    assert.deepEqual(f.paints, [['fresh']]);
    assert.deepEqual(f.calls.map(call => call.name), ['outline_star_pages', 'outline_star_pages']);
    assert.equal(f.state.busy, null);
    assert.equal(f.state.again, false);
  });
}

test('2186 a scoped change queued before renewal keeps its checkpoint when the new read fails', async () => {
  const f = await heldStarRead({ scoped: true });
  f.queue.push(() => { throw Error('Not confirmed'); });
  const scoped = f.refresh(true);
  f.renew();
  const full = f.refresh();
  f.held.reject(Error('Old session'));
  assert.deepEqual(await Promise.all([scoped, full]), [[false], [false]]);
  assert.deepEqual(f.calls.map(call => call.name), ['stars', 'stars']);
  assert.deepEqual(f.paints, [['retained']]);
  assert.equal(f.state.again, false);
});

test('2186 a retired outline cannot use a queued refresh to read under another reader', async () => {
  const f = await heldStarRead();
  f.renew();
  const queued = f.refresh();
  f.subject.begin();
  f.subject.outline.handles.bootstrap.actor = 'another';
  f.held.resolve(f.batch('retired'));
  await queued;
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.paints, []);
  assert.equal(f.state.busy, null);
});

test('2186 a changed session cannot advance the opening checkpoint on a shared read', async () => {
  const f = await heldStarRead();
  const shared = f.refresh();
  assert.ok(!f.state.again);
  f.renew();
  f.held.resolve(f.batch('retired'));
  assert.deepEqual(await shared, [false]);
  assert.deepEqual(f.paints, []);
  f.queue.push(() => f.batch('fresh'));
  assert.deepEqual(await f.refresh(), [true]);
  assert.deepEqual(f.paints, [['fresh']]);
});

test('2186 renewal during More preserves a queued scoped change without appending old rows', async () => {
  const f = await heldStarRead({ more: true });
  f.queue.push(f.page([star(6, 'fresh')]));
  f.renew();
  const queued = f.refresh(true);
  f.held.resolve(f.page([star(4, 'retired')])());
  assert.deepEqual(await queued, [true]);
  assert.deepEqual(f.calls.map(call => [call.name, call.args.cursor]), [['stars', 5], ['stars', undefined]]);
  assert.deepEqual(f.paints, [['fresh']]);
});

for (const stop of ['offscreen', 'paused']) test(`2186 a renewed ${stop} row defers the queued refresh until reveal`, async () => {
  const f = await heldStarRead();
  f.renew();
  const queued = f.refresh();
  if (stop === 'paused') f.subject.outline.starsPaused = true;
  else f.state.inViewport = false;
  f.held.resolve(f.batch('retired'));
  assert.deepEqual(await queued, [false]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.again, false);
  assert.equal(f.state.stale, true);
  f.queue.push(() => f.batch('fresh'));
  f.subject.outline.starsPaused = false;
  f.state.inViewport = true;
  f.subject.reveal(f.state);
  await f.state.busy;
  assert.deepEqual(f.paints, [['fresh']]);
});

test('scrolling a star page away while it waits for transport quietly defers it', async () => {
  const handles = { bootstrap: { instance_id: 'instance' } };
  let visible = true;
  const pages = new OutlineStarPages({ handles, async read(_name, _args, _lane, current) {
    assert.equal(current(), true);
    visible = false;
    assert.equal(current(), false);
    throw Object.assign(Error('Retired read'), { code: 'READ_SUPERSEDED' });
  } });
  assert.equal(await pages.first(handles, 'stars', 't', () => visible), null);
});

for (const pendingAtDeadline of [null, 'queued', 'in flight']) {
  const result = pendingAtDeadline ? `is unavailable while the batch is ${pendingAtDeadline}` : 'counts the batch once after it settles';
  test(`456 opening star timing ${result} behind a held rail read`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let clock = 0;
    const advance = ms => { clock += ms; t.mock.timers.tick(ms); };
    const opening = new TopicOpeningTiming('switch', {
      clock: () => clock, perf: null, Observer: null, later: callback => callback(), paint: callback => callback(),
    });
    const railRead = Promise.withResolvers(), starRead = Promise.withResolvers();
    const batchQueued = Promise.withResolvers(), batchDispatched = Promise.withResolvers();
    const requests = [], reports = [];
    const api = new Api('fixture-token', async (_url, options) => {
      const { name } = JSON.parse(options.body);
      requests.push(name);
      if (name === 'workspace_topics') {
        await railRead.promise;
        return Response.json({ instance_id: 'instance', items: [] });
      }
      assert.equal(name, 'outline_star_pages');
      batchDispatched.resolve();
      await starRead.promise;
      return Response.json({ instance_id: 'instance', items: [{
        topic_id: 't', stars: { instance_id: 'instance', items: [], next_cursor: null },
      }], next_cursor: null });
    });
    api.openingTiming = opening;
    const shell = new Shell({ doc: null, win: null });
    shell.page = {};
    shell.ready({
      api, initialRoute: { kind: 'topic', id: 't' },
      bootstrap: {
        instance_id: 'instance', read_formats: { outline_star_pages: ['outline-star-pages-v1'] },
        transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
          foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
          background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 },
        } },
      },
      view: (name, args, readClass) => api.view(name, args, { readClass }),
    }, { deferNavigation: true });
    const { subject, state } = fixture();
    Object.assign(subject.outline, { handles: shell.handles, read(name, args, lane, current) {
      assert.equal(lane, 'background');
      const queued = shell.view(name, args, lane, current);
      batchQueued.resolve();
      return queued;
    } });
    subject.outline.starPages = new OutlineStarPages(subject.outline);
    Object.assign(state, { visible: true, inViewport: true });

    const ordinary = shell.view('workspace_topics', { workspace_id: 'w' }, 'background');
    advance(50);
    opening.burstAnswered();
    advance(10);
    opening.cardsShown();
    advance(40);
    opening.finish({ topicId: 't', messageCount: 1, build: 'fixture', current: () => true,
      starsStarted: Promise.resolve(true), send: report => reports.push(report) });
    const stars = subject.load(state);
    await Promise.resolve(); // OutlineDossiers gives its batch to OutlineStarPages.
    advance(1);
    await batchQueued.promise;
    advance(399);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(requests, ['workspace_topics'], 'the batch is waiting behind the ordinary rail request');
    assert.equal(reports.length, 0, 'the quiet window cannot close while the deferred batch is queued');

    if (pendingAtDeadline !== 'queued') {
      railRead.resolve();
      await ordinary;
      await batchDispatched.promise;
    }
    if (!pendingAtDeadline) {
      starRead.resolve();
      await stars;
      advance(350);
    } else {
      advance(1100); // The 1,500 ms deadline is measured from writing ready.
    }
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(reports.length, 1);
    assert.equal(reports[0].star_reads, pendingAtDeadline ? null : 1);
    assert.equal(reports[0].ready_ms, 100, 'reporting later keeps the original ready endpoint');
    assert.equal(reports[0].first_card_ms, 60);
    railRead.resolve();
    starRead.resolve();
    await stars;
    assert.deepEqual(requests, ['workspace_topics', 'outline_star_pages']);
    assert.equal(reports.length, 1, 'a late batch does not send a second report');
  });
}

for (const pages of [false, true]) {
  const view = pages ? 'memory_stars' : 'stars';
  const retained = () => {
    const f = fixture();
    f.subject.pageStars = pages;
    f.subject.outline.starsPaused = true;
    f.subject.outline.starMove = 0;
    const parent = { dataset: { topicId: 't' }, getClientRects: () => [{}] };
    Object.assign(f.state, { parent, loaded: true, visible: true, inViewport: true, next: 9, extent: 9 });
    f.subject.states = new Map([['t', f.state]]);
    f.subject.place = () => {};
    return f;
  };
  test(`${view} carries a More press through recovery and uses the exact retained cursor once`, async () => {
    const f = retained();
    const item = pages ? { star: 8, topic_id: 't', item_id: 'next-page' } : star(8, 'next-dossier');
    f.queue.push(f.page([item]));
    await f.subject.load(f.state, true);
    await f.subject.load(f.state, true);
    assert.deepEqual(f.calls, []);
    f.subject.outline.starsPaused = false;
    f.subject.reveal(f.state);
    await f.state.busy;
    assert.deepEqual(f.calls, [{ name: view, args: { topic_id: 't', limit: 50, cursor: 9 }, lane: 'foreground' }]);
    assert.deepEqual(f.state.stars, [item]);
  });
  test(`${view} retains More while the new run installs its readers`, async () => {
    const f = retained(), { handles } = f.subject.outline;
    f.subject.outline.sender = { bootstrap: handles.bootstrap };
    f.subject.outline.handles = null;
    await f.subject.load(f.state, true);
    assert.deepEqual(f.calls, []);
    f.subject.outline.handles = { ...handles };
    f.subject.outline.starsPaused = false;
    f.queue.push(f.page([]));
    f.subject.reveal(f.state);
    await f.state.busy;
    assert.deepEqual(f.calls, [{ name: view, args: { topic_id: 't', limit: 50, cursor: 9 }, lane: 'foreground' }]);
  });
  test(`${view} keeps a waiting press when the current run lands on its own card`, async () => {
    const f = retained();
    let landing = true;
    f.subject.outline.handles.navigationCurrent = () => () => landing;
    await f.subject.load(f.state, true);
    f.subject.outline.starsPaused = false;
    f.queue.push(f.page([]));
    f.subject.reveal(f.state);
    landing = false;
    await f.state.busy;
    assert.equal(f.calls[0].args.cursor, 9);
  });
  test(`${view} drops a press from before the handles if a new move wins before dispatch`, async () => {
    const f = retained(), { handles } = f.subject.outline;
    f.subject.outline.sender = { bootstrap: handles.bootstrap };
    f.subject.outline.handles = null;
    await f.subject.load(f.state, true);
    f.subject.outline.handles = handles;
    f.subject.outline.starsPaused = false;
    f.subject.reveal(f.state);
    f.subject.outline.starMove++;
    await f.state.busy;
    assert.deepEqual(f.calls, []);
  });
  for (const changed of ['another run', 'queued switch', 'authority', 'access', 'cursor', 'parent']) {
    test(`${view} retires a waiting More press on ${changed}`, async () => {
      const f = retained(), { handles } = f.subject.outline;
      await f.subject.load(f.state, true);
      if (changed === 'another run') {
        f.subject.begin();
        f.state.stale = false;
      }
      if (changed === 'queued switch') handles.starContinuationCurrent = () => false;
      if (changed === 'authority') handles.bootstrap.authority = { authority_id: 'new', authority_epoch: '2' };
      if (changed === 'access') handles.topicReadAllowed = () => false;
      if (changed === 'cursor') f.state.next = 7;
      if (changed === 'parent') f.state.parent.dataset.topicId = 'somewhere-else';
      f.subject.outline.starsPaused = false;
      f.subject.reveal(f.state);
      assert.deepEqual(f.calls, []);
      assert.equal(f.state.pendingMore, null);
    });
  }
}

function changingStars() {
  const f = fixture(), doc = miniDocument();
  const { outline } = f.subject;
  Object.assign(outline, { doc, message: doc.byId('notice') });
  Object.assign(outline.handles, { topic: {id: 't'}, api: {token: 'actor'} });
  Object.assign(f.state, { box:doc.byId('box'), visible:true, parent:doc.byId('parent'), links:new Map() });
  f.subject.states = new Map([['t', f.state]]);
  delete f.subject.paint;
  f.subject.place = () => {};
  return f;
}

test('1824 two pending replies share a non-link, preserve older stars and say why a write failed', async () => {
  const {subject, state, queue, page} = changingStars();
  queue.push(page([star(2, 'old')]));
  await subject.load(state);
  const old = state.links.get('old');
  const a = subject.previewStar('t', 'r', 'Read this');
  const b = subject.previewStar('t', 'r', 'Read this');
  assert.equal(state.box.children.length, 2);
  assert.equal(state.box.children[0].tagName, 'SPAN');
  assert.equal(state.links.get('old'), old);
  assert.equal(state.stars.length, 1);
  a('Not saved');
  assert.equal(state.box.children.length, 2);
  b('Access changed');
  assert.equal(state.box.children.length, 1);
  assert.equal(subject.outline.message.textContent, 'Access changed');
  assert.equal(subject.outline.message.hidden, false);
});

for (const saved of [false, true]) {
  test(`1824 a ${saved ? 'confirmed' : 'refused'} star keeps keyboard focus on another dossier`, async () => {
    const {subject, state, queue, page} = changingStars();
    const old = star(1, 'a');
    queue.push(page([old]), page([star(2, 'b'), old]));
    await subject.load(state);
    const settle = subject.previewStar('t', 'b', 'New dossier');
    const link = state.links.get('a'), doc = subject.outline.doc;
    link.focus();
    // miniDocument does not blur a node on removal as the browser does.
    const remove = link.remove.bind(link);
    link.remove = () => {
      if (doc.activeElement === link) doc.activeElement = null;
      remove();
    };
    settle(saved ? undefined : 'Not saved');
    await state.busy;
    assert.ok(doc.activeElement === link, 'the existing link is still focused');
    assert.deepEqual(state.box.children.map(node => node.dataset.dossierId), saved ? ['b', 'a'] : ['a']);
    // When the focused star itself goes away, return to the topic.
    state.stars = state.stars.filter(item => item.dossier.id !== 'a');
    subject.paint(state);
    assert.equal(doc.activeElement, state.parent);
  });
}

test('1824 a confirmed star and then unstar outrun a held list and discard its stale answer', async () => {
  const {subject, state, calls, queue, page} = changingStars();
  let release;
  queue.push(() => new Promise(resolve => { release = resolve; }),
    page([star(5, 'r'), star(4, 'r')]), page([]));
  const held = subject.load(state);
  await Promise.resolve();
  const done = subject.previewStar('t', 'r', 'Read this');
  done();
  await state.busy;
  assert.equal(calls.length, 2);
  assert.equal(state.links.get('r').pageTarget.message, 'r');
  assert.equal(state.box.children.length, 1);
  subject.previewStar('t', 'r', null)();
  await state.busy;
  release(page([star(3, 'old')])());
  await held;
  assert.equal(state.box.children.length, 0);
  assert.deepEqual(state.stars, []);
});

test('1824 a changed reader discards provisional text and cannot issue a late refresh', () => {
  const {subject, state, calls} = changingStars();
  const done = subject.previewStar('t', 'r', 'Private');
  subject.begin();
  done();
  assert.equal(state.box.children.length, 0);
  assert.equal(calls.length, 0);
  subject.outline.handles.topicReadAllowed = () => false;
  assert.equal(subject.previewStar('t', 'r', 'Private'), undefined);
  assert.equal(state.box.children.length, 0);
});

test('1824 a foreground star can finish while the count turn is blocked', async () => {
  const shell = Object.create(Shell.prototype);
  const handles = {topic:{id:'t'}};
  const calls = [];
  Object.assign(shell, { handles, inTurn: () => { throw Error('counts held'); },
    read: async name => {calls.push(name); return 'ok';} });
  assert.equal(await shell.view('stars', {topic_id:'t'}, 'foreground'), 'ok');
  await assert.rejects(shell.view('stars', {topic_id:'t'}, 'foreground', () => false));
  assert.deepEqual(calls, ['stars']);
});

test('1824 a phone can star, then remove the last star before the drawer opens', async () => {
  const {subject, queue, page} = changingStars();
  subject.states.clear();
  const done = subject.previewStar('t', 'r', 'Held title');
  const state = subject.states.get('t');
  assert.equal(state.box.children[0].dataset.starPending, 'r');
  assert.equal(state.links.size, 0);
  queue.push(page([star(3, 'r')]), page([]));
  done();
  await state.busy;
  assert.equal(state.links.get('r').pageTarget.message, 'r');
  subject.previewStar('t', 'r', null)();
  await state.busy;
  assert.equal(state.links.size, 0);
  assert.equal(state.box.children.length, 0);
});

test('1824 losing access clears a pending title before its write settles', () => {
  const {subject, state, calls} = changingStars();
  const done = subject.previewStar('t', 'r', 'Only while readable');
  subject.outline.handles.readable = () => false;
  subject.clearPreviews();
  assert.equal(state.box.children.length, 0);
  done();
  assert.equal(calls.length, 0);
});

test('1824 the page reports a refusal if the drawer cannot show it', () => {
  const {subject, state} = changingStars();
  subject.outline.message.getClientRects = () => [];
  const done = subject.previewStar('t', 'r', 'Hidden drawer');
  assert.equal(Boolean(done('Changed on another tab')), false);
  assert.equal(subject.outline.message.hidden, true);
  assert.equal(state.box.children.length, 0);
});
