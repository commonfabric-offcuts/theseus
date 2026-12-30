import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { returnIntent } from '../web/pane-keys.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
function environment(t) {
  const values = new Map();
  for (const [name, value] of Object.entries({
    localStorage: { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) },
    IntersectionObserver: class { observe() {} disconnect() {} },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, name, prior) : delete globalThis[name]);
  }
  return values;
}

async function mounted({ feed = true, outcome = false, asks = [], step, offline = false, opening = false,
  viewer = 'reader', id = 'trail', pause, empty = false, writer = 'r' } = {}) {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => {
    const node = Object.assign(make(tag), { ownerDocument: doc });
    return Object.defineProperty(node, 'childNodes', { get() { return this.children; } });
  };
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  if (!feed && !outcome) {
    const heading = doc.createElement('h2');
    host.append(heading);
    host.childNodes = [heading];
    host.firstChild = heading;
    const messages = doc.byId('messages');
    messages.append(host);
    host.after = card => messages.append(card);
  }
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const calls = [], opened = [];
  const summary = new TopicWheelhouse({
    ...(outcome ? { workspaceId: id } : { topicId: id }), viewer,
    bootstrap: { instance_id: 'fixture', actor: viewer, authority }, authority: () => authority,
    current: inFeed => inFeed === feed, hold: paint => paint(), open: root => opened.push(root), openDestination: route => opened.push(route),
    feedRows: async () => { calls.push('dock'); return { items: [], total: 14, more: 2 }; },
    context: () => ({ topic: { id, work: { observed: true, by: 'r', seen_ms: 86000000 } },
      title: 'Trail maps', participants: [{ actor_id: 'r', active: true, enabled: true }], nameOf: () => 'Lee', pill: () => '' }),
    read: async (name, args) => {
      calls.push(name);
      if (offline) { offline = false; throw Error('Offline'); }
      if (name === 'releases') { await pause?.(); return { items: [] }; }
      if (name === 'workspace_topics') return { items: [{ id: 'east', kind: 'topic', workspace_id: id, title: 'East ridge' }] };
      return { ...args, asks, heartbeat: { cadence: 'hand', can_change: true, writer_id: writer },
        pulse: empty ? null : { writer_id: 'r', written_ms: Date.now(), headline: 'Trail work', moves: [{ ...(outcome ? { topic_id: 'east' } : {}), root_id: 'map', words: 'Surveyed' }] },
        course: [{ ...(outcome ? { topic_id: 'east' } : {}), title: 'Survey', next: 'Publish', root_id: 'map', ...step }],
        activity: { start_ms: 0, end_ms: 86400000, buckets: Array(24).fill(0), dossier_births_ms: [] } };
    },
  });
  if (feed) summary.showFeed(host);
  else summary.show(host, host, { opening });
  await turn();
  const toggle = async () => {
    const button = summary.card.querySelector('.wh-depth');
    assert.ok(button, host.text);
    button.focus();
    button.onclick();
    await turn();
  };
  return { doc, host, calls, summary, toggle, opened };
}

test('rich topic and Conversation headers contain only available controls, even before the first summary', async t => {
  environment(t);
  for (const outcome of [false, true]) for (const empty of [false, true]) {
    const { summary, toggle } = await mounted({ outcome, empty, id: [outcome, empty].join('-') });
    if (!outcome) {
      assert.equal(summary.card.getAttribute('aria-label'), 'Topic summary');
      assert.ok(summary.card.querySelector(empty ? '.wh-first' : '.wh-summary'));
      await toggle();
    }
    const header = () => summary.card.querySelector('.wh-top');
    const controls = () => header().children.map(child => child.dataset.whFocus);
    assert.equal(summary.card.getAttribute('aria-label'), 'Wheelhouse');
    assert.deepEqual(controls(), ['heartbeat', 'update', 'depth']);
    const context = summary.options.context;
    summary.options.context = () => ({ ...context(), readOnly: true });
    summary.refresh();
    await turn();
    assert.deepEqual(controls(), ['depth']);
    assert.equal(header().querySelector('.wh-depth').text, 'Lighter ‹');
    // A fixed-depth reader has no header controls at all.
    summary.visit.canChangeDepth = false;
    summary.refresh();
    await turn();
    assert.equal(header(), null);
    assert.equal(summary.card.getAttribute('aria-label'), 'Wheelhouse');
    assert.ok(summary.card.querySelector(empty ? '.wh-empty' : '.wh-headline'));
  }
});

