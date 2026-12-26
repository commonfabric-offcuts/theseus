import test from 'node:test';
import assert from 'node:assert/strict';
import { paintReplyTarget } from '../web/reply-target.mjs';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';
import { personTarget, personBadge, personInitials, privatePartner, PersonReads, personAudience, personDay, personNudge } from '../web/person-pages.mjs';

test('A person without a private topic has a read-only URL, distinct from People settings', () => {
  const person = { id: 'maya', name: 'Maya Chen' };
  const route = personTarget(person);
  assert.equal(routeHref(route), '?person=maya');
  assert.deepEqual(parseRoute(new URL('https://fixture.invalid/?person=maya')), route);
  assert.deepEqual(personTarget({ ...person, dm_topic_id: 't-dm' }), { kind: 'topic', id: 't-dm' });
  assert.equal(privatePartner({ workspace_id: 'w1' }, [{ actor_id: 'maya' }], 'viewer'), null);
  assert.equal(privatePartner({ workspace_id: 'w-people' }, [{ actor_id: 'maya' }, { actor_id: 'viewer' }], 'viewer'), 'maya');
});
test('Waiting and New are independent, and initials use the end names', () => {
  assert.deepEqual(personBadge({ new: 3, asks_waiting: 0 }), { pip: true, count: 0 });
  assert.deepEqual(personBadge({ new: 0, asks_waiting: 2 }), { pip: false, count: 2 });
  assert.equal(personInitials({name:'Maya Anne Chen'}), 'MC');
  assert.equal(personInitials({name:'Maya Chen',initials:'M'}), 'M');
});
test('Activity labels protect unnamed recipients and use calendar days', () => {
  assert.equal(personAudience({ audience: 'reader' }), 'to you');
  assert.equal(personAudience({ audience: 'everyone' }), 'everyone');
  assert.equal(personAudience({ audience: 'others', addressees:[{id:'opaque', name:'Jordan Ruiz'}] }), 'to Jordan');
  assert.equal(personAudience({ audience: 'others', addressees:[] }), 'to others');
  assert.equal(personDay(new Date(2026,11,21,23).getTime(), new Date(2026,11,22,1)), 'Yesterday');
});
test('The two waiting directions and activity page separately through empty bounded pages', async () => {
  const calls = [], reads = new PersonReads('maya', async (view, args) => {
    calls.push([view, args]);
    const items = args.cursor === 123 ? [{message_id:'m-a'}] : [];
    return { person_id: 'maya', part: args.part, items, next_cursor: items.length ? null : 123 };
  });
  await reads.load('activity');
  await reads.load('waiting_on_me');
  await reads.load('activity', true);
  assert.deepEqual(calls[2], ['person', { person_id: 'maya', part: 'activity', cursor: 123 }]);
  assert.equal(reads.pages.get('activity').items[0].message_id, 'm-a');
  assert.equal(reads.pages.get('waiting_on_me').next_cursor, 123);
  assert.equal(reads.pages.get('activity').next_cursor, null);
});
test('A late response cannot replace a refreshed page or another person', async () => {
  let release;
  const reads = new PersonReads('maya', () => new Promise(resolve => {release = resolve;}));
  const stale = reads.load('tells'), old = release;
  const fresh = reads.load('tells');
  release({person_id:'maya',part:'tells',items:[],next_cursor:null});
  await fresh;
  old({person_id:'maya',part:'tells',items:[{message_id:'old'}],next_cursor:null});
  await stale;
  assert.deepEqual(reads.pages.get('tells').items, []);
  const wrong = reads.load('activity');
  release({person_id:'other',part:'activity',items:[],next_cursor:null});
  await assert.rejects(wrong);
  assert.equal(reads.pages.has('activity'), false);
});
test('Nudge is a Tell in the original ask thread, with no change to the ask clock', () => {
  const args = personNudge({message_id:'m-q'}, 'maya');
  assert.equal(args.reply_to, 'm-q');
  assert.deepEqual(args.addressees, ['maya']);
  assert.equal(args.intent, 'tell');
  assert.ok(args.body);
});

import { PersonPage, PeopleRail } from '../web/person-pages.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function pageForTest(options) {
  const doc = miniDocument();
  doc.defaultView = { crypto: { randomUUID: () => 'same-operation' } };
  return Object.assign(Object.create(PersonPage.prototype), {
    id:'maya', viewer:'reader', name:'Maya', person:{id:'maya', name:'Maya Chen'},
    current: () => true, doc, reads:new PersonReads('maya'), attempts:new Map(), panel:doc.byId('panel'), notice:doc.byId('notice'),
    ...options,
  });
}

