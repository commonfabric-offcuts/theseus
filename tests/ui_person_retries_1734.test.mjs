import test from 'node:test';
import assert from 'node:assert/strict';
import { PersonPage, PersonReads, PeopleRail } from '../web/person-pages.mjs';
import { ReleaseToasts } from '../web/release-toasts.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const busy = (code = 'SERVER_BUSY') => Object.assign(Error('private failure'), { details:{ error:{ code } } });
const pageFor = part => part === 'person_shared'
  ? { person_id:'maya', topics:[], outcomes:[], wikis:[], dossiers:[], totals:{} }
  : { person_id:'maya', part, items:[], total:0, next_cursor:null };
function setup(t, tab = 'activity') {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const doc = miniDocument(), calls = [], warnings = new Map();
  doc.body = doc.byId('body');
  doc.getElementById = doc.byId;
  const read = (name, args, options) => new Promise((resolve, reject) => {
    const part = args.part ?? name;
    calls.push({ part, args, options, reject, resolve, ok: () => resolve(pageFor(part)) });
  });
  const label = () => Object.assign(doc.createElement('button'), {lastChild:doc.createElement('span')});
  const page = Object.assign(Object.create(PersonPage.prototype), {
    id:'maya', viewer:'reader', person:{id:'maya',name:'Maya Chen'}, name:'Maya', tab, doc,
    reads:new PersonReads('maya', read), read, current:() => true, attempts:new Map(),
    panel:doc.byId('panel'), waitingPanel:doc.byId('waiting'), tells:doc.byId('tells'),
    notice:doc.byId('notice'), tabs:doc.byId('tabs'), wait:label(), phoneWait:label(),
    chip:label(), badge:doc.byId('badge'), bar:{ after:el => doc.body.append(el) },
    connection:{
      readWarning:ReleaseToasts.prototype.readWarning,
      transport:(key, text, retry, kind) => warnings.set(key, { text, retry, kind }),
      warning:(key, text) => { assert.equal(text, null); warnings.delete(key); },
    },
  });
  const advance = async ms => { t.mock.timers.tick(ms); await tick(); };
  async function exhaust(part) {
    const load = page.load(part);
    calls.at(-1).reject(busy());
    await load;
    for (const delay of [400,1200,3000]) {
      const n = calls.length;
      await advance(delay - 1);
      assert.equal(calls.length, n);
      await advance(1);
      assert.equal(calls.length, n + 1);
      assert.equal(calls.at(-1).part, part);
      calls.at(-1).reject(busy('DATABASE_BUSY'));
      await tick();
    }
  }
  return { page, calls, warnings, advance, exhaust };
}

for (const [part, tab, host] of [
  ['tells','messages','tells'], ['person_shared','shared','panel'], ['activity','activity','panel'],
  ['waiting_on_me','waiting','waitingPanel'], ['waiting_on_them','waiting','waitingPanel'],
]) {
  test('1734 ' + part + ' keeps the first refusal quiet and recovers on its own', async t => {
    const { page, calls, advance, warnings } = setup(t, tab);
    const first = page.load(part);
    calls[0].reject(busy());
    await first;
    assert.equal(calls[0].options.retryBusy, false);
    assert.equal(page.notice.text, '');
    assert.equal(page[host].querySelector('.person-retry'), null);
    assert.equal(warnings.get(page).kind, 'refresh');
    assert.equal(warnings.get(page).text, 'Couldn’t refresh this person’s page.');
    await advance(400);
    calls[1].ok();
    await tick();
    assert.ok(page.reads.pages.has(part));
    assert.equal(warnings.size, 0);
    await advance(30000);
    assert.equal(calls.length, 2);
  });
  test('1734 ' + part + ' offers Retry only after bounded backoff and only without confirmed content', async t => {
    const { page, calls, warnings, advance, exhaust } = setup(t, tab);
    await exhaust(part);
    await advance(60000);
    assert.equal(calls.length, 4);
    const retry = page[host].querySelector('.person-retry');
    assert.match(retry.text, /^Could not load .* · Retry$/);
    retry.querySelector('button').onclick();
    warnings.get(page).retry();
    assert.equal(calls.length, 5, 'panel and section do not duplicate the read');
    calls[4].ok();
    await tick();
    assert.equal(warnings.size, 0);
    assert.equal(page[host].querySelector('.person-retry'), null);
    const before = page.reads.pages.get(part);
    await exhaust(part);
    assert.equal(page[host].querySelector('.person-retry'), null);
    assert.equal(page.reads.pages.get(part), before);
    page.retryReads();
    calls.at(-1).ok();
    await tick();
    assert.equal(page.reads.pages.get(part), before, 'identical result retains the original rows');
    assert.equal(warnings.size, 0, 'unchanged confirmed read clears its warning');
  });
}