test('topic Feed expands with topic-only Course, Log, worker and bounded open count, then folds in place', async t => {
  environment(t);
  const { doc, host, calls, toggle, opened } = await mounted();
  assert.deepEqual(calls, ['topic_pulse', 'dock']);
  assert.equal(host.querySelector('.wh-depth')?.getAttribute('aria-expanded'), 'false');
  await toggle();
  assert.equal(host.childElementCount, 1);
  assert.equal(doc.activeElement, host.querySelector('.wh-depth'));
  assert.equal(doc.activeElement.getAttribute('aria-expanded'), 'true');
  assert.equal(host.querySelector('.wh-open-count').text, ' · 16 open dossiers');
  assert.match(host.querySelector('.wh-people').text, /At work/);
  for (const key of ['.wh-step', '.wh-move']) {
    const row = host.querySelector(key);
    assert.match(row.href, /topic=trail.*message=map/);
    row.onclick({ button: 0, preventDefault() {} });
  }
  assert.deepEqual(opened, ['map', 'map']);
  assert.equal(host.querySelector('.wh-dossiers'), null);
  assert.ok(!calls.includes('workspace_topics'));
  assert.ok((await mounted()).host.querySelector('.wh-chart'));
  for (const opts of [{ viewer: 'other' }, { id: 'other' }]) assert.ok((await mounted(opts)).host.querySelector('.wh-topic'));
  await toggle();
  assert.equal(doc.activeElement, host.querySelector('.wh-depth'));
  assert.ok(host.querySelector('.wh-moving'));
  assert.ok((await mounted()).host.querySelector('.wh-topic'));
});

for (const outcome of [false, true]) test(`Course in the ${outcome ? 'outcome' : 'topic'} keeps a formatted Ask inside one dossier link`, async t => {
  environment(t);
  const step = { source: 'wait', waits_on: outcome ? 'reader' : 'r',
    next: 'Use [the map](https://example.test/map) for **visitors** or `raw_*_data`?' };
  const { host, calls, toggle, opened } = await mounted({ outcome, step });
  if (!outcome) await toggle();
  const row = host.querySelector('.wh-step-wait');
  assert.equal(row.tagName, 'A');
  assert.equal(row.text, `Survey · waits on ${outcome ? 'you' : 'Lee'}: Use the map for visitors or raw_*_data?`);
  assert.equal(row.querySelector('a'), null);
  assert.match(row.href, outcome ? /topic=east.*message=map/ : /topic=trail.*message=map/);
  row.onclick({ button: 0, preventDefault() {} });
  assert.deepEqual(opened, [outcome ? { kind: 'topic', id: 'east', message: 'map' } : 'map']);
  assert.deepEqual(calls, outcome ? ['outcome_pulse', 'workspace_topics', 'releases']
    : ['topic_pulse', 'dock', 'topic_pulse', 'releases', 'dock']);
});

test('depth changes preserve the scroll position at paint even if replacing the focused card scrolls', async t => {
  environment(t);
  const { doc, host, toggle } = await mounted({ outcome: true });
  const restored = [];
  doc.defaultView = { scrollY: 89, scrollTo({ top, behavior }) {
    assert.equal(behavior, 'instant');
    restored.push(top);
    this.scrollY = top;
  } };
  const paint = host.replaceChildren.bind(host);
  host.replaceChildren = card => {
    paint(card);
    doc.defaultView.scrollY -= 48;
  };
  await toggle();
  doc.defaultView.scrollY = 130;
  await toggle();
  assert.deepEqual(restored, [89, 130]);
  assert.equal(doc.activeElement, host.querySelector('.wh-depth'));
});

