import test from 'node:test';
import assert from 'node:assert/strict';
import { TopicPages, TopicNavigation, TopicRail, readTopicList, topicPosition, routeHref, routeKey, parseRoute, topicTarget, topicAgentsTarget, topicWikiTarget, followPlainLink } from '../web/topic-navigation.mjs';
import { topicLinkNeedsLookup } from '../web/topic-link-route.mjs';
import { readWikiLink } from '../web/wiki-links.mjs';

test('the question badge opens its cover wait even beside an unread count', () => {
  const item = { id: 'topic', unread: 3, wait_counts: { questions: 0, to_accept: 1 } };
  const link = {}, landings = [];
  const rail = { reader: 'reader', links: new Map([[item.id, link]]), rowItems: new Map([[link, item]]),
    question: () => null, title: () => 'Topic', open: (...args) => landings.push(args) };
  const press = selector => TopicRail.prototype.activate.call(rail, item.id, {
    button: 0, target: { closest: query => query === selector ? {} : null }, preventDefault() {},
  });
  press('.topic-state[data-lands]');
  press('.unread-count[data-lands]');
  assert.deepEqual(landings, [[item.id, 'Topic', null, 'waiting'], [item.id, 'Topic', null, 'unread']]);
  const target = topicTarget(item.id, null, 'waiting');
  assert.deepEqual(parseRoute(new URL(routeHref(target), 'https://example.test/')), target);
  assert.equal(target.at, 'waiting');
});

test('topic Agents is a distinct, reloadable tab address with one exact topic id', () => {
  const id = 't & +/Δ', route = topicAgentsTarget(id);
  const href = '?topic=t+%26+%2B%2F%CE%94&view=agents';
  assert.deepEqual(route, { kind: 'topic', id, view: 'agents' });
  assert.equal(routeHref(route), href);
  assert.deepEqual(parseRoute(new URL(href, 'https://example.test/')), route);
  assert.equal(topicLinkNeedsLookup(route), false);
  assert.equal(new Set([route, topicTarget(id), topicWikiTarget(id)].map(routeKey)).size, 3);
  for (const query of ['?topic=&view=agents', '?topic=t&view=agent', '?view=agents',
    href + '&view=agents', href + '&message=m', href + '&page=p', href + '&wiki=wiki-x',
    href + '&at=latest', href + '#act=topic-write']) {
    assert.throws(() => parseRoute(new URL(query, 'https://example.test/')), /incomplete|ambiguous/, query);
  }
  for (const extra of [{ view: 'unknown' }, { knowledge: '1' }, { page: 'p' }, { message: 'm' }, { act: 'topic-write' }])
    assert.throws(() => routeHref({ ...route, ...extra }), /incomplete|ambiguous/);
});

test('a topic tab link handles plain activation and leaves modified gestures to the browser', () => {
  const calls = [];
  const press = overrides => followPlainLink({ button: 0, preventDefault: () => calls.push('prevented'), ...overrides },
    () => calls.push('opened'));
  for (const gesture of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true },
    { button: 1 }, { button: 2 }, { defaultPrevented: true }]) press(gesture);
  assert.deepEqual(calls, []);
  press({});
  assert.deepEqual(calls, ['prevented', 'opened']);
});

test('Wiki Home and page routes round-trip separately from Notebook and message links', () => {
  const topic = { kind: 'topic', id: 't-kitchen' };
  for (const [query, fields] of [
    ['?topic=t-kitchen&view=knowledge', { knowledge: '1' }],
    ['?topic=t-kitchen&wiki=wiki-kitchen', { wiki: 'wiki-kitchen' }],
    ['?topic=t-kitchen&wiki=wiki-kitchen&page=kp-supplies', { wiki: 'wiki-kitchen', wikiPage: 'kp-supplies' }],
    ['?topic=t-kitchen&page=n-shopping', { page: 'n-shopping' }],
    ['?topic=t-kitchen&message=m-first', { message: 'm-first' }],
  ]) {
    const route = { ...topic, ...fields };
    assert.deepEqual(parseRoute(new URL(query, 'https://example.test/')), route);
    assert.equal(routeHref(route), query);
  }
  const saved = parseRoute(new URL('?topic=t-kitchen&wiki=wiki-kitchen&wiki_page=kp-supplies', 'https://example.test/'));
  assert.deepEqual(saved, topicWikiTarget('t-kitchen', 'wiki-kitchen', 'kp-supplies'));
  assert.equal(routeHref(saved), '?topic=t-kitchen&wiki=wiki-kitchen&page=kp-supplies');
  for (const query of [
    '?topic=t-kitchen&wiki=wiki-kitchen&page=kp-supplies&wiki_page=kp-supplies',
    '?topic=t-kitchen&wiki=wiki-kitchen&wiki_page=n-shopping',
    '?topic=t-kitchen&wiki_page=kp-supplies',
    '?topic=t-kitchen&wiki=',
    '?topic=t-kitchen&wiki=wiki-kitchen&wiki=wiki-other',
    '?topic=t-kitchen&wiki=wiki-kitchen&page=n-shopping',
    '?topic=t-kitchen&wiki=wiki-kitchen&page=kp-supplies&revision=2',
    '?topic=t-kitchen&wiki=wiki-kitchen&message=m-first',
    '?topic=t-kitchen&wiki=wiki-kitchen&view=knowledge',
  ]) {
    assert.throws(() => parseRoute(new URL(query, 'https://example.test/')), /incomplete|ambiguous/, query);
  }
  assert.throws(() => routeHref({ ...topic, wikiPage: 'kp-supplies' }), /incomplete|ambiguous/);
});

test('Wiki links and unread-answer landings keep separate addresses', () => {
  const topic = { kind: 'topic', id: 't-kitchen' };
  const wiki = topicWikiTarget(topic.id, 'wiki-kitchen', 'kp-supplies');
  const address = href => new URL(href, 'https://example.test/');
  for (const choice of ['fact:fact-inventory', 'file:file-notes']) {
    const answer = { ...topic, message: 'm-answer', act: 'discussion-answer', choice };
    const href = routeHref(answer);
    assert.equal(href, '?topic=t-kitchen&message=m-answer#act=discussion-answer&choice=' + encodeURIComponent(choice));
    assert.deepEqual(parseRoute(address(href)), answer);
    assert.throws(() => parseRoute(address(routeHref(wiki) + address(href).hash)), /incomplete|ambiguous/);
  }
  assert.deepEqual(parseRoute(address(routeHref(wiki))), wiki);
});