test('People waits for paint and ignores a response from a retired outline', async () => {
  const calls = [], win = { requestAnimationFrame: job => { win.paint = job; }, setTimeout: job => { win.after = job; } };
  let release;
  const handles = { bootstrap:{ actor_kind:'human', instance_id:'i' },
    view: (...args) => { calls.push(args); return new Promise(resolve => { release = resolve; }); } };
  const outline = { handles, paint: () => assert.fail('retired rail painted') };
  const rail = Object.assign(Object.create(PeopleRail.prototype), { doc:{defaultView:win}, outline, items:[] });
  rail.refresh(handles);
  rail.refresh(handles);
  assert.deepEqual(calls, []);
  win.paint();
  assert.deepEqual(calls, []);
  win.after();
  assert.deepEqual(calls, [['people',{},'background']]);
  outline.handles = {};
  release({instance_id:'i',items:[{id:'maya'}]});
  await Promise.resolve();
  assert.deepEqual(rail.items, []);
});

test('Shared reads omit paging fields, display uncapped totals, and open each destination', async () => {
  const opened = [];
  const page = pageForTest({ open: route => opened.push(route) });
  const reads = new PersonReads('maya', async (name,args) => {
    assert.equal(name,'person_shared');
    assert.deepEqual(args,{person_id:'maya'});
    return { person_id:'maya', totals:{topics:3,outcomes:1,wikis:1,dossiers:1},
      topics:[{id:'topic',title:'Signage',workspace_title:'Garden',wait_counts:{questions:1}}],
      outcomes:[{id:'garden',title:'Garden'}], wikis:[{id:'wiki-plan',name:'Plan',topic_id:'topic'}],
      dossiers:[{id:'root',topic_id:'topic',title:'Art',workspace_title:'Garden',topic_title:'Signage'}] };
  });
  page.renderShared(await reads.load('person_shared'));
  assert.match(page.panel.text, /3 topics · 1 outcome · 1 wiki/);
  assert.match(page.panel.text, /1 waiting on you/);
  const rows = page.panel.querySelectorAll('.person-shared-row');
  const titles = ['Signage','Garden','Plan','Art'];
  assert.deepEqual(rows.map(row => row.title), titles);
  assert.deepEqual(rows.map(row => row.getAttribute('aria-label')), titles);
  assert.equal(rows[0].getAttribute('aria-description'), 'Garden, 1 waiting on you');
  assert.equal(rows[3].getAttribute('aria-description'), 'Garden › Signage');
  for (let pass = 0; pass < 2; pass++) {
    for (const row of rows) row.onclick();
    assert.deepEqual(opened.splice(0).map(routeHref), ['?topic=topic','?workspace=garden','?topic=topic&wiki=wiki-plan','?topic=topic&message=root&land=dossier']);
  }
});

test('Outgoing questions nudge the original thread and use the existing Withdraw action', async () => {
  const calls = [];
  const page = pageForTest({ act: async (...args) => { calls.push(args); return {message_id:'sent'}; },
    withdraw: async id => { calls.push(id); return true; }, refresh: () => calls.push('refresh') });
  const section = page.waiting('waiting_on_them',{total:1,items:[{
    message_id:'original',topic_id:'topic',topic_title:'Signage',workspace_title:'Garden',excerpt:'Ready?'}]});
  const [nudge, withdraw] = section.querySelectorAll('button.chip');
  await nudge.onclick();
  await withdraw.onclick();
  assert.deepEqual(calls, [['original','message.post',{topic_id:'topic'},
    {body:'A quick reminder about this question.',reply_to:'original',intent:'tell',addressees:['maya']}], 'original','refresh']);
});

test('An uncertain dm.open retries the same operation and only writes in the confirmed pair', async () => {
  const calls = [], written = [];
  const page = pageForTest({ dm:'topic', show: () => {}, write: (...args) => written.push(args),
    send: async (...args) => {
      calls.push(args);
      if (calls.length === 1) throw Error('disconnected');
      return {status:'committed',recorded:true,operation_id:args[4],kind:args[0],result:{topic_id:calls.length === 2 ? 'wrong' : 'topic'}};
    } });
  await page.message('pencil');
  await page.message('pencil');
  assert.deepEqual(calls[0], ['dm.open',{},{person_id:'maya'},{},'same-operation']);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(written.length,0);
  await page.message('pencil');
  assert.deepEqual(written,[['topic',page.person,'pencil']]);
});