test('Conversation uses the outcome scope in both depths, never the Conversation Dock or topic pulse', async t => {
  environment(t);
  const { host, calls, toggle } = await mounted({ outcome: true });
  assert.equal(host.querySelector('.wh-depth')?.text, 'Lighter ‹');
  assert.ok(host.querySelector('.wh-map'));
  await toggle();
  assert.ok(host.querySelector('.wh-topic'));
  assert.equal(host.querySelector('.wh-moving'), null);
  assert.deepEqual(calls, ['outcome_pulse', 'workspace_topics', 'releases', 'outcome_pulse']);
  assert.ok((await mounted({ outcome: true })).host.querySelector('.wh-topic'));
  assert.ok((await mounted({ outcome: true, viewer: 'other' })).host.querySelector('.wh-map'));
  await toggle();
  assert.ok(host.querySelector('.wh-map'));
});

test('empty topic can expand before its first summary and can return to All clear', async t => {
  environment(t);
  const { host, toggle } = await mounted({ empty: true });
  assert.match(host.text, /Start.*By hand.*Dive deeper/);
  await toggle();
  assert.equal(host.querySelector('.wh-empty').text, 'Press ↻ for a first summary.');
  await toggle();
  assert.match(host.text, /All clear/);
});

test('a folded outcome with no headline names the Start action', async t => {
  environment(t);
  const { host, toggle } = await mounted({ outcome: true, empty: true });
  await toggle();
  assert.match(host.text, /No summary of this outcome yet/);
  const update = host.querySelector('.wh-update');
  assert.match(update.text, /Start/);
  assert.equal(update.getAttribute('aria-label'), 'Start summary');
});

test('a folded outcome without a writer keeps schedule and depth but has no Start action', async t => {
  environment(t);
  const { host, toggle } = await mounted({ outcome: true, empty: true, writer: null });
  await toggle();
  assert.match(host.text, /No writer available/);
  assert.equal(host.querySelector('.wh-update'), null);
  assert.ok(host.querySelector('.wh-heartbeat'));
  assert.equal(host.querySelector('.wh-depth').getAttribute('aria-expanded'), 'false');
});

test('a rich topic can wait for its dossier count without losing the card', async t => {
  environment(t);
  const { host, summary, toggle } = await mounted();
  summary.options.feedRows = async () => null;
  await toggle();
  const count = host.querySelector('.wh-open-count');
  assert.ok(count, host.text);
  assert.equal(count.text, '');
  summary.updateMap({ total: 2, more: 1 });
  summary.updateMap(null);
  assert.equal(count.text, ' · 3 open dossiers');
});

test('a superseded expansion cannot repaint the old host or remember an unseen card', async t => {
  const values = environment(t);
  let finish;
  const { summary, host, toggle } = await mounted({ pause: () => new Promise(resolve => { finish = resolve; }) });
  await toggle();
  summary.clear();
  finish();
  await turn();
  assert.equal(host.childElementCount, 0);
  assert.equal(values.size, 0);
});

test('a withheld outcome Ask keeps its topic link without fetching or linking the question', async t => {
  environment(t);
  const asks = [{ actor_id: 'reader', topic_id: 'east', message_id: 'private', root_id: 'q', withheld: true, by: 'r' }];
  const { host, calls, opened } = await mounted({ outcome: true, asks });
  const row = host.querySelector('.wh-wait');
  assert.match(row.text, /Question unavailable/);
  assert.match(row.text, /East ridge · asked by Lee/);
  assert.equal(calls.includes('topic_messages'), false);
  assert.equal(row.querySelector('.wh-ask'), null);
  assert.equal(row.querySelector('.wh-open'), null);
  const topic = row.querySelector('.wh-topic-link');
  assert.equal(topic.href, '?topic=east');
  topic.onclick({ button: 0, preventDefault() {} });
  assert.deepEqual(opened, [{ kind: 'topic', id: 'east' }]);
});