test('A Wiki section link preserves a long section label and confirms the containing page', async () => {
  const address = href => new URL(href, 'https://wiki.invalid/');
  const label = 'Harbor works '.repeat(24).trim() + ' · Repairs & records';
  const page = topicWikiTarget('t-harbor', 'wiki-harbor', 'kp-pier');
  const section = { ...page, wikiSection: label };
  assert.deepEqual(parseRoute(address(routeHref(section))), section);
  assert.equal(await readWikiLink(section, async () => ({ link: routeHref(page), title: 'Pier' })), 'current');
  assert.throws(() => parseRoute(address('?topic=t-harbor&wiki=wiki-harbor&section=Repairs')), /incomplete|ambiguous/);
});

test('Wiki link reads confirm the exact scope before using a title or retirement result', async () => {
  const home = topicWikiTarget('t-harbor', 'wiki-harbor');
  const page = topicWikiTarget('t-harbor', 'wiki-harbor', 'kp-pier');
  const seen = [];
  const confirm = route => (name, args) => {
    seen.push([name, args]);
    return { link: routeHref(route), title: 'Harbor' };
  };
  assert.equal(await readWikiLink(home, confirm(home)), 'current');
  assert.equal(await readWikiLink(page, confirm(page)), 'current');
  assert.deepEqual(seen, [
    ['internal_link', { kind: 'wiki', id: 'wiki-harbor', topic_id: 't-harbor' }],
    ['internal_link', { kind: 'wiki_page', id: 'kp-pier', topic_id: 't-harbor', wiki_id: 'wiki-harbor' }],
  ]);
  await assert.rejects(readWikiLink(page, confirm(home)), /could not be confirmed/);
  const refuse = code => async () => { throw Object.assign(Error(code), { details: { error: { code } } }); };
  assert.equal(await readWikiLink(page, refuse('FORBIDDEN')), 'closed');
  assert.equal(await readWikiLink(page, refuse('PAGE_RETIRED')), 'deleted');
  await assert.rejects(readWikiLink(home, refuse('PAGE_RETIRED')), /PAGE_RETIRED/);
  await assert.rejects(readWikiLink(page, refuse('SESSION_REQUIRED')), /SESSION_REQUIRED/);
});

test('Team links can name one member while retaining the plain Team route', () => {
  const main = { kind: 'team', id: 'w1' };
  const member = { ...main, member: 'agent+a' };
  for (const route of [main, member])
    assert.deepEqual(parseRoute(new URL(routeHref(route), 'https://example.test/')), route);
  assert.throws(() => parseRoute(new URL('https://example.test/?team=w1&member=a&member=b')), /incomplete|ambiguous/);
  assert.throws(() => parseRoute(new URL('https://example.test/?team=w1&member=')), /incomplete|ambiguous/);
});

test('Wiki page routes open either saved form and write the canonical address', () => {
  const route = { kind: 'topic', id: 'topic-1', wiki: 'wiki-1', wikiPage: 'kp-1' };
  const prefix = 'https://example.test/?topic=topic-1&wiki=wiki-1';
  for (const key of ['page', 'wiki_page'])
    assert.deepEqual(parseRoute(new URL(prefix + '&' + key + '=kp-1')), route);
  assert.equal(routeHref(route), '?topic=topic-1&wiki=wiki-1&page=kp-1');
  assert.throws(() => parseRoute(new URL(prefix + '&page=kp-1&wiki_page=kp-1')), /incomplete|ambiguous/);
});

test('Conversation links can open a member’s day at a named wait', () => {
  const conversation = { kind: 'conversation', id: 'w1' };
  const day = { ...conversation, member: 'agent+a' };
  const wait = { ...day, wait: 'm-first' };
  for (const route of [conversation, day, wait])
    assert.deepEqual(parseRoute(new URL(routeHref(route), 'https://example.test/')), route);
  assert.throws(() => parseRoute(new URL('https://example.test/?conversation=w1&wait=m-first')), /incomplete|ambiguous/);
});
import { EditorRegistry } from '../web/app-session.mjs';
import { Editor } from '../web/editor.mjs';
import { AttemptError, unreached } from '../web/api.mjs';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
// Earlier letters have newer stable positions, so a list in letter order is latest first.
const topic = (id, title = id) => ({ id, title, workspace_id: 'w1', list_position: 1000 - id.charCodeAt(0) });
const answer = (items, next = null) => ({ instance_id: 'i1', items, next_cursor: next === null || next.includes(':') ? next : topicPosition(topic(next)) });

test('first ordinary topics page uses the same-response Conversation row without extra reads', async () => {
  const row = { ...topic('conversation'), kind: 'conversation', unread: 1, addressed: 0 };
  const page = { ...answer([topic('a')]), conversation_topic: row };
  const reads = [], known = [];
  const read = async name => { reads.push(name); return page; };
  assert.equal(await readTopicList(read, { workspace_id: 'w1', build: false }, value => known.push(value)), page);
  assert.deepEqual(reads, ['workspace_topics']);
  assert.deepEqual(known, [{ topic_id: row.id }]);
  await assert.rejects(readTopicList(read, { workspace_id: 'w2', build: false }), /identity/);
});

test('first ordinary topics page can still use older Core’s Conversation reads', async () => {
  const row = { ...topic('conversation'), kind: 'conversation' }, calls = [];
  const read = async name => {
    calls.push(name);
    if (name === 'workspace_topics') return answer([topic('a')]);
    if (name === 'conversation') return { instance_id: 'i1', conversation: { topic_id: row.id, unread: 2 } };
    return { instance_id: 'i1', topic: row };
  };
  const page = await readTopicList(read, { workspace_id: 'w1', build: false });
  assert.deepEqual(calls, ['workspace_topics', 'conversation', 'topic']);
  assert.equal(page.conversation_topic.unread, 2);
});