test('Shared work distinguishes an addressed unread Tell from a waiting Ask', () => {
  const page = pageForTest({});
  page.renderShared({ totals:{topics:1,outcomes:0,wikis:0,dossiers:0}, outcomes:[], wikis:[], dossiers:[],
    topics:[{id:'topic',title:'Signs',workspace_title:'Garden',unread:1,needs_you:1,addressed:1,
      wait_counts:{questions:0,to_accept:0}}] });
  assert.match(page.panel.text, /1 new/);
  assert.doesNotMatch(page.panel.text, /waiting on you/);
});

test('Only read topics without waits show the keeper and describe the full name', () => {
  const page = pageForTest({});
  const name = 'W'.repeat(40) + ' Morgan';
  const topic = { title:'Signs', workspace_title:'Garden', keeper:{name} };
  page.renderShared({ totals:{topics:3}, outcomes:[], wikis:[], dossiers:[],
    topics:[topic, {...topic,unread:3}, {...topic,unread:3,wait_counts:{questions:2}}] });
  const [read, unread, waiting] = page.panel.querySelectorAll('.person-shared-row');
  assert.equal(page.panel.querySelectorAll('.person-keeper').length, 1);
  const [keeper, suffix] = read.querySelector('.person-keeper').children;
  assert.equal(keeper.text, 'W'.repeat(40));
  assert.equal(keeper.title, name);
  assert.equal(keeper.getAttribute('aria-label'), name);
  assert.equal(suffix.text, 'keeps it');
  assert.equal(read.getAttribute('aria-description'), 'Garden, ' + name + ' keeps it');
  assert.equal(unread.getAttribute('aria-description'), 'Garden, 3 new');
  assert.equal(waiting.getAttribute('aria-description'), 'Garden, 2 waiting on you');
});

function tabPage(options = {}) {
  const page = pageForTest(options), { doc } = page;
  doc.body = doc.byId('body');
  doc.getElementById = doc.byId;
  const label = () => Object.assign(doc.createElement('button'), { lastChild:doc.createElement('span') });
  return Object.assign(page, { tab:'messages', dm:null, waitingPanel:doc.byId('waiting'),
    tabs:doc.byId('tabs'), badge:doc.byId('badge'), chip:label(), wait:label(), phoneWait:label() });
}

test('A new DM on a background refresh leaves the current tab and open editor alone', () => {
  for (const tab of ['shared','activity','waiting','messages']) {
    const opened = [], page = tabPage({ load:() => {}, open:route => opened.push(route) });
    page.tab = tab;
    if (tab === 'messages') {
      const host = page.doc.createElement('div');
      host.className = 'person-reply';
      host.dataset.cardReply = '';
      page.waitingPanel.append(host);
    }
    page.update({ ...page.person, dm_topic_id:'dm', asks_waiting:1 });
    assert.deepEqual(opened, []);
    assert.equal(page.tab, tab);
    page.show('messages');
    assert.deepEqual(opened, [{kind:'topic',id:'dm'}]);
  }
});

test('An unchanged first page cannot vouch for older Activity or Tells after losing access', async () => {
  for (const part of ['activity', 'tells']) {
    let allowed = true;
    const reads = new PersonReads('maya', async (_, { cursor }) => ({
      person_id:'maya', part, next_cursor:cursor ? null : 10,
      items:cursor ? (allowed ? [{message_id:'revoked'}] : []) : [{message_id:'kept'}],
    }));
    await reads.load(part);
    await reads.load(part,true);
    assert.equal(reads.pages.get(part).items.length,2);
    await reads.load(part);
    assert.equal(reads.pages.get(part).items.length,2);
    allowed = false;
    await reads.load(part);
    assert.deepEqual(reads.pages.get(part).items, [{message_id:'kept'}]);
  }
});

test('Returning to Activity after refreshing Messages never paints a stale excerpt', () => {
  const calls = [], page = tabPage({ load:part => calls.push(part) });
  page.reads.pages.set('activity', { items:[{excerpt:'Old secret',audience:'reader'}] });
  page.update({ ...page.person, asks_waiting:0 });
  page.show('activity');
  assert.doesNotMatch(page.panel.text,/Old secret/);
  assert.ok(calls.includes('activity'));
});

