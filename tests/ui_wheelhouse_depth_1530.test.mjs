import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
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

async function mounted({ outcome = false, viewer = 'reader', id = 'trail', pause, empty = false, writer = 'r' } = {}) {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const calls = [], opened = [];
  const summary = new TopicWheelhouse({
    ...(outcome ? { workspaceId: id } : { topicId: id }), viewer,
    bootstrap: { instance_id: 'fixture', actor: viewer, authority }, authority: () => authority,
    current: feed => feed, hold: paint => paint(), open: root => opened.push(root), openDestination: route => opened.push(route),
    feedRows: async () => { calls.push('dock'); return { items: [], total: 14, more: 2 }; },
    context: () => ({ topic: { id, work: { observed: true, by: 'r', seen_ms: 86000000 } },
      title: 'Trail maps', participants: [{ actor_id: 'r', active: true, enabled: true }], nameOf: () => 'Lee', pill: () => '' }),
    read: async (name, args) => {
      calls.push(name);
      if (name === 'releases') { await pause?.(); return { items: [] }; }
      if (name === 'workspace_topics') return { items: [{ id: 'east', kind: 'topic', workspace_id: id, title: 'East ridge' }] };
      return { ...args, asks: [], heartbeat: { cadence: 'hand', can_change: true, writer_id: writer },
        pulse: empty ? null : { writer_id: 'r', written_ms: Date.now(), headline: 'Trail work', moves: [{ ...(outcome ? { topic_id: 'east' } : {}), root_id: 'map', words: 'Surveyed' }] },
        course: [{ ...(outcome ? { topic_id: 'east' } : {}), title: 'Survey', next: 'Publish', root_id: 'map' }],
        activity: { start_ms: 0, end_ms: 86400000, buckets: Array(24).fill(0), dossier_births_ms: [] } };
    },
  });
  summary.showFeed(host);
  await turn();
  const toggle = async () => {
    const button = host.querySelector('.wh-depth');
    assert.ok(button, host.text);
    button.focus();
    button.onclick();
    await turn();
  };
  return { doc, host, calls, summary, toggle, opened };
}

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