test('topic pages preserve current identity and allow repeated titles without duplicate links', () => {
  const pages = new TopicPages('i1', 'w1', topic('z', 'Same title'));
  pages.accept(answer([topic('a', 'Same title'), topic('b')], 'b'), null);
  assert.deepEqual(pages.items.map(x => x.id), ['a', 'b', 'z'], 'the open topic is listed in its place by stable position');
  pages.accept(answer([topic('z', 'Same title')]), pages.next);
  assert.deepEqual(pages.items.map(x => x.id), ['a', 'b', 'z']); assert.equal(pages.next, null);
  pages.current = topic('z', 'Renamed'); assert.equal(pages.items.at(-1).title, 'Renamed');
});
test('a topic list caps the open topic title without changing its header value', () => {
  const full = '😀'.repeat(1000) + 'end';
  const shown = '😀'.repeat(999) + '…';
  const current = topic('z', full);
  const pages = new TopicPages('i1', 'w1', current, 'active', false, 1000);
  pages.accept(answer([topic('a')], 'a'));
  assert.equal(pages.items.find(item => item.id === 'z').title, shown);
  pages.accept(answer([{ ...topic('z', shown), title_truncated: true }]), pages.next);
  assert.equal(pages.items.find(item => item.id === 'z').title, shown);
  assert.equal(pages.current.title, full);
  pages.current = topic('z', 'Shorter');
  assert.equal(pages.items.find(item => item.id === 'z').title, 'Shorter');
  assert.equal(pages.items.find(item => item.id === 'z').title_truncated, undefined);
});

test('topic pages reject foreign identity, repeated cursor and malformed rows without changing links', () => {
  const pages = new TopicPages('i1', 'w1', topic('z'));
  pages.accept(answer([topic('a')], 'a'), null); const before = structuredClone(pages.items), at = pages.next;
  for (const invalid of [ { ...answer([topic('b')]), instance_id: 'other' }, answer([{ ...topic('b'), workspace_id: 'other' }]),
    answer([topic('b'), topic('b')]), answer([topic('b')], 'a'), answer([topic('b')], 'unrelated'), answer([{ ...topic('b'), title: null }]),
    // Out of order, before the cursor, without an stable position, or belonging to another list.
    answer([topic('c'), topic('b')]), answer([topic('a')]), answer([{ ...topic('b'), list_position: undefined }]), answer([{ ...topic('b'), list_position: -1 }]),
    answer([{ ...topic('b'), state: 'done' }]), answer([{ ...topic('b'), archived: true }]),
    { ...answer([topic('b')]), groups: { done: -1, archived: 0 } }, { ...answer([topic('b')]), groups: {} } ]) {
    assert.throws(() => pages.accept(invalid, at), JSON.stringify(invalid)); assert.deepEqual(pages.items, before);
  }
  assert.equal(pages.accept(answer([topic('c')]), 'stale'), false);
  // The same time orders by id, larger first, as the server does.
  const tied = new TopicPages('i1', 'w1', null);
  tied.accept(answer([{ ...topic('b'), list_position: 5 }, { ...topic('a'), list_position: 5 }]));
  assert.throws(() => tied.accept(answer([{ ...topic('a'), list_position: 5 }, { ...topic('b'), list_position: 5 }])));
  // Each list takes only its own topics, and the archived one the done ones after the rest.
  const archived = new TopicPages('i1', 'w1', null, 'archived');
  archived.accept(answer([{ ...topic('b'), archived: true }, { ...topic('a'), archived: true, state: 'done' }]));
  assert.deepEqual(archived.items.map(x => x.id), ['b', 'a']);
  assert.throws(() => archived.accept(answer([{ ...topic('a'), archived: true, state: 'done' }, { ...topic('b'), archived: true }])));
  const done = new TopicPages('i1', 'w1', { ...topic('z'), state: 'done' }, 'done');
  assert.deepEqual(done.items.map(x => x.id), ['z'], 'a done open topic is listed among the done ones');
  assert.deepEqual(new TopicPages('i1', 'w1', { ...topic('z'), state: 'done' }).items, [], 'and not among the rest');
});
// A registered writing's session, as the registry reads it: its sends and which are under way.
const owner = editor => ({ editor, sends: new Map(), underWay(id) { return this.sends.has(id); } });
function fixture() {
  const editors = ['inline', 'reply', 'note'].map((key, i) => ({ key, localVersion: i + 1, ackVersion: 0,
    submissions: [], context: { kind: i === 2 ? 'note' : 'reply' }, get dirty() { return this.localVersion > this.ackVersion; } }));
  const inline = { editors: { reply: editors[0] } }, current = { editors: { reply: editors[1], note: editors[2] } };
  const sessions = new Map(editors.map(e => [e.key, owner(e)])), saved = [], kept = [], visits = [], keptEditors = [];
  // Each writing's list of replies not sent was read, and is empty.
  const registry = { inline, current, sessions, disposed: false, hasUnprotectedWriting: false, doubt: EditorRegistry.prototype.doubt,
    pages: new Map(editors.map(e => [e.key, { items: [], next_cursor: null, through: 0 }])),
    flush: async e => { saved.push(e.key); e.ackVersion = e.localVersion; return { recorded: true, status: 'committed' }; },
    keepLocal: async p => { kept.push(p); } };
  registry.keepEditorsLocal = async editors => {
    keptEditors.push(...editors);
    for (const p of [inline,current]) if (Object.values(p.editors).some(e=>editors.includes(e))) await registry.keepLocal(p);
  };
  for (const name of ['hasInFlightSend','inDoubt']) Object.defineProperty(registry,name,{get(){return Object.getOwnPropertyDescriptor(EditorRegistry.prototype,name)?.get.call(this);}});
  return { registry, editors, saved, kept, keptEditors, visits, navigation: new TopicNavigation({ registry, topicId: 'a', navigate: id => visits.push(id) }) };
}
test('topic navigation waits for inline and Reader saves before leaving inside the debounce window', async () => {
  const f = fixture(), gate = deferred(), save = f.registry.flush;
  f.registry.flush = async e => { if (e === f.editors[0]) await gate.promise; return save(e); };
  const leaving = f.navigation.open('b'); await Promise.resolve(); assert.deepEqual(f.visits, []);
  gate.resolve(); assert.equal(await leaving, true);
  assert.deepEqual(f.saved.sort(), ['inline', 'note', 'reply']); assert.deepEqual(f.visits, ['b']);
  assert.ok(f.kept.includes(f.registry.inline) && f.kept.includes(f.registry.current));
});
for (const failure of ['rejected', 'unknown', 'transport', 'unavailable']) test(`topic navigation stays and preserves local writing on ${failure} save`, async () => {
  const f = fixture();
  f.registry.flush = async e => { if (e === f.editors[0]) {
    if (failure === 'transport') throw Error('Offline');
    if (failure === 'unavailable') e.unavailable = true;
    return failure === 'unknown' || failure === 'unavailable' ? null : { recorded: true, status: 'rejected' };
  } e.ackVersion = e.localVersion; return { recorded: true, status: 'committed' }; };
  await assert.rejects(f.navigation.open('b'), /stay|stayed|save|saved/i);
  assert.deepEqual(f.visits, []); assert.ok(f.kept.includes(f.registry.inline)); assert.equal(f.editors[0].localVersion, 1);
});
// The navigation line says why the page stayed; it goes once the page reaches
// Theseus only when what stopped the departure was about reaching it.
test('a departure stopped by a save that met no Theseus says so as such; one Core refused, or writing this device could not keep, does not', async () => {
  const lost = () => new AttemptError('Connection interrupted. Confirmation is unknown; your writing is kept.');
  const refused = () => new AttemptError('This topic is closed.', 409, { error: { code: 'CONFLICT' } });
  for (const [name, save, keep, about] of [['no answer', lost, null, true], ['Core refused', refused, null, false],
    ['no answer, and this device could not keep the writing', lost, Error('Quota exceeded'), false]]) {
    const f = fixture();
    f.registry.flush = async e => { if (e === f.editors[0]) throw save(); e.ackVersion = e.localVersion; return { recorded: true, status: 'committed' }; };
    if (keep) f.registry.keepLocal = async () => { throw keep; };
    const stopped = await f.navigation.open('b').then(() => assert.fail('the departure was meant to stop'), error => error);
    assert.equal(unreached(stopped), about, `${name}: ${stopped.message}`);
    assert.deepEqual(f.visits, []);
  }
});