test('Waiting refresh preserves a live reply but removes answered or no longer visible rows', () => {
  const page = tabPage(), { pages } = page.reads;
  page.tab = 'waiting';
  const row = {message_id:'question',topic_id:'shared',topic_title:'Signs',workspace_title:'Garden',excerpt:'Green?'};
  pages.set('waiting_on_me', { total:2, items:[row,{...row,message_id:'gone',excerpt:'Blue?'}] });
  page.render();
  const host = page.waitingPanel.querySelector('.person-reply');
  host.dataset.cardReply = '';
  host.append('In progress');
  pages.set('waiting_on_me', { total:1, items:[row] });
  page.render();
  assert.equal(page.waitingPanel.querySelector('.person-reply'),host);
  assert.doesNotMatch(page.waitingPanel.text,/Blue/);
  delete host.dataset.cardReply;
  pages.set('waiting_on_me', {total:0, items:[]});
  page.render();
  assert.doesNotMatch(page.waitingPanel.text,/Green/);
});

test('An edit replaces the expanded question and its controls without detaching the reply', async () => {
  let time = '10 AM';
  const page = tabPage({ read:async (name, { source_ref }) => {
    assert.equal(name, 'source');
    return { source_ref, topic_id:'shared', body:'Meet at ' + time + '?' };
  } });
  page.tab = 'waiting';
  const create = page.doc.createElement;
  page.doc.createElement = tag => Object.assign(create(tag), {ownerDocument:page.doc});
  const draw = title => {
    const row = {message_id:'q', topic_id:'shared', topic_title:title, workspace_title:'School', excerpt:'Meet at ' + time + '?'};
    row.question = {choice_rows:[{ask_id:'q', actor_id:'reader', text:row.excerpt, revision:1,
      can_choose:true, options:[time, 'Later'], default:time}]};
    page.reads.pages.set('waiting_on_me', {total:1, items:[row]});
    page.render();
  };
  draw('Signs');
  const find = selector => page.waitingPanel.querySelector(selector);
  const host = find('.person-reply'), draft = page.doc.createElement('textarea');
  await find('.wh-disclosure').onclick();
  assert.match(find('.wh-explanation').text,/10 AM/);
  host.dataset.cardReply = '';
  host.append(draft);
  draft.value = 'My reply';
  draft.focus();
  time = '11 AM';
  draw('Schedule');
  assert.equal(find('.person-reply'), host);
  assert.equal(draft.isConnected, true);
  assert.equal(draft.value, 'My reply');
  assert.match(find('.wh-detail').text,/Schedule/);
  assert.equal(find('.ask-choice-chip').dataset.option, '11 AM');
  assert.doesNotMatch(page.waitingPanel.text,/10 AM/);
  assert.equal(find('.wh-disclosure').getAttribute('aria-expanded'), 'false');
  await find('.wh-disclosure').onclick();
  assert.match(find('.wh-explanation').text,/11 AM/);
  assert.doesNotMatch(page.waitingPanel.text,/10 AM/);
});

test('A late More response or failure after an edit cannot replace the new question or interrupt opening Reply', async () => {
  for (const fail of [false,true]) {
    let finish, owns;
    const page = tabPage({ read:(_, { source_ref }) => new Promise((resolve,reject) => {
      finish = body => body ? resolve({source_ref, topic_id:'shared', body}) : reject(Error());
    }), reply:async (row, host, opener, current) => { owns = current; } });
    page.tab = 'waiting';
    const draw = excerpt => {
      const row = {message_id:'q', topic_id:'shared', topic_title:'Signs', workspace_title:'School', excerpt};
      page.reads.pages.set('waiting_on_me', {total:1, items:[row]});
      page.render();
    };
    draw('10 AM');
    const find = selector => page.waitingPanel.querySelector(selector);
    const opening = find('.wh-reply').onclick();
    const first = find('.wh-disclosure').onclick(), stale = finish;
    draw('11 AM');
    assert.equal(owns(), true);
    await opening;
    const next = find('.wh-disclosure').onclick();
    finish('11 AM');
    await next;
    stale(fail ? null : '10 AM');
    await first;
    assert.equal(find('.wh-explanation').text, '11 AM');
    assert.equal(find('.wh-expanded').hidden, false);
    assert.equal(page.notice.text, '');
  }
});

