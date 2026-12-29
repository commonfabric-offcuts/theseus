import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicAgentRoster } from '../web/topic-agent-roster.mjs';
import { AgentDraft } from '../web/agent-creation.mjs';
import { TopicHeaderBar } from '../web/topic-header-bar.mjs';

const worker = id => ({ id, name: id, kind: 'agent' });
function shelf() {
  const doc = miniDocument(), make = doc.createElement, calls = [];
  doc.createElement = tag => {
    const node = make(tag);
    Object.defineProperty(node, 'firstElementChild', { get: () => node.children[0] });
    node.hasAttribute = key => node.getAttribute(key) !== null;
    node.click = () => node.onclick();
    return node;
  };
  doc.getElementById = doc.byId;
  doc.byId('new-message').append(Object.assign(make('svg'), { cloneNode: () => make('svg') }));
  doc.defaultView = { localStorage: { getItem: () => null, setItem: () => calls.push('saved') } };
  const people = [worker('here'), { id: 'reader', name: 'Me', kind: 'human' }];
  const directory = [worker('here'), worker('team'), { ...worker('off'), enabled: false },
    { ...worker('gone'), seat_state: 'ended' }, ...['A', 'B', 'C', 'D', 'E'].map(worker)];
  const state = { people, mayAdd: true, manage: true };
  const add = doc.createElement('button');
  add.onclick = () => calls.push('create');
  const page = {
    doc, back: make('button'), management: { add }, current: () => true, waitSummary: () => null,
    answer: { items: [worker('team')] }, personChoice: row => row.name,
    topicAgents: { topicId: 'topic', roster: {
      instanceId: 'instance', reader: 'reader', empty: () => false, state: () => state,
      directory: () => directory, readDirectory: async () => calls.push('read'), color: row => 'color-' + row.actor_id,
      change: (row, present) => calls.push([row.actor_id, present]), openPeople: () => calls.push('people'),
    } },
  };
  const roster = new TopicAgentRoster(page, () => null);
  roster.grid.getClientRects = () => [];
  const paint = () => roster.paint(page.answer);
  paint();
  return { roster, page, state, calls, paint, add };
}

test('The collapsed faces follow In this topic, stop at six and preserve the shelf preference on shortcuts', () => {
  const { roster, state, paint, calls } = shelf();
  state.people.push(...['F', 'G', 'H', 'I', 'J'].map(worker));
  paint();
  assert.deepEqual(roster.faces.children.map(face => face.title), ['Me', 'here', 'F', 'G', 'H', 'I']);
  assert.ok(roster.faces.firstElementChild.hasAttribute('data-person'));
  assert.ok(roster.faces.children[1].classList.contains('color-here'));
  assert.equal(roster.hint.textContent, '· 7 here');
  assert.equal(roster.summary.hidden, false);
  roster.addAgent.click();
  assert.ok(roster.summary.hidden && !roster.fold.hidden);
  roster.showShelf(false);
  roster.addPerson.click();
  assert.ok(roster.summary.hidden && !roster.fold.hidden);
  assert.deepEqual(calls, ['create', 'people']);
});

test('The shortcuts and preview respect the tile rights, disabled state and current page', () => {
  const { roster, page, state, paint, calls, add } = shelf();
  const stale = roster.chips.get('A');
  add.disabled = true;
  paint();
  assert.ok(roster.addAgent.disabled);
  roster.addAgent.click();
  add.hidden = true;
  state.mayAdd = false;
  paint();
  assert.ok(roster.addAgent.hidden && roster.addPerson.hidden && roster.preview.hidden);
  roster.addPerson.click();
  stale.click();
  state.mayAdd = true;
  add.hidden = add.disabled = false;
  paint();
  page.current = () => false;
  roster.addAgent.click();
  roster.chips.get('A').click();
  assert.deepEqual(calls, []);
});

test('Only outside agents get quick add. Joining moves a name out, and More opens the full directory', () => {
  const { roster, state, paint, calls } = shelf();
  roster.reveal();
  const first = roster.chips.get('A');
  assert.deepEqual([...roster.chips.keys()], ['A', 'B', 'C', 'D']);
  assert.equal(first.getAttribute('aria-label'), 'Add A');
  assert.equal(first.text, '+A');
  assert.equal(roster.more.text, 'and 1 more ›');
  first.focus();
  state.busy = true;
  paint();
  assert.equal(roster.chips.get('A'), first);
  first.click();
  assert.deepEqual(calls, []);
  state.busy = false;
  paint();
  first.click();
  state.people.push(worker('A'));
  paint();
  assert.deepEqual([...roster.chips.keys()], ['B', 'C', 'D', 'E']);
  assert.ok(!roster.preview.contains(roster.more));
  state.people.pop();
  paint();
  roster.more.click();
  assert.ok(roster.preview.hidden && roster.expanded);
  assert.equal(roster.doc.activeElement, roster.other);
  assert.deepEqual(calls, [['A', true], 'read']);
});

test('Opening a draft focuses the name and reveals the full frame without recapturing a later choice', async () => {
  for (const moved of [true, false]) {
    const scrolls = [];
    const doc = { defaultView: { innerHeight: 800, getComputedStyle: () => ({}), scrollBy: arg => scrolls.push(arg.top) } };
    const name = { focus(options) { assert.ok(options.preventScroll); doc.activeElement = this; } };
    let bounds = { top: 700, bottom: 1200 };
    const draft = Object.assign(Object.create(AgentDraft.prototype), {
      doc, name, state: {}, creation: {}, sizePrompt() {}, current: () => true,
      card: { ownerDocument: doc, isConnected: true, getBoundingClientRect: () => bounds },
      async loadChoices() {
        assert.equal(doc.activeElement, name);
        assert.deepEqual(scrolls, [480]);
        bounds = { top: 220, bottom: 920 };
        if (moved) doc.activeElement = null;
      },
    });
    await draft.open();
    assert.deepEqual(scrolls, moved ? [480] : [480, 200]);
    assert.equal(doc.activeElement, moved ? null : name);
  }
});

test('Add person restores a scrolled or still pinned header before the picker takes focus', () => {
  for (const [pinned, top] of [[true, 10], [false, -20], [false, 40]]) {
    const actions = [];
    const header = Object.assign(Object.create(TopicHeaderBar.prototype), {
      bar: { hasAttribute: () => pinned }, pinEdge: { getBoundingClientRect: () => ({ top }) },
      header: { scrollIntoView: options => actions.push(options.behavior) },
      setPinned: value => actions.push(value), closeMore() {}, layoutSoon() {},
    });
    header.pickerChanged(true);
    header.pickerChanged(false);
    assert.deepEqual(actions, pinned || top < 0 ? ['instant', false] : []);
  }
});