test('1734 two Waiting sections recover independently without erasing a command notice', async t => {
  const { page, calls, warnings, exhaust } = setup(t, 'waiting');
  page.say('Reminder sent.');
  await exhaust('waiting_on_me');
  await exhaust('waiting_on_them');
  assert.equal(page.waitingPanel.querySelectorAll('.person-retry').length, 2);
  const first = page.load('waiting_on_me');
  calls.at(-1).ok();
  await first;
  assert.equal(page.waitingPanel.querySelectorAll('.person-retry').length, 1);
  assert.match(page.waitingPanel.text, /Could not load waiting on them/);
  assert.equal(warnings.size, 1);
  const second = page.load('waiting_on_them');
  calls.at(-1).ok();
  await second;
  assert.equal(warnings.size, 0);
  assert.equal(page.notice.text, 'Reminder sent.');
});

test('1734 neither an old success nor an old denial can settle a newer failure', async t => {
  const { page, calls, warnings, advance } = setup(t);
  const first = page.load('activity'), second = page.load('activity'), latest = page.load('activity');
  calls[2].reject(busy());
  await latest;
  calls[0].ok();
  calls[1].reject(busy('FORBIDDEN'));
  await Promise.all([first, second]);
  assert.ok(page.person);
  assert.equal(page.reads.pages.size, 0);
  assert.equal(warnings.size, 1);
  const current = page.load('activity');
  await advance(30000);
  assert.equal(calls.length, 4, 'a timer cannot supersede a newer request');
  calls[3].ok();
  await current;
  assert.equal(warnings.size, 0);
});

test('1734 tab changes cancel retry timers and fence a late response even after returning', async t => {
  const { page, calls, warnings, advance } = setup(t);
  const first = page.load('activity');
  calls[0].reject(busy());
  await first;
  page.show('messages');
  await advance(9000);
  assert.equal(calls.length, 1);
  assert.equal(warnings.size, 0);
  page.show('activity');
  page.show('messages');
  page.show('activity');
  calls[1].resolve({ ...pageFor('activity'), items:[{excerpt:'Old',audience:'reader'}] });
  await tick();
  assert.equal(page.reads.pages.size, 0);
  calls[2].ok();
  await tick();
  assert.doesNotMatch(page.panel.text, /Old/);
});

test('1734 retiring a person cancels timers, stale Retry closures and pending reads', async t => {
  const { page, calls, warnings, advance } = setup(t);
  const first = page.load('activity'), other = page.load('person_shared');
  calls[0].reject(busy());
  await first;
  const retry = warnings.get(page).retry;
  page.dispose();
  retry();
  calls[1].ok();
  await other;
  await advance(30000);
  assert.equal(calls.length, 2);
  assert.equal(page.reads.pages.size, 0);
  assert.equal(warnings.size, 0);
});

for (const code of ['FORBIDDEN','AUTHORITY_CHANGED','SESSION_REQUIRED']) {
  test('1734 ' + code + ' drops confirmed data and cancels outstanding work', async t => {
    const { page, calls, advance, warnings } = setup(t);
    const earlier = page.load('tells');
    calls[0].reject(busy());
    await earlier;
    page.panel.append('Old content');
    const denied = page.load('activity');
    calls[1].reject(busy(code));
    await denied;
    assert.equal(page.person, null);
    assert.equal(page.panel.text, '');
    assert.match(page.notice.text, /Could not load this person/);
    await advance(5000);
    assert.equal(calls.length, 2);
    assert.equal(warnings.size, 0);
  });
}