test('topic navigation rejects new typing, replaced owners and unrelated unprotected work while saving', async () => {
  for (const change of [f => f.editors[0].localVersion++, f => f.registry.sessions.delete('inline'),
    f => f.registry.sessions.set('inline', { editor: f.editors[0], sends: new Map() }),
    f => { f.registry.hasUnprotectedWriting = true; }]) {
    const f = fixture(), gate = deferred(), save = f.registry.flush;
    f.registry.flush = async e => { const receipt = await save(e); if (e === f.editors[0]) await gate.promise; return receipt; };
    const pending = f.navigation.open('b'); await Promise.resolve(); change(f); gate.resolve();
    await assert.rejects(pending); assert.deepEqual(f.visits, []);
  }
});
// The move the guard clears may wait before it is made (in-place-navigation.mjs reads the build the server serves
// first), and the person may write on meanwhile. The guard hands the move its last look, still(), which the move asks
// again where it is made: it throws why the page stays when what it cleared has changed, and answers false once a newer
// choice has taken the move's place.
test('topic navigation hands the move its last look, which refuses new typing, a replaced owner, unprotected work, a send or an unready image once they come, and gives way to a newer choice', async () => {
  const keep = /Keep this page open until your writing and selected images are safely saved/;
  for (const [what, change, refusal] of [['new typing', f => f.editors[0].localVersion++, keep], ['a replaced owner', f => f.registry.sessions.delete('inline'), keep],
    ['the Reader replaced', f => { f.registry.current = { editors: {} }; }, keep], ['unprotected work', f => { f.registry.hasUnprotectedWriting = true; }, keep],
    ['a send', f => { f.registry.sessions.get('inline').sends.set('s1', {}); }, /Wait for the send to finish/],
    ['an unready image', f => { const e = f.editors[0]; e.clientCycleId = 'cycle'; e.draft = { attachments: [] };
      e.uploadState = { entries: [{ selected: true, owner: { kind: 'cycle', id: 'cycle' }, bytes_state: 'durable' }] }; }, keep]]) {
    const f = fixture(), looks = [];
    const navigation = new TopicNavigation({ registry: f.registry, topicId: 'a', navigate: (id, still) => { f.visits.push(id); looks.push(still); } });
    assert.equal(await navigation.open('b'), true, what);
    assert.deepEqual(f.visits, ['b']);
    assert.equal(typeof looks[0], 'function', `${what}: the move is handed the guard's last look`);
    assert.equal(looks[0](), true, `${what}: as the guard hands it over, it stands`);
    change(f);
    assert.throws(() => looks[0](), refusal, `${what}: once it comes, the move is refused`);
  }
  const f = fixture(), looks = [];
  const navigation = new TopicNavigation({ registry: f.registry, topicId: 'a', navigate: (id, still) => { f.visits.push(id); looks.push(still); } });
  assert.equal(await navigation.open('b'), true);
  const later = navigation.open('c');
  assert.equal(looks[0](), false, 'a newer choice takes the waiting move\'s place, which then stays without a word');
  assert.equal(await later, true); assert.equal(looks[1](), true, 'and the newer one stands');
});

function savedCardAttempt(editor) {
  const { id: draft_id, generation, revision: draft_revision } = editor.draft;
  return { dispatched: true, ticket: editor.saveTicket('saved-card'),
    envelope: { kind: 'draft.save', operation_id: 'saved-card' },
    receipt: { recorded: true, status: 'committed', kind: 'draft.save', instance_id: editor.context.instanceId,
      operation_id: 'saved-card', result: { draft_id, generation, draft_revision } } };
}