test('Waiting rechecks an open explanation below an unchanged first line, never a closed one', async () => {
  const row = {message_id:'q', topic_id:'shared', topic_title:'Signs', workspace_title:'School', excerpt:'When can we meet?'};
  const page = tabPage();
  page.tab = 'waiting';
  let body = '10 AM', requests = 0;
  page.reads = new PersonReads('maya', async () => ({person_id:'maya', part:'waiting_on_me', total:1, items:[row]}));
  page.read = async (_, { source_ref }) => {
    ++requests;
    return {source_ref, topic_id:'shared', body:row.excerpt + '\n' + body};
  };
  await page.load('waiting_on_me');
  const more = page.waitingPanel.querySelector('.wh-disclosure');
  await more.onclick();
  assert.match(page.waitingPanel.text,/10 AM/);
  body = '11 AM';
  await page.load('waiting_on_me');
  assert.doesNotMatch(page.waitingPanel.text,/10 AM/);
  assert.match(page.waitingPanel.text,/11 AM/);
  await more.onclick();
  await page.load('waiting_on_me');
  assert.equal(requests, 2);
  body = 'noon';
  await more.onclick();
  assert.match(page.waitingPanel.text,/noon/);
  assert.doesNotMatch(page.waitingPanel.text,/11 AM/);
});

test('An open confirmation belongs to the displayed question, even when the Send click is already queued', async () => {
  const page = tabPage();
  const draw = excerpt => {
    const row = {message_id:'q', topic_id:'shared', topic_title:'Signs', workspace_title:'School', excerpt};
    page.reads.pages.set('waiting_on_me', {total:excerpt ? 1 : 0, items:excerpt ? [row] : []});
    page.renderWaiting();
  };
  const dialog = {open:true, close(value) { this.open = false; this.returnValue = value; }};
  let finish;
  const confirm = () => new Promise(resolve => { finish = resolve; });
  draw('10 AM');
  const first = page.confirmReply('q','shared',dialog,confirm);
  draw('10 AM');
  assert.equal(dialog.open, true);
  draw('11 AM');
  assert.equal(dialog.open, false);
  assert.equal(dialog.returnValue, 'cancel');
  finish(true);
  assert.equal(await first, false);
  dialog.open = true;
  const second = page.confirmReply('q','shared',dialog,confirm);
  dialog.open = false;
  finish(true);
  draw(null);
  draw('11 AM');
  assert.equal(await second, false);
  assert.equal(await page.confirmReply('q','shared',dialog,async () => true), true);
  assert.equal(page.checkConfirmation, null);
});

test('An Older request waits for access revalidation and uses the new cursor', async () => {
  for (const part of ['activity','tells','waiting_on_me','waiting_on_them']) {
    let resume, revoked = false;
    const calls = [];
    const reads = new PersonReads('maya', async (_, { cursor }) => {
      calls.push(cursor);
      if (!cursor && revoked) await new Promise(resolve => { resume = resolve; });
      const items = !cursor ? ['kept'] : cursor === 10 ? (revoked ? [] : ['revoked']) : ['older'];
      const next_cursor = !cursor ? 10 : cursor === 10 ? (revoked ? 18 : 20) : null;
      return {person_id:'maya',part,items,next_cursor};
    });
    await reads.load(part);
    await reads.load(part,true);
    assert.deepEqual(reads.pages.get(part).items, ['kept','revoked']);
    revoked = true;
    const refresh = reads.load(part);
    const older = reads.load(part,true);
    resume();
    await Promise.all([refresh,older]);
    assert.deepEqual(reads.pages.get(part).items, ['kept','older']);
    assert.deepEqual(calls, [undefined,10,undefined,10,18]);
  }
});

test('A waiting Older request cannot revive a forgotten feed or append after a failed check', async () => {
  for (const dropped of [false, true]) {
    let reject, calls = 0;
    const reads = new PersonReads('maya', async () => {
      if (++calls === 1) return {person_id:'maya',part:'activity',items:['first'],next_cursor:10};
      if (calls === 2) return new Promise((_, fail) => { reject = fail; });
      return {person_id:'maya',part:'activity',items:['unexpected'],next_cursor:null};
    });
    await reads.load('activity');
    const check = reads.load('activity');
    const older = reads.load('activity',true);
    if (dropped) reads.forget('activity');
    reject(Error('Access check failed'));
    if (dropped) await check;
    else await assert.rejects(check, /Access check failed/);
    await older;
    assert.equal(calls,2);
    assert.deepEqual(reads.pages.get('activity')?.items, dropped ? undefined : ['first']);
  }
});