function profileRail(page) {
  const handles = { bootstrap:{actor_kind:'human',instance_id:'i'}, personPage:page };
  const outline = { handles, paint() {} };
  const win = { requestAnimationFrame:fn => {win.paint=fn;}, setTimeout:fn => {win.after=fn;} };
  const rail = Object.assign(Object.create(PeopleRail.prototype), {outline, doc:{defaultView:win}, items:[page.person]});
  const flush = () => { win.paint(); win.after(); };
  return { rail, refresh:() => rail.refresh(handles), flush };
}

test('1734 a profile refusal keeps the directory and content until a confirmed refresh', async t => {
  const { page, calls, warnings, advance } = setup(t);
  const { rail, refresh, flush } = profileRail(page);
  page.panel.append('Confirmed activity');
  refresh();
  flush();
  calls[0].reject(busy());
  await tick();
  assert.equal(rail.items.length, 1);
  assert.equal(page.panel.text, 'Confirmed activity');
  assert.equal(warnings.size, 1);
  await advance(400);
  flush();
  calls[1].resolve({instance_id:'i',items:[page.person]});
  await tick();
  assert.equal(warnings.size, 0);
  assert.equal(page.panel.text, 'Confirmed activity');
  assert.deepEqual(calls.map(c => c.part), ['people','people','person_shared','tells','activity']);
});

test('1734 the empty profile retries quietly and ignores a superseded denial after recovery', async t => {
  const { page, calls, warnings, advance } = setup(t);
  const person = page.person;
  page.person = null;
  const { refresh, flush } = profileRail(page);
  refresh();
  for (const delay of [400,1200,3000]) {
    flush();
    calls.at(-1).reject(busy());
    await tick();
    assert.equal(page.doc.body.querySelector('.person-retry'), null);
    await advance(delay);
  }
  flush();
  calls[3].reject(busy());
  await tick();
  const line = page.doc.body.querySelector('.person-retry');
  assert.equal(line.text, 'Could not load this person · Retry');
  line.querySelector('button').onclick();
  flush();
  refresh();
  flush();
  calls[5].resolve({instance_id:'i',items:[person]});
  await tick();
  calls[4].reject(busy('FORBIDDEN'));
  await tick();
  assert.equal(page.person, person);
  assert.equal(page.doc.body.querySelector('.person-retry'), null);
  assert.equal(warnings.size, 0);
  assert.equal(page.notice.text, '');
});

test('1734 a queued Older sees the refreshed Tells row before it starts, even if Older fails', async t => {
  const { page, calls, warnings, advance } = setup(t, 'messages');
  const tells = text => ({
    ...pageFor('tells'), items:[{ excerpt:text, is_dm:true, sent_ms:1, read:true }],
    total:2, next_cursor:text + '-cursor',
  });
  const first = page.load('tells');
  calls[0].resolve(tells('Original'));
  await first;
  const visible = () => page.tells.querySelector('.person-tell').text;
  assert.match(visible(), /Original/);
  const read = page.reads.read;
  let shownAtDispatch;
  page.reads.read = (name, args, options) => {
    if (args.cursor) shownAtDispatch = visible();
    return read(name, args, options);
  };
  const refresh = page.load('tells');
  const older = page.tells.querySelector('.wh-more').onclick();
  assert.equal(calls.length, 2);
  calls[1].resolve(tells('Changed'));
  await refresh;
  await tick();
  assert.equal(calls[2].args.cursor, 'Changed-cursor');
  calls[2].reject(busy());
  await older;
  assert.equal(warnings.size, 1);
  const recover = page.load('tells');
  calls[3].resolve(tells('Changed'));
  await recover;
  await advance(30000);
  assert.equal(calls.length, 4);
  assert.equal(warnings.size, 0);
  assert.match(visible(), /Changed/, 'unchanged recovery must not leave the original row visible');
  assert.match(shownAtDispatch, /Changed/, 'the refresh paints before the new cursor is read');
});

test('1734 a failed render does not trigger a transport retry', async t => {
  const { page, calls, warnings, advance } = setup(t, 'messages');
  page.renderTells = () => { throw Error('render failed'); };
  const read = page.load('tells');
  calls[0].ok();
  await assert.rejects(read, /render failed/);
  await advance(30000);
  assert.equal(calls.length, 1);
  assert.equal(warnings.size, 0);
});