test('449 an authored opening can finish after an unmodified card draft is restored', async () => {
  const keep = /Keep this page open until your writing and selected images are safely saved/;
  const saved = { id: 'draft', generation: 'generation', body: '> saved quote', quotes: [{ message_id: 'm1' }], revision: 2 };
  const cases = [
    ['empty recovery', null, () => {}, null],
    ['saved quote recovery', saved, () => {}, null],
    ['confirmed save restored from the journal', saved, (editor, session) => { session.attempts = [savedCardAttempt(editor)]; }, null],
    ['unconfirmed save restored from the journal', saved, (editor, session) => { session.attempts = [{ ...savedCardAttempt(editor), receipt: null }]; }, keep],
    ['typing after restore', saved, editor => editor.edit({ body: 'new writing' }), keep],
    ['different local copy', saved, editor => { editor.draft.body = 'other recovered writing'; }, keep],
    ['unconfirmed writing', { body: 'unconfirmed draft' }, () => {}, keep],
    ['image selection', saved, editor => { editor.imageReservation = true; }, keep],
    ['pending submission', null, editor => { editor.submissions.push({ id: 'pending', status: 'prepared' }); }, keep],
    ['send', null, (_editor, session) => session.sends.set('s1', {}), /Wait for the send to finish/],
  ];
  for (const [label, draft, change, refusal] of cases) {
    const f = fixture(), checking = deferred(), release = deferred();
    const target = { kind: 'topic', id: 'b' };
    const navigation = new TopicNavigation({ registry: f.registry, topicId: 'a',
      navigateTarget: async (destination, still, _title, _started, confirm) => {
        assert.equal(still(), true, label);
        await confirm.confirm();
        if (!still()) return false;
        f.visits.push(destination);
        return true;
      } });
    const leaving = navigation.openTarget(target, 'Next topic', {
      confirm: () => { checking.resolve(); return release.promise; },
    });
    await checking.promise;
    const editor = new Editor({ instanceId: 'i1', actor: 'a1', kind: 'reply', sourceRef: { kind: 'message', id: 'm1' }, topicId: 'a' }, draft);
    editor.recoveryServerDraft = structuredClone(draft);
    const session = owner(editor);
    f.registry.sessions.set(editor.key, session);
    change(editor, session);
    release.resolve();
    if (refusal) {
      await assert.rejects(leaving, refusal, label);
      assert.deepEqual(f.visits, [], label);
    } else {
      assert.equal(await leaving, true, label);
      assert.deepEqual(f.visits, [target], label);
    }
  }
});

test('newer topic choice wins, current topic does nothing, and clean editors need no receipt', async () => {
  const f = fixture(); for (const e of f.editors) e.ackVersion = e.localVersion;
  f.registry.flush = async () => { throw Error('Clean writing must not be saved again'); };
  assert.equal(await f.navigation.open('a'), false); assert.deepEqual(f.kept, []);
  const gate = deferred(); f.registry.keepLocal = async p => { f.kept.push(p); await gate.promise; };
  const first = f.navigation.open('b'), second = f.navigation.open('c'); gate.resolve();
  assert.equal(await first, false); assert.equal(await second, true); assert.deepEqual(f.visits, ['c']);
});

test('a current-topic choice cancels an older pending departure', async () => {
  const f = fixture(), gate = deferred();
  f.registry.keepLocal = async () => gate.promise;
  const first = f.navigation.open('b'); await Promise.resolve();
  assert.equal(await f.navigation.open('a'), false); gate.resolve();
  assert.equal(await first, false); assert.deepEqual(f.visits, []);
});

test('durable but unpublished selected images keep active writing here even without dirty text', async () => {
  const f = fixture(); for (const e of f.editors) e.ackVersion = e.localVersion;
  const editor = f.editors[0]; editor.clientCycleId = 'cycle'; editor.draft = { attachments: [] };
  editor.uploadState = { entries: [{ selected: true, owner: { kind: 'cycle', id: 'cycle' }, bytes_state: 'durable' }] };
  await assert.rejects(f.navigation.open('b'), /image|saved/i); assert.deepEqual(f.visits, []);
  assert.ok(f.kept.includes(f.registry.inline));
});

test('canonical attachments, removed selections and prior-submission images allow leaving', async () => {
  const f = fixture(); for (const e of f.editors) e.ackVersion = e.localVersion;
  const editor = f.editors[0]; editor.clientCycleId = 'cycle'; editor.draft = { attachments: [{ id: 'ready' }] };
  editor.uploadState = { entries: [
    { selected: true, owner: { kind: 'cycle', id: 'cycle' }, ready_descriptor: { media_id: 'ready' }, association: { cycle_id: 'cycle', media_id: 'ready' } },
    { selected: false, owner: { kind: 'cycle', id: 'cycle' }, bytes_state: 'durable' },
    { selected: true, owner: { kind: 'submission', id: 'old' }, bytes_state: 'durable' },
  ] };
  assert.equal(await f.navigation.open('b'), true); assert.deepEqual(f.visits, ['b']);
});

// Item 548, review B4: an image the draft names and Theseus already holds (a reply set aside put it back, or the
// draft came from another page) is retained from the draft; while this page is still checking it, leaving loses
// nothing, so it holds no press. One the draft no longer names, and a chosen file not yet published, still hold.
test('an image retained from the draft lets the page leave while it is still being checked; one the draft does not name holds', async () => {
  const leave = async (entry, attachments) => {
    const f = fixture(); for (const e of f.editors) e.ackVersion = e.localVersion;
    const editor = f.editors[1]; editor.clientCycleId = 'cycle'; editor.draft = { attachments };
    editor.uploadState = { entries: [{ selected: true, owner: { kind: 'cycle', id: 'cycle' }, ready_descriptor: null, association: null, ...entry }] };
    const left = await f.navigation.open('b').catch(error => error.message);
    return [left, f.visits];
  };
  const retained = { origin: 'retained-ref', retained_ref: { id: 'kept' }, bytes_state: 'released' };
  assert.deepEqual(await leave(retained, [{ id: 'kept' }]), [true, ['b']], 'still being checked, it goes');
  assert.deepEqual(await leave({ ...retained, local_error: 'Retained attachment is unavailable — check or remove it' }, [{ id: 'kept' }]), [true, ['b']],
    'one this page could not check is still the draft\'s, so it goes');
  const [held, visits] = await leave(retained, [{ id: 'other' }]);
  assert.match(held, /image/); assert.deepEqual(visits, [], 'one the draft does not name holds');
  const [file, none] = await leave({ origin: 'file', bytes_state: 'durable' }, [{ id: 'kept' }]);
  assert.match(file, /image/); assert.deepEqual(none, [], 'a chosen file not yet published holds');
});