test('One-Dossier and Feed share topic depth and keep questions in both cards', async t => {
  environment(t);
  const asks = [{ actor_id: 'reader', message_id: 'trail-question', root_id: 'q', withheld: true }];
  const { doc, host, summary, toggle } = await mounted({ feed: false, asks });
  const heading = host.firstChild;
  const page = doc.byId('messages');
  assert.ok(summary.card.querySelector('.wh-waits'));
  assert.equal(summary.card.querySelector('.wh-depth')?.text, 'Dive deeper ›');
  await toggle();
  assert.deepEqual(page.children, [host, summary.card]);
  assert.ok(host.contains(heading));
  assert.equal(doc.activeElement, summary.card.querySelector('.wh-depth'));
  assert.equal(doc.activeElement.text, 'Lighter ‹');
  for (const selector of ['.wh-step', '.wh-move', '.wh-people']) assert.ok(summary.card.querySelector(selector));
  assert.equal(summary.card.querySelectorAll('.wh-wait').length, 1);
  const feed = await mounted({ asks });
  assert.equal(feed.summary.card.querySelector('.wh-depth').text, 'Lighter ‹');
  assert.ok(feed.summary.card.querySelector('.wh-waits'));
  await feed.toggle();
  assert.ok((await mounted({ feed: false })).summary.card.classList.contains('wh-topic'));
  await toggle();
  assert.deepEqual(page.children, [host, summary.card]);
  assert.ok(host.contains(heading));
  assert.equal(doc.activeElement.text, 'Dive deeper ›');
});

test('the first topic summary is not a prerequisite for rich questions on either landing', async t => {
  const values = environment(t);
  for (const feed of [false, true]) {
    values.clear();
    const asks = [{ actor_id: 'reader', message_id: 'trail-question', root_id: 'q', withheld: true }];
    const { summary, toggle, calls } = await mounted({ feed, empty: true, asks });
    await toggle();
    assert.ok(summary.card.querySelector('.wh-empty'));
    assert.equal(summary.card.querySelectorAll('.wh-wait').length, 1);
    assert.ok(!calls.includes('releases'));
  }
});

test('a landing restores the depth control position even if the opener lost focus to the body', async t => {
  environment(t);
  let release;
  const { doc, summary, toggle } = await mounted({ feed: false, pause: () => new Promise(resolve => { release = resolve; }) });
  const moves = [];
  doc.defaultView = { scrollY: 95, scrollBy: target => moves.push(target) };
  doc.body = doc.byId('body');
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { getBoundingClientRect: () => ({ top: 185, height: 36 }) });
  summary.card.querySelector('.wh-depth').getBoundingClientRect = () => ({ top: 135, height: 28 });
  await toggle();
  doc.body.focus();
  release();
  await turn();
  assert.deepEqual(moves, [{ top: 54, behavior: 'instant' }]);
  assert.equal(doc.activeElement, summary.card.querySelector('.wh-depth'));
});

test('standalone Outcome ignores a folded Conversation preference and has no depth control', async t => {
  environment(t);
  await (await mounted({ outcome: true })).toggle();
  const { host } = await mounted({ feed: false, outcome: true });
  assert.ok(host.querySelector('.wh-map'));
  assert.equal(host.querySelector('.wh-depth'), null);
});

test('a failed depth switch keeps the displayed card and choice until an inline retry succeeds', async t => {
  const values = environment(t);
  for (const options of [{ feed: false }, { feed: true }, { outcome: true }, { feed: false, empty: true }]) {
    values.clear();
    const { doc, summary, toggle } = await mounted(options);
    const read = summary.options.read, key = summary.key + '-depth';
    for (let n = 0; n < 2; ++n) {
      const card = summary.card, choice = values.get(key);
      const expanded = card.querySelector('.wh-depth').getAttribute('aria-expanded') === 'true';
      summary.options.read = async () => { throw Error('Offline'); };
      await toggle();
      await toggle();
      assert.equal(summary.card, card);
      assert.equal(values.get(key), choice);
      assert.equal(summary.visit.rich, expanded);
      const line = card.querySelector(expanded ? '.wh-top' : '.wh-byline, .wh-first');
      const target = expanded ? options.outcome ? 'outcome summary' : 'topic summary' : 'full Wheelhouse';
      assert.equal(line.querySelector('.wh-depth').text, "Couldn't load the " + target + " · Retry");
      assert.equal(line.querySelectorAll('.wh-depth').length, 1);
      assert.equal(doc.activeElement, line.querySelector('.wh-depth'));
      summary.options.read = read;
      await toggle();
      assert.notEqual(summary.card, card);
      assert.equal(doc.activeElement, summary.card.querySelector('.wh-depth'));
      assert.equal(values.get(key), expanded ? 'light' : 'rich');
      assert.doesNotMatch(summary.card.text, /Retry/);
    }
  }
});