test('Shared hides empty shelves and counts, including when no work remains', () => {
  const page = pageForTest({});
  const empty = { topics:[], outcomes:[], wikis:[], dossiers:[], totals:{topics:0,outcomes:0,wikis:0,dossiers:0} };
  page.renderShared({ ...empty, outcomes:[{id:'garden',title:'Garden'}], totals:{...empty.totals,outcomes:1} });
  assert.equal(page.panel.querySelectorAll('.person-shelf').length, 1);
  assert.equal(page.panel.querySelector('.person-heading').text, 'Shared with Maya · 1 outcome');
  assert.match(page.panel.text, /Garden/);
  page.renderShared(empty);
  assert.equal(page.panel.querySelectorAll('.person-shelf').length, 0);
  assert.equal(page.panel.text, 'Shared with Maya');
});

test('Waiting names only the dossier matching the reply source and topic', () => {
  const page = pageForTest({});
  page.reads.pages.set('waiting_on_me', {items:[
    {message_id:'question',topic_id:'t1',dossier_title:'Green paint',topic_title:'Signage'},
  ]});
  const host = Object.assign(page.doc.createElement('div'), {ownerDocument:page.doc});
  const target = {title:'Signage',excerpt:'May I order it?'};
  paintReplyTarget(host, target, page.replyQuestion('question','t1')?.dossier_title);
  assert.equal(host.text, 'Reply in Signage › Green paint · “May I order it?”');
  paintReplyTarget(host, target, target.excerpt);
  assert.equal(host.text, 'Reply in Signage · “May I order it?”');
  assert.equal(page.replyQuestion('other','t1'), undefined);
  assert.equal(page.replyQuestion('question','t2'), undefined);
  page.reads.pages.clear();
  assert.equal(page.replyQuestion('question','t1'), undefined);
});

test('Private waiting adds only the bounded For you total and ignores superseded reads', async () => {
  const win = { requestAnimationFrame: fn => { win.frame = fn; }, setTimeout: fn => { win.after = fn; } };
  const doc = miniDocument();
  doc.defaultView = win;
  let people = [{id:'maya',dm_topic_id:'dm',asks_waiting:10}];
  const pending = [], totals = [];
  const handles = {
    bootstrap:{actor_kind:'human',instance_id:'i'},
    view(name,args,lane) {
      assert.equal(lane,'background');
      if (name === 'people') return Promise.resolve({instance_id:'i',items:people});
      assert.equal(name,'for_you');
      assert.deepEqual(args,{workspace_id:'w-people'});
      return new Promise(resolve => pending.push(count => resolve({instance_id:'i',count,items:[{}]})));
    },
  };
  const outline = { doc, handles, paint() {}, paintWaitingCount: () => totals.push(rail.dmWaiting) };
  const rail = new PeopleRail(outline);
  const load = async () => { rail.refresh(handles); win.frame(); win.after(); await Promise.resolve(); };
  await load();
  await load();
  assert.equal(pending.length,2);
  pending[1](8);
  await Promise.resolve();
  assert.equal(rail.dmWaiting,8);
  pending[0](9);
  await Promise.resolve();
  assert.equal(rail.dmWaiting,8);
  people = [{id:'maya',dm_topic_id:null,asks_waiting:2}];
  await load();
  assert.equal(rail.dmWaiting,0);
  assert.equal(pending.length,2);
  assert.deepEqual(totals,[8]);
  people = Array.from({length:50}, (_, id) => ({id:String(id),dm_topic_id:null,asks_waiting:0}));
  await load();
  assert.equal(pending.length,3);
  rail.clear();
  pending[2](1);
  await Promise.resolve();
  assert.equal(rail.dmWaiting,0);
  assert.deepEqual(totals,[8]);
});