test('a new selected image during preservation prevents departure at the final boundary', async () => {
  const f = fixture(), editor = f.editors[0];
  f.registry.keepLocal = async () => {
    editor.clientCycleId = 'cycle'; editor.draft = { attachments: [] };
    editor.uploadState = { entries: [{ selected: true, owner: { kind: 'cycle', id: 'cycle' }, bytes_state: 'durable' }] };
  };
  await assert.rejects(f.navigation.open('b'), /image|saved/i); assert.deepEqual(f.visits, []);
});

test('a saved version still needs a committed receipt, while an already reconciled null save is allowed', async () => {
  for (const receipt of [{ recorded: true, status: 'rejected' }, { recorded: false, status: 'committed' }, null]) {
    const f = fixture(); f.registry.flush = async e => { e.ackVersion = e.localVersion; return receipt; };
    if (receipt === null) { assert.equal(await f.navigation.open('b'), true); assert.deepEqual(f.visits, ['b']); }
    else { await assert.rejects(f.navigation.open('b'), /saved/i); assert.deepEqual(f.visits, []); }
  }
});

test('failed local preservation stays even after canonical acknowledgement', async () => {
  const f = fixture(); f.registry.keepLocal = async () => { throw Error('Storage unavailable'); };
  await assert.rejects(f.navigation.open('b'), /Keep this page open/); assert.deepEqual(f.visits, []);
});

const pendingItem = (id='pending') => ({ id, status:'preparing', prepareOperationId:id+'-prepare', sendOperationId:id+'-send', detached:false });
test('active sends and a send started during preservation block departure', async () => {
  for (const late of [false,true]) {
    const f=fixture(), session=f.registry.sessions.get('inline');
    const start=()=>session.sends.set('active',Promise.resolve());
    if(late) f.registry.keepLocal=async()=>start(); else start();
    await assert.rejects(f.navigation.open('b','Design'),/send/i);assert.deepEqual(f.visits,[]);
  }
});
test('closed registered editors are flushed and preserved too', async () => {
  const f=fixture();f.registry.current=null;
  assert.equal(await f.navigation.open('b'),true);
  assert.deepEqual(f.saved.sort(),['inline','note','reply']);
  assert.ok(f.keptEditors.includes(f.editors[1]) && f.keptEditors.includes(f.editors[2]));
});
test('new registered session during preservation invalidates departure', async () => {
  const f=fixture();f.registry.keepLocal=async()=>f.registry.sessions.set('new',owner({key:'new',submissions:[],localVersion:0,context:{kind:'note'}}));
  await assert.rejects(f.navigation.open('b'));assert.deepEqual(f.visits,[]);
});
// Item 547: a reply whose send is not confirmed holds no move. Leaving goes at
// the first choice, keeps the writing on this device first, and sends nothing.
test('a settled unconfirmed send holds no move: the first choice leaves, its writing kept here first, nothing replayed', async () => {
  const f=fixture(),item=pendingItem();f.editors[0].submissions.push(item);
  assert.equal(f.registry.doubt(f.editors[0]).count,1);
  assert.equal(await f.navigation.open('b','Design'),true);assert.deepEqual(f.visits,['b']);
  assert.ok(f.keptEditors.includes(f.editors[0]),'kept on this device before the page went');
  assert.deepEqual([f.editors[0].submissions.length,item.status],[1,'preparing'],'nothing sent again, nothing discarded');
});
// Retained submissions never hold a move.
test('confirmed, refused and detached replies all leave at the first choice', async () => {
  for(const [item,count] of [[{...pendingItem(),status:'confirmed'},0],[{...pendingItem(),status:'refused'},1],[{...pendingItem(),detached:true},1]]) {
    const f=fixture();f.editors[0].submissions.push(item);
    assert.equal(f.registry.doubt(f.editors[0]).count,count);
    assert.equal(await f.navigation.open('b'),true);assert.deepEqual(f.visits,['b']);
  }
});
test('a reply in doubt never lets a move past a required unavailable draft save', async () => {
  const f=fixture();f.editors[0].submissions.push(pendingItem());
  f.editors[0].localVersion++;f.editors[0].unavailable=true;f.registry.flush=async()=>null;
  await assert.rejects(f.navigation.open('b'),/saved/i);assert.deepEqual(f.visits,[]);
  await assert.rejects(f.navigation.open('b'),/saved/i,'nor at a second choice');assert.deepEqual(f.visits,[]);
});


test('a new Notebook page opens its empty card editor through an exact cards route', () => {
  const route = {kind:'cards', id:'n-first', write:'new'};
  assert.equal(routeHref(route), '?cards=n-first&write=new');
  assert.deepEqual(parseRoute(new URL('https://example.test/?cards=n-first&write=new')), route);
  assert.throws(() => parseRoute(new URL('https://example.test/?cards=n-first&write=anything')), /incomplete|ambiguous/);
});

// Item 613: a topic's unread count opens the topic at its oldest unread message: its own address, alone.
test('a topic opened at its oldest unread message has an address of its own, and it names no message or page beside it', () => {
  const route = { kind: 'topic', id: 't-kitchen', at: 'unread' };
  assert.equal(routeHref(route), '?topic=t-kitchen&at=unread');
  assert.deepEqual(parseRoute(new URL('https://example.test/?topic=t-kitchen&at=unread')), route);
  assert.deepEqual(topicTarget('t-kitchen', null, 'unread'), route);
  assert.deepEqual(topicTarget('t-kitchen'), { kind: 'topic', id: 't-kitchen' }, 'a topic named alone opens as it always has');
  for (const address of ['?topic=t-kitchen&at=newest', '?topic=t-kitchen&at=unread&message=m-1', '?topic=t-kitchen&at=unread&page=n-1'])
    assert.throws(() => parseRoute(new URL('https://example.test/' + address)), /incomplete|ambiguous/, address);
  assert.throws(() => routeHref({ kind: 'topic', id: 't-kitchen', at: 'unread', message: 'm-1' }), /incomplete|ambiguous/);
});