test('initial One-Dossier retry sits after the caught-up controls and hands focus to depth', async t => {
  const values = environment(t);
  const { doc, host, summary } = await mounted({ feed: false, offline: true });
  const retry = summary.card;
  assert.equal(retry?.tagName, 'BUTTON');
  assert.deepEqual(doc.byId('messages').children, [host, retry]);
  retry.focus();
  retry.onclick();
  await turn();
  assert.deepEqual(doc.byId('messages').children, [host, summary.card]);
  assert.ok(host.contains(host.firstChild));
  assert.equal(doc.activeElement, summary.card.querySelector('.wh-depth'));
  assert.equal(values.size, 0);
});

test('One-Dossier refresh returns focus to Show all when the focused Moving row falls below the cut', async t => {
  environment(t);
  const { summary, doc } = await mounted({ feed: false });
  const rows = Array.from({ length: 7 }, (_, i) => ({ root_id: 'r' + i, stage: 'Working', title: 'Trail ' + i }));
  summary.updateMap(rows);
  summary.card.querySelector('.wh-moving-row').focus();
  const context = summary.options.context;
  summary.options.context = () => ({ ...context(), rows: [...rows].reverse() });
  summary.refresh();
  await turn();
  assert.equal(doc.activeElement, summary.card.querySelector('.wh-show-all'));
});

test('a delayed One-Dossier expansion honors focus moved to another control', async t => {
  environment(t);
  let release;
  const { summary, doc, toggle } = await mounted({ feed: false, pause: () => new Promise(resolve => { release = resolve; }) });
  await toggle();
  const elsewhere = doc.byId('composer');
  elsewhere.focus();
  release();
  await turn();
  assert.equal(doc.activeElement, elsewhere);
  assert.equal(summary.card.querySelector('.wh-depth').getAttribute('aria-expanded'), 'true');
});

test('an ordinary failed One-Dossier refresh removes old answer controls and offers a fresh read', async t => {
  environment(t);
  const { summary, host } = await mounted({ feed: false, asks: [{ actor_id: 'reader', message_id: 'q', withheld: true }] });
  const old = summary.card;
  assert.ok(old.querySelector('.wh-waits'));
  summary.options.read = async () => { throw Error('Offline'); };
  summary.refresh();
  await turn();
  assert.equal(old.isConnected, false);
  assert.equal(summary.card.tagName, 'BUTTON');
  assert.ok(host.contains(host.firstChild));
});

test('a failed opening read gets its normal second chance when the caught-up list finishes', async t => {
  environment(t);
  const { host, summary, calls } = await mounted({ feed: false, opening: true, offline: true });
  assert.equal(summary.card.tagName, 'BUTTON');
  summary.show(host);
  await turn();
  assert.deepEqual(calls, ['topic_pulse', 'topic_pulse']);
  assert.ok(summary.card.querySelector('.wh-depth'));
});

test('Return stays on visible rich landing controls, caught-up choices and initial Retry', () => {
  for (const selector of ['#messages .wheelhouse button', '#messages .wheelhouse a[href]',
    '#messages > button[data-wh-focus]', '#messages .one-dossier-caught-up button']) {
    const target = { matches: query => query.split(', ').includes(selector), closest: () => null,
      isConnected: true, getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 0, left: 0, right: 40, bottom: 40 }) };
    const doc = { activeElement: target, querySelector: () => null,
      defaultView: { innerWidth: 390, innerHeight: 844, getComputedStyle: () => ({ opacity: 1 }) } };
    const host = { contains: () => false, querySelectorAll: () => [] };
    assert.equal(returnIntent({ key: 'Enter', target }, doc, host, undefined, false), null);
    target.isConnected = false;
    assert.deepEqual(returnIntent({ key: 'Enter', target }, doc, host, undefined, false), {});
  }
});