test('only a successful private count can be reused for an uninterrupted live version', async () => {
  let calls = 0, paints = 0;
  const rail = Object.assign(Object.create(PeopleRail.prototype), {
    dmWaiting: 2, outline: { paintWaitingCount() { ++paints; } }
  });
  const live = { forYouVersion: {} };
  const handles = { live, bootstrap: { instance_id: 'one' }, async view(name, args) {
    assert.equal(name, 'for_you');
    assert.deepEqual(args, { workspace_id: 'w-people' });
    if (++calls === 1) throw new Error('offline');
    return { instance_id: 'one', count: calls };
  } };
  const refresh = (current = true) => rail.refreshPrivateWaiting(handles, () => current);
  await refresh();
  await refresh(false);
  assert.equal(rail.dmWaiting, 2);
  assert.equal(paints, 0);
  await refresh();
  await refresh();
  assert.equal(calls, 3);
  assert.equal(rail.dmWaiting, 3);
  live.forYouVersion = {};
  await refresh();
  assert.equal(rail.dmWaiting, 4);
  live.forYouVersion = null;
  await refresh();
  await refresh();
  assert.equal(rail.dmWaiting, 6);
  assert.equal(paints, 4);
});

test('private waits share one pending read with the latest directory job, but never across versions or readers', async () => {
  const pending = [], totals = [], live = { forYouVersion: {} };
  const rail = Object.assign(Object.create(PeopleRail.prototype), {
    dmWaiting: 0, outline: { paintWaitingCount() { totals.push(rail.dmWaiting); } }
  });
  const handles = { live, bootstrap: { instance_id: 'one' }, view(_name, _args, _priority, owns) {
    return new Promise(resolve => pending.push({ owns, finish: count => resolve({ instance_id: 'one', count }) }));
  } };
  const current = () => true;
  let first = true;
  const started = rail.refreshPrivateWaiting(handles, () => first);
  first = false;
  const joined = rail.refreshPrivateWaiting(handles, current);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].owns(), true);
  pending[0].finish(5);
  await Promise.all([started, joined]);
  assert.deepEqual(totals, [5]);
  live.forYouVersion = {};
  const stale = rail.refreshPrivateWaiting(handles, current);
  live.forYouVersion = {};
  assert.equal(pending[1].owns(), false, 'the new stamp invalidates the old result before the next directory paints');
  const newest = rail.refreshPrivateWaiting(handles, current);
  assert.equal(pending[1].owns(), false);
  pending[2].finish(3);
  pending[1].finish(4);
  await Promise.all([stale, newest]);
  const other = rail.refreshPrivateWaiting({ ...handles }, current);
  assert.equal(pending.length, 4);
  pending[3].finish(1);
  await other;
  assert.deepEqual(totals, [5, 3, 1]);
});

test('a private count resolving just before the next matching directory response is not lost', async () => {
  const win = { requestAnimationFrame: fn => { win.frame = fn; }, setTimeout: fn => { win.after = fn; } };
  const doc = miniDocument();
  doc.defaultView = win;
  const pending = [], totals = [];
  const handles = {
    bootstrap: { actor_kind: 'human', instance_id: 'i' }, live: { forYouVersion: {} },
    view(name) { return new Promise(resolve => pending.push({ name, resolve })); },
  };
  const directory = { instance_id: 'i', items: [{ id: 'maya', dm_topic_id: 'dm', asks_waiting: 2 }] };
  const rail = new PeopleRail({ doc, handles, paint() {}, paintWaitingCount() { totals.push(rail.dmWaiting); } });
  const load = () => { rail.refresh(handles); win.frame(); win.after(); };
  load();
  pending[0].resolve(directory);
  await Promise.resolve();
  load();
  pending[1].resolve({ instance_id: 'i', count: 2 });
  pending[2].resolve(directory);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(pending.map(p => p.name), ['people', 'for_you', 'people']);
  assert.deepEqual(totals, [2]);
});

test('a changed live stamp retries a pending private total even without a second directory refresh', async () => {
  const pending = [], totals = [];
  const rail = Object.assign(Object.create(PeopleRail.prototype), {
    dmWaiting: 0, outline: { paintWaitingCount() { totals.push(rail.dmWaiting); } }
  });
  const handles = { bootstrap: { instance_id: 'one' }, live: { forYouVersion: {} },
    view() { return new Promise(resolve => pending.push(count => resolve({ instance_id: 'one', count }))); }
  };
  const request = rail.refreshPrivateWaiting(handles, () => true);
  handles.live.forYouVersion = {};
  handles.live.forYouVersion = {};
  pending[0](1);
  await Promise.resolve();
  assert.equal(pending.length, 2, 'one replacement for the newest stamp');
  assert.deepEqual(totals, []);
  pending[1](2);
  await request;
  await rail.refreshPrivateWaiting(handles, () => true);
  assert.deepEqual(totals, [2]);
  assert.equal(pending.length, 2);
});