test('Team links can request the latest message without naming a cached message or page', () => {
  const route = { kind: 'topic', id: 't-kitchen', at: 'latest' };
  assert.deepEqual(topicTarget('t-kitchen', null, 'latest'), route);
  assert.equal(routeHref(route), '?topic=t-kitchen&at=latest');
  assert.deepEqual(parseRoute(new URL('https://example.test/' + routeHref(route))), route);
  assert.throws(() => routeHref({ ...route, message: 'm-1' }), /incomplete|ambiguous/);
  assert.throws(() => routeHref({ ...route, page: 'n-1' }), /incomplete|ambiguous/);
});

test('Notebook writing links name Text or Cards without changing the page identity',()=>{
  for(const view of ['text','cards']){
    const route={kind:'cards',id:'n-notes',view};
    assert.equal(routeHref(route),'?cards=n-notes&view='+view);
    assert.deepEqual(parseRoute(new URL('https://example.test/'+routeHref(route))),route);
  }
  assert.throws(()=>parseRoute(new URL('https://example.test/?cards=n-notes&view=unknown')),/incomplete|ambiguous/);
});

// A draft Notebook page wears a light "draft" after its title wherever it is listed, with the mark's tooltip; a page
// not marked wears none (item 391; docs/notebook-pages.md, "A draft page").
test('a draft page is marked in a listing and a page not marked is not', async () => {
  const { paintChanged, DRAFT_TIP } = await import('../web/topic-navigation.mjs');
  const previous = globalThis.document;
  class Node { constructor() { this.children = []; } append(...nodes) { this.children.push(...nodes); } get lastChild() { return this.children.at(-1) ?? null; } }
  globalThis.document = { createElement: () => new Node() };
  try {
    const marked = new Node(), plain = new Node();
    paintChanged(marked, { revision: 2, read_revision: 2, draft: true });
    paintChanged(plain, { revision: 2, read_revision: 2, draft: false });
    assert.deepEqual(marked.children.map(n => [n.className, n.textContent, n.title]), [['draft-mark', 'draft', undefined]]);
    assert.match(DRAFT_TIP, /agents do not read this page until the mark is cleared/);
    assert.deepEqual(plain.children, []);
  } finally { globalThis.document = previous; }
});


test('item 641 the current topic and a page cursor keep their positions when activity changes', () => {
  const a = { ...topic('a'), list_position: 10, activity_ms: 1 };
  const b = { ...topic('b'), list_position: 20, activity_ms: 2 };
  const pages = new TopicPages('i1', 'w1', a);
  pages.accept({ instance_id: 'i1', items: [b], next_cursor: topicPosition(b) });
  const cursor = pages.next;
  pages.current = { ...a, activity_ms: 1000 };
  assert.deepEqual(pages.items.map(item => item.id), ['b', 'a'], 'the open topic never jumps on a live topic read');
  assert.equal(topicPosition(pages.current), topicPosition(a), 'activity cannot move a cursor');
  pages.accept({ instance_id: 'i1', items: [{ ...a, activity_ms: 1000 }], next_cursor: null }, cursor);
  assert.deepEqual(pages.items.map(item => item.id), ['b', 'a'], 'More lists the same topics once');
});

test('Done pages use completion time for receipt placement, page validation and cursors', () => {
  const closed = (id, state_ms) => ({ ...topic(id), state: 'done', state_ms });
  const done = new TopicPages('i1', 'w1', null, 'done');
  const time = 1750000000000;
  assert.equal(topicPosition(closed('z', time)), '1:1750000000000:z');
  done.accept(answer([closed('z', time), closed('a', time)], '1:1750000000000:a'));
  done.accept(answer([closed('b', time - 1), closed('d', null)], '1:0:d'), done.next);
  done.accept(answer([closed('c', undefined)]), done.next);
  assert.equal(done.last(), '1:0:c');
  assert.equal(topicPosition(closed('x', Number.MAX_SAFE_INTEGER + 1)), '1:0:x');
  assert.deepEqual(done.items.map(row => row.id), ['z', 'a', 'b', 'd', 'c']);
  assert.throws(() => done.accept(answer([closed('a', time - 1), closed('z', time)])));
  assert.throws(() => done.accept(answer([closed('z', time)], '1:878:z')));
  const reopened = { ...closed('z', null), state: 'active' };
  done.current = reopened;
  assert.deepEqual(done.items.map(row => row.id), ['a', 'b', 'd', 'c']);
  assert.equal(topicPosition(reopened), topicPosition(topic('z')));
  const archived = new TopicPages('i1', 'w1', null, 'archived');
  const older = { ...closed('z', time), archived: true }, newer = { ...closed('a', 1), archived: true };
  archived.accept(answer([newer, older]));
  assert.equal(archived.last(), '1:878:z');
});

function switching() {
  const f = fixture(), kept = [];
  f.registry.journal = { keepForTopicSwitch: () => kept.push('return') };
  f.registry.hasUnprotectedLocalWriting = false;
  return { ...f, returned: kept };
}

test('1753 a topic read can start after the local keep while the remote save is still pending', async () => {
  const f = switching(), remote = deferred(), local = deferred();
  f.registry.flush = () => remote.promise;
  f.registry.keepEditorsLocal = async editors => {
    assert.deepEqual(editors, f.editors);
    await local.promise;
  };
  const move = f.navigation.open('b');
  await Promise.resolve();
  assert.deepEqual(f.visits, []);
  local.resolve();
  try {
    const firstTurn = await Promise.race([move, new Promise(resolve => setImmediate(() => resolve('still waiting')))]);
    assert.equal(firstTurn, true);
    assert.deepEqual(f.returned, ['return']);
    assert.deepEqual(f.visits, ['b']);
  } finally { remote.resolve({ recorded: true, status: 'committed' }); }
});

