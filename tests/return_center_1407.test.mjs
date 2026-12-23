import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';
import { SingleDossierView } from '../web/single-dossier.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const placeSource = app.slice(app.indexOf('function dossierPlace('), app.indexOf('function listPage('));

function visits() {
  const places = new Map();
  const sessionStorage = {
    getItem: key => places.get(key) ?? null, setItem: (key, value) => places.set(key, value),
    removeItem: key => places.delete(key),
  };
  return ({ instance = 'home', actor = 'reader', topic = 'plans', navigation = 'navigate', enabled = true } = {}) => {
    const events = {};
    const singleDossier = { enabled, root: null };
    const scope = {
      window: { addEventListener: (name, callback) => { events[name] = callback; }, removeEventListener() {} },
      history: {}, sessionStorage, performance: { getEntriesByType: () => [{ type: navigation }] },
      bootstrap: { instance_id: instance, actor }, topic: { id: topic }, topicUnavailable: false, retired: false,
      singleDossier, singleDossierStarted: true, stackFeed: { singleDossierWorkflow: { view: singleDossier, defer: () => false } },
      singleDossierPlace: () => ({ offset: 40, id: 'card', cardTop: 80 }),
      atFeedStart: () => false, inView: () => true, $: () => ({ querySelectorAll: () => [{ dataset: { stack: 'feed', dossier: singleDossier.root },
        getBoundingClientRect: () => ({ top: 17 }) }] }),
    };
    const saved = runInNewContext(placeSource + '\ndossierPlace()', scope);
    return { saved, scope, view: singleDossier, scroll(root) {
      singleDossier.root = root;
      events.scroll();
    }, leave(root, inPlace = true) {
      singleDossier.root = root;
      // In-place navigation retires the old app before it dispatches pagehide.
      scope.retired = inPlace;
      events.pagehide();
    } };
  };
}

test('1407 unscrolled topic switches remember just this reader’s center and forget it on put-away', () => {
  const visit = visits();
  visit().leave('morning');
  visit({ topic: 'gear' }).leave('packing');
  assert.equal(visit({ actor: 'someone-else' }).saved, null);
  assert.equal(visit({ instance: 'elsewhere' }).saved, null);
  const back = visit();
  assert.equal(back.saved?.root, 'morning');
  assert.equal(back.saved.atTop, true, 'a root-only rail return starts at the natural top');
  back.leave('afternoon');
  assert.equal(visit().saved?.root, 'afternoon');
  visit().leave(null);
  assert.equal(visit().saved, null);
  assert.equal(visit({ topic: 'gear' }).saved?.root, 'packing');
});

test('1475 unloading keeps the last visible line only while the scroll position is unchanged', () => {
  const visit = visits();
  for (const delta of [0, 20]) {
    const here = visit();
    here.scope.window.scrollY = 210;
    here.scroll('read');
    here.scope.window.scrollY += delta;
    here.scope.singleDossierPlace = () => ({ offset: 30, id: 'card', cardTop: 70 - delta });
    here.leave('read', false);
    assert.equal(visit().saved.cardTop, delta ? 50 : 80);
  }
});

test('1407 a quick switch respects pending put-away and preserves a newer Dock choice', () => {
  const visit = visits();
  visit().leave('read');
  const back = visit();
  back.view.putAwayRoot = 'read';
  back.leave('read');
  assert.equal(visit().saved, null);
  const next = visit();
  next.view.putAwayRoot = 'older';
  next.leave('newer');
  const loading = visit();
  loading.view.returning = true;
  loading.leave(null);
  assert.equal(visit().saved?.root, 'newer');
  const kept = visit();
  kept.view.inspectingKept = true;
  kept.leave('archived');
  assert.equal(visit().saved, null);
});

test('1407 document visits retain the center and reload offsets, Feed still restores only on reload or history', () => {
  const visit = visits();
  const current = visit();
  current.scroll('scrolled');
  current.leave('scrolled');
  assert.equal(visit({ navigation: 'back_forward' }).saved?.cardTop, 80);
  assert.equal(visit().saved?.atTop, undefined);
  visit().leave('other');
  assert.equal(visit().saved?.cardTop, undefined);
  visit().leave('read', false);
  assert.equal(visit().saved?.root, 'read');
  assert.equal(visit({ navigation: 'reload' }).saved?.cardTop, 80);
  visit({ enabled: false }).leave(null, false);
  assert.equal(visit().saved, null);
  for (const navigation of ['reload', 'back_forward'])
    assert.equal(visit({ enabled: false, navigation }).saved?.root, 'feed');
});

test('1407 an explicit link wins, then a read center, then the existing question and unread order', async () => {
  const rows = [{ root_id: 'new', unread: 1 }, { root_id: 'question', wait_counts: { questions: 1 } },
    { root_id: 'read' }, { root_id: 'link' }];
  const opened = [];
  const view = new SingleDossierView({ dock: { fullRows: () => rows }, open: async root => { opened.push(root); return true; } });
  const queue = new OneDossierQueue();
  view.workflow = { next: candidates => queue.choose('plans', candidates).next?.root_id };
  for (const [explicit, root] of [['link', 'read'], [null, 'read'], [null, 'gone']])
    await view.restore(rows, { still: () => true, explicit, saved: { root } });
  queue.putAway('plans', 'question', 1);
  await view.restore(rows, { still: () => true });
  assert.deepEqual(opened, ['link', 'read', 'question', 'new']);
});

const start = app.slice(app.indexOf('async function startSingleDossier('), app.indexOf('async function refreshDossierViewPreference('));

test('1407 a fresh opening can restore an unscrolled center before the list, a stale one cannot', async () => {
  const landing = app.slice(app.indexOf('  const initialLanding ='), app.indexOf('  const firstReading ='));
  const place = { single: true, root: 'read' };
  const record = { id: 'read', author_kind: 'human', stack_position: { root_id: 'read' } };
  for (const commit of [5, 4]) {
    const calls = [];
    const dock = { openBeforeRail: open => open(),
      loadForCenter: async () => { calls.push('list'); return []; } };
    const view = new SingleDossierView({ dock, preference: { enabled: true, revision: 1 },
      dossierRecord: () => record, open(root, options) {
        assert.equal(options.savedPlace, place);
        assert.equal(view.returning.place, place);
        assert.ok(view.starting);
        calls.push(root);
        return true;
      } });
    view.workflow = { changed() {} };
    await runInNewContext(start + landing + '\ninitialLanding()', {
      singleDossier: view, openDossiers: dock, landingSerial: 1, listAccessEpoch: 1,
      canReadOpenDossiers: () => true, document: { visibilityState: 'visible' },
      route: {}, opening: { commit }, bootstrap: {}, latestContentCommit: () => 5,
      atUnread: false, atLatest: false, atWaiting: false, anchored: null, addressedDossier: false, topicAgents: null, topicKnowledgeHost: null,
      place, hasSavedPlace: false, messageAnswer: { dossiers: [record.stack_position], items: [record] },
    });
    assert.deepEqual(calls, commit === 5 ? ['read'] : ['list']);
    assert.equal(view.starting, null);
  }
});

test('1407 a failed or deferred read keeps the pending place until Feed can check it', async () => {
  const saved = { single: true, root: 'read' };
  let visible, restoring = 0, resumed;
  const paints = [];
  const singleDossier = { enabled: true, root: null, returning: { place: saved },
    restore: async (rows, options) => { assert.equal(options.saved, saved); restoring++; },
    openingRoot: SingleDossierView.prototype.openingRoot,
    notify() { paints.push([Boolean(this.starting), Boolean(this.returning)]); } };
  const scope = { singleDossier, landingSerial: 1, listAccessEpoch: 1, canReadOpenDossiers: () => true,
    topicAgents: null, topicKnowledgeHost: null, run: action => { resumed = action(); },
    document: { visibilityState: 'hidden', addEventListener: (_, action) => { visible = action; } },
    openDossiers: { loadForCenter: async () => { throw Error('offline'); } } };
  const resume = app.slice(app.indexOf('function resumeDossierReturn('), app.indexOf('function openFeedTab('));
  const retry = runInNewContext(start + resume + '\nresumeDossierReturn', scope);
  retry();
  await resumed;
  assert.equal(singleDossier.returning.place, saved);
  scope.document.visibilityState = 'visible';
  visible();
  await assert.rejects(resumed, /offline/);
  assert.equal(singleDossier.returning.place, saved);
  scope.openDossiers.loadForCenter = async () => [];
  const refill = singleDossier.returning.retry;
  assert.equal(typeof refill, 'function');
  for (const pane of ['topicAgents', 'topicKnowledgeHost']) {
    scope[pane] = {};
    if (pane === 'topicAgents') refill();
    else retry();
    await resumed;
    assert.equal(singleDossier.returning.place, saved);
    scope[pane] = null;
  }
  assert.equal(restoring, 0);
  assert.ok(paints.length > 0);
  assert.ok(paints.every(([, pending]) => pending));
  assert.equal(singleDossier.starting, null);
  retry();
  await resumed;
  assert.equal(restoring, 1);
  assert.deepEqual(paints.slice(-2), [[true, true], [false, false]]);
  assert.equal(singleDossier.returning, null);
});

test('1407 reopening the same root during Close keeps it across a topic switch', async () => {
  const visit = visits(), leaving = visit(), view = leaving.view;
  const saving = Promise.withResolvers(), section = {};
  Object.assign(view, { root: 'read', lastMessage: () => 'card', section: () => section, canCenter: () => true });
  const flow = new OneDossierWorkflow({ view, topic: 'plans', queue: new OneDossierQueue(),
    clearNew: () => saving.promise, undo: () => () => {}, failed: error => assert.fail(error),
    sameSelection: () => () => !reopened });
  let reopened = false;
  const done = flow.putAway({ advance: false });
  assert.equal(view.putAwayRoot, 'read');
  const select = app.slice(app.indexOf('function selectSingleDossier('), app.indexOf('function ensureSingleDossier('));
  reopened = true;
  runInNewContext(select + "\nselectSingleDossier('read')", { singleDossier: view, singleDossierPlace: () => ({}) });
  leaving.leave('read');
  assert.equal(visit().saved?.root, 'read');
  saving.resolve(3);
  assert.equal(await done, true);
});

test('1407 a confirmed Close still counts when navigation starts before its receipt', async () => {
  const visit = visits(), leaving = visit(), view = leaving.view;
  const saving = Promise.withResolvers();
  let switching = false;
  Object.assign(view, { root: 'read', lastMessage: () => 'card' });
  const flow = new OneDossierWorkflow({ view, topic: 'plans', queue: new OneDossierQueue(),
    clearNew: () => saving.promise, undo: () => () => {}, failed: error => assert.fail(error),
    sameSelection: () => () => !switching });
  const done = flow.putAway({ advance: false });
  switching = true;
  saving.resolve(3);
  assert.equal(await done, true);
  leaving.leave(view.root);
  assert.equal(visit().saved, null);
});

test('1407 a failed member read retries on refill only while it still owns the visit', async () => {
  for (const superseded of [false, true]) {
    const saved = { root: 'off-page', single: true };
    let restores = 0, resumed;
    const view = { enabled: true, returning: { place: saved }, notify() {}, openingRoot: () => null,
      async restore(rows, options) {
        assert.equal(options.saved, saved);
        assert.equal(rows[0].root_id, saved.root);
        if (++restores === 1) throw Error('member unavailable');
        view.root = saved.root;
        view.returning = null;
      } };
    const scope = { singleDossier: view, landingSerial: 7, listAccessEpoch: 1, canReadOpenDossiers: () => true,
      topicAgents: null, topicKnowledgeHost: null, run: action => { resumed = action(); },
      document: { visibilityState: 'visible' }, openDossiers: { loadForCenter: async () => [{ root_id: saved.root }] } };
    const open = runInNewContext(start + '\nstartSingleDossier', scope);
    await assert.rejects(open({ saved }), /member unavailable/);
    const retry = view.returning.retry;
    assert.equal(typeof retry, 'function');
    if (superseded) {
      scope.landingSerial++;
      view.root = 'newer';
      view.returning = null;
    }
    retry();
    await resumed;
    assert.equal(restores, superseded ? 1 : 2);
    assert.equal(view.root, superseded ? 'newer' : saved.root);
    assert.equal(view.returning, null);
  }
});

test('a saved first-page answer waits while a different topic pane owns the screen', async () => {
  for (const pane of ['topicAgents', 'topicKnowledgeHost']) {
    const saved = { root: 'late', single: true };
    const view = { enabled: true, returning: { place: saved }, notify() {}, openingRoot: () => null,
      firstPageRoot: () => saved.root,
      openRestored() { assert.fail('a covered saved dossier must wait for Feed'); },
      restore() { assert.fail('a full read must wait for Feed too'); } };
    const scope = { singleDossier: view, landingSerial: 1, listAccessEpoch: 1, canReadOpenDossiers: () => true,
      topicAgents: null, topicKnowledgeHost: null, document: { visibilityState: 'visible' },
      openDossiers: { async loadForCenter(choose) {
        scope[pane] = {};
        await choose({}, () => true);
        return [{ root_id: saved.root }];
      } } };
    const open = runInNewContext(start + '\nstartSingleDossier', scope);
    await open({ saved });
    assert.equal(view.returning.place, saved);
  }
});
