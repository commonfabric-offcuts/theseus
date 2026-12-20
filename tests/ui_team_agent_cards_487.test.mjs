import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { AgentCardWaits, cardActivity, cardDuration, TeamCardViews } from '../web/team-agent-cards.js';

test('Team cards use turn times, seat-state words and a local duration', () => {
  const turn = { state: 'working', since_ms: 100 };
  assert.deepEqual(cardActivity({ kind: 'hosted', now: turn }),
    { label: 'Busy', since: 100, busy: true });
  assert.deepEqual(cardActivity({ kind: 'hosted', seat_state: 'ending', now: turn }),
    { label: 'Ending seat' });
  assert.deepEqual(cardActivity({ kind: 'person', last_recorded_act: { recorded_ms: 200 } }),
    { label: 'Last wrote', since: 200 });
  assert.equal(cardDuration(0, 81 * 60_000), '1 h 21 min');
  assert.equal(cardDuration(0, 6 * 86_400_000), '6 days');
});

test('Team card reads batch visible agents and retry no sooner than a minute', async context => {
  let now = 100_000;
  context.mock.method(Date, 'now', () => now);
  const requests = [];
  const shown = [];
  const outputReads = [];
  const views = Object.assign(Object.create(TeamCardViews.prototype), {
    workspace: 'work',
    doc: { visibilityState: 'visible' },
    visible: new Set(['one', 'two']),
    nodes: new Map([['one', 'view-one'], ['two', 'view-two'], ['offscreen', 'view-offscreen']]),
    cache: new Map(),
    outputs: { async load(ids) { outputReads.push(ids); } },
    schedule() {},
    async read(name, args) {
      requests.push({ name, args });
      if (requests.length === 2) throw Error('Transient error');
      return { items: [...args.actor_ids, 'offscreen'].map(actor_id => ({ actor_id, topics: [] })) };
    },
    paintTopics(view) { shown.push(view); },
  });
  await views.readVisible();
  assert.deepEqual(requests, [{
    name: 'workspace_team_cards', args: { workspace_id: 'work', actor_ids: ['one', 'two'], allow_missing: true },
  }]);
  assert.deepEqual(shown, ['view-one', 'view-two']);
  assert.deepEqual(outputReads, [['one', 'two']]);
  now += 59_999;
  await views.readVisible();
  assert.equal(requests.length, 1);
  now += 1;
  await views.readVisible();
  assert.equal(requests.length, 2);
  assert.equal(views.cache.get('one').value.actor_id, 'one');
  await views.readVisible();
  assert.equal(requests.length, 2);
  views.doc.visibilityState = 'hidden';
  now += 60_000;
  await views.readVisible();
  assert.equal(requests.length, 2);
  assert.deepEqual(outputReads, [['one', 'two'], ['one', 'two']]);
});

test('a changed card retains its controls and reads current hold details when pressed', () => {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    node.after = function (item) { this.parent.insertBefore(item, this.parent.children[this.parent.children.indexOf(this) + 1]); };
    return node;
  };
  const cards = Object.assign(Object.create(TeamCardViews.prototype), {
    doc, mounts: new Map(), retiring: new Map(), openSetups: new Set(), waits: { paint() {} },
  });
  const reads = [];
  const page = {
    workspace: 'one', answer: {}, buttons: new Map(), canEdit: () => false,
    color: () => 'blue', identityName: row => row.name,
    button(row, key, words, click) {
      const button = create('button');
      button.textContent = words;
      button.addEventListener('click', click);
      this.buttons.get(row.actor_id).set(key, button);
      return button;
    },
    openList(row, category) { reads.push(row.holds[category].args); },
  };
  const row = { actor_id: 'member', kind: 'person', name: 'Ada', holds: { asks: { count: 1, args: 'old' } } };
  const card = cards.render(page, row);
  const button = page.buttons.get('member').get('asks');
  const updated = { ...row, name: 'Ada Lovelace', holds: { asks: { count: 2, args: 'new' } } };
  // Agent day registers a separate sheet opener on this same page.
  const dayOpener = create('button');
  page.buttons.get('member').set('asks', dayOpener);
  page.buttons.clear();
  assert.equal(cards.render(page, updated) === card, true);
  assert.equal(page.buttons.get('member').get('asks') === button, true);
  assert.equal(button.textContent, '2 asks');
  assert.equal(card.contains(dayOpener), false);
  assert.equal(card.querySelector('.agent-card-name').textContent, 'Ada Lovelace');
  cards.render(page, { ...updated, holds: { asks: { count: 2, args: 'latest' } } });
  button.listeners.click();
  assert.deepEqual(reads, ['latest']);
  cards.render(page, { ...updated, holds: {} });
  assert.equal(page.buttons.get('member').has('asks'), false);
  assert.equal(card.contains(button), false);
  page.workspace = 'two';
  assert.equal(cards.render(page, row) === card, false);
});

test('the window card wait link follows the latest member on a count-only refresh', () => {
  const doc = miniDocument();
  const entry = { waitHost: doc.createElement('section'), waitFallback: doc.createElement('button') };
  const waits = new AgentCardWaits(doc, 'reader', () => entry);
  const first = { kind: 'preview', text: 'Review this', root_id: 'root', message_id: 'message' };
  const summary = { count: 1, first };
  const opened = [];
  const page = { waitSummary: () => summary, topicAgents: {
    openAgent: (row, options) => opened.push([row.name, options.waiting]),
  } };
  waits.paint(page, { actor_id: 'agent', name: 'Old' }, entry);
  const link = entry.waitLink;
  summary.count = 2;
  waits.paint(page, { actor_id: 'agent', name: 'Current' }, entry);
  assert.equal(link === entry.waitLink, true);
  assert.equal(link.textContent, 'All 2 ›');
  link.onclick();
  assert.deepEqual(opened, [['Current', 'root']]);
});