test('1753 a topic switch keeps the pending send identity and leaves other send guards active', async () => {
  const f = switching(), item = { ...pendingItem('one'), topicId: 'a' };
  f.editors[0].context.topicId = 'a';
  for (const e of f.editors) e.ackVersion = e.localVersion;
  f.editors[0].submissions.push(item);
  f.registry.sessions.get('inline').sends.set(item.id, Promise.resolve());
  f.registry.hasUnprotectedWriting = true;
  assert.equal(await f.navigation.open('b'), true);
  assert.deepEqual(f.visits, ['b']);
  assert.deepEqual(f.saved, []);
  assert.ok(f.keptEditors.includes(f.editors[0]));
  assert.deepEqual(f.returned, ['return']);
  assert.equal(item.sendOperationId, 'one-send');
  await assert.rejects(f.navigation.openTarget({ kind: 'root' }), /send/);
  assert.deepEqual(f.visits, ['b']);
});

test('1753 storage failure, fresh typing and changed image safety stop a locally kept departure', async () => {
  for (const fault of ['device', 'hint', 'typing', 'image']) {
    const f = switching();
    f.registry.flush = async () => null;
    if (fault === 'hint') f.registry.journal.keepForTopicSwitch = () => { throw Error('disabled'); };
    f.registry.keepEditorsLocal = async () => {
      if (fault === 'device') throw Error('quota');
      if (fault === 'typing') f.editors[0].localVersion++;
      if (fault === 'image') f.registry.hasUnprotectedLocalWriting = true;
    };
    await assert.rejects(f.navigation.open('b'), fault === 'device' ? /Free space/ :
      fault === 'hint' ? /Allow storage/ : /Keep this page open|Writing changed/);
    assert.deepEqual(f.visits, []);
  }
});

test('1753 a switch cannot release an untracked send, a different topic or an unresolved local conflict', async () => {
  for (const fault of ['missing', 'topic', 'correction', 'unavailable', 'authorityRecovery', 'conflict']) {
    const f = switching(), editor = f.editors[0];
    f.registry.flush = async () => null;
    editor.context.topicId = 'a';
    if (['missing', 'topic', 'correction'].includes(fault)) {
      const item = { ...pendingItem('one'), topicId: fault === 'topic' ? 'b' : 'a' };
      if (fault === 'missing') delete item.sendOperationId;
      editor.submissions.push(item);
      f.registry.sessions.get('inline').sends.set(fault === 'correction' ? Symbol() : item.id, Promise.resolve());
    } else editor[fault] = true;
    await assert.rejects(f.navigation.open('b'), /Keep this page open|Wait for the send/);
    assert.deepEqual(f.visits, []);
  }
});

test('1753 Back then a topic link avoids rewriting a restored card only when its save is confirmed and unchanged', async () => {
  for (const [label, change] of [
    ['confirmed', null],
    ['new writing', editor => editor.edit({ body: 'typing again' })],
    ['different server copy', editor => { editor.recoveryServerDraft.body = 'other'; }],
    ['missing receipt', (_, entry) => { entry.receipt = null; }],
    ['different operation', (_, entry) => { entry.receipt.operation_id = 'unrelated'; }],
    ['not dispatched', (_, entry) => { entry.dispatched = false; }],
    ['different instance', (_, entry) => { entry.receipt.instance_id = 'other'; }],
    ['future receipt', (_, entry) => { entry.receipt.result.draft_revision++; }],
    ['different generation', (_, entry) => { entry.receipt.result.generation = 'other'; }],
    ['rejected save', (_, entry) => { entry.receipt.status = 'rejected'; }],
    ['send attempt', (_, entry) => { entry.envelope.kind = 'message.send'; }],
    ['detached', (_, entry) => { entry.detached = true; }],
    ['journal error', editor => { editor.journalError = 'storage'; }],
    ['has submission', editor => { editor.submissions.push({ id: 'sending', status: 'prepared' }); }],
    ['conflict', editor => { editor.conflict = {}; }],
  ]) {
    const f = switching(), draft = { id: 'draft', generation: 'generation', body: 'saved', revision: 1 };
    const editor = new Editor({ instanceId: 'i1', actor: 'a1', kind: 'reply', sourceRef: { kind: 'message', id: 'm1' }, topicId: 'a' }, draft);
    editor.recoveryServerDraft = structuredClone(draft);
    const attempt = savedCardAttempt(editor);
    f.registry.sessions.set(editor.key, { ...owner(editor), attempts: [attempt] });
    change?.(editor, attempt);
    const writes = [];
    for (const session of f.registry.sessions.values()) session.attempts ??= [];
    f.registry.sessionFor = e => f.registry.sessions.get(e.key);
    f.registry.persistLocal = async e => { writes.push(e); };
    f.registry.keepEditorsLocal = EditorRegistry.prototype.keepEditorsLocal;
    let recheck;
    f.navigation.navigateTarget = async (_target, still) => { recheck = still; return true; };
    assert.equal(await f.navigation.openTarget({ kind: 'topic', id: 'b' }, 'Next', { confirm: async () => true }), true, label);
    if (!change) {
      assert.equal(recheck(), true);
      editor.conflict = {};
      assert.throws(recheck, /Keep this page open/, 'a conflict appeared before the move');
    }
    assert.equal(writes.includes(editor), !!change, label);
    assert.ok(f.editors.every(e => writes.includes(e)), label);
    assert.equal(f.registry.sessionFor(editor).attempts[0], attempt, 'retain the original record');
  }
});

test('1856 only the missing send identity refuses the switch with the send-specific reason', async () => {
  const f = switching(), item = { ...pendingItem('sending'), topicId: 'a' };
  f.editors[0].context.topicId = 'a';
  for (const e of f.editors) e.ackVersion = e.localVersion;
  f.editors[0].submissions.push(item);
  f.registry.sessions.get('inline').sends.set(item.id, Promise.resolve());
  const id = item.sendOperationId;
  item.sendOperationId = null;
  await assert.rejects(f.navigation.open('b'), error => error.pendingSend === true);
  assert.deepEqual(f.visits, []);
  item.sendOperationId = id;
  assert.equal(await f.navigation.open('b'), true);
  assert.deepEqual(f.visits, ['b']);
});
