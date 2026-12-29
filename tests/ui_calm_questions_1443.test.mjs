import test from 'node:test';
import assert from 'node:assert/strict';
import { installDocument } from './targets-dom.mjs';
import { readTopicSummary, TopicWheelhouse } from '../web/wheelhouse.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
const sentence = 'Check **the map** at [the lake](https://example.test/map)?';
const ask = { actor_id: 'me', message_id: 'a', root_id: 'root', by: 'pat', since_ms: 1234,
  excerpt: sentence + ' There is a longer explanation.' };
const full = { topic_id: 'trail', source_ref: { kind: 'message', id: 'a' }, revision: 1, intent: 'ask',
  body: sentence + '\n\nRead [the survey](https://example.test/survey).', attachments: [{ id: 'file' }] };

async function setup(t, source = () => full, { readOnly = false } = {}) {
  const { document: doc, Node, host } = installDocument(t);
  const page = host(), calls = [], replies = [], opened = [], files = [];
  Object.defineProperties(Node.prototype, {
    ownerDocument: { value: doc },
    childElementCount: { get() { return this.children.filter(child => child.nodeType === 1).length; } },
    isConnected: { get() { return page.contains(this); } },
    dataset: { get() { return this.data ??= {}; } },
    classList: { get() {
      const toggle = (name, force) => {
        const classes = new Set(this.className.split(' ').filter(Boolean));
        if (force ?? !classes.has(name)) classes.add(name);
        else classes.delete(name);
        this.className = [...classes].join(' ');
        return classes.has(name);
      };
      return { add: name => toggle(name, true), contains: name => this.matches('.' + name), toggle };
    } },
  });
  Node.prototype.prepend = function (...items) { this.replaceChildren(...items, ...this.childNodes); };
  Node.prototype.closest = function (selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  };
  const matches = Node.prototype.matches;
  Node.prototype.matches = function (selector) {
    return selector === '[data-wh-focus]' ? !!this.dataset.whFocus :
      selector.split(', ').some(part => matches.call(this, part));
  };
  const pulse = { topic_id: 'trail', pulse: null, asks: [{ ...ask }] };
  const item = { topic_id: 'trail', revision: 1, id: 'a', intent: 'ask', attachments: full.attachments,
    question: { state: 'waiting', waiting_on: ['me'] }, stack_position: { root_id: 'root' } };
  const view = new TopicWheelhouse({ topicId: 'trail', viewer: 'me', bootstrap: { authority: {} },
    authority: () => ({}), context: () => ({ readOnly }), current: () => true, nameOf: name => name, pill: () => '',
    open: id => opened.push(id), openDestination: route => opened.push(route),
    reply: row => replies.push(row.ask_id), hold: paint => paint(),
    paintAttachments: (strip, list, ref) => { for (const file of list) files.push([file.id, ref.id]); },
    feedRows: async () => [], read: async (name, args) => {
      calls.push([name, args]);
      if (name === 'topic_pulse') return pulse;
      if (name === 'topic_messages') return { items: [item] };
      if (name === 'source') return source();
      throw Error(name);
    } });
  view.showFeed(page);
  await turn();
  const find = selector => page.querySelector(selector);
  assert.ok(find('.wh-status'), page.textContent);
  return { page, doc, view, pulse, item, calls, replies, opened, files, find };
}

test('topic asks show formatted opening words and direct Reply without a title, badge or detail read', async t => {
  const { find, calls, replies } = await setup(t);
  assert.equal(find('.wh-question').textContent, 'Check the map at the lake?');
  assert.equal(find('.wh-question').querySelector('strong').textContent, 'the map');
  assert.equal(find('.wh-question').querySelector('a').href, 'https://example.test/map');
  assert.equal(find('.wh-face'), null);
  assert.match(find('.wh-detail').textContent, /^pat · /);
  assert.deepEqual(calls, [['topic_pulse', { topic_id: 'trail' }], ['topic_messages', { topic_id: 'trail', message_ids: ['a'] }]]);
  find('.wh-reply').click();
  assert.deepEqual(replies, ['a']);
});

test('2041 only plain presses on a current Ask row follow its message', async t => {
  const { find, opened, view, doc } = await setup(t);
  const row = find('.wh-wait');
  const press = (target, extra = {}) => row.dispatch('click', { target, button: 0, ...extra });
  // Disclosure and answer clicks bubble on documents without a selection API.
  doc.getSelection = undefined;
  for (const target of [find('.wh-question').querySelector('a'), find('.wh-disclosure'), find('.wh-reply')]) press(target);
  assert.deepEqual(opened, []);
  press(find('.wh-question').querySelector('strong'));
  doc.getSelection = () => null;
  press(row);
  for (const flags of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { defaultPrevented: true }]) press(row, flags);
  doc.getSelection = () => ({ isCollapsed: false });
  press(row);
  doc.getSelection = () => null;
  view.clear();
  press(row);
  const route = { kind: 'topic', id: 'trail', message: 'a', land: 'ask' };
  assert.deepEqual(opened, [route, route]);
});

test('one open disclosure survives repeated refresh with focus and closes without navigating', async t => {
  const { find, view, doc, opened, files, calls } = await setup(t);
  const more = () => find('.wh-disclosure');
  assert.equal(more().getAttribute('aria-expanded'), 'false');
  more().focus();
  more().click();
  await turn();
  for (let i = 0; i < 2; i++) {
    view.refresh();
    await turn();
    assert.equal(more().textContent, 'Less');
    assert.equal(more().getAttribute('aria-expanded'), 'true');
    assert.equal(doc.activeElement, more());
  }
  assert.equal(find('.wh-explanation').querySelector('a').href, 'https://example.test/survey');
  assert.deepEqual(files, [['file', 'a']]);
  assert.equal(calls.filter(([name]) => name === 'source').length, 1);
  find('.wh-dossier').click();
  assert.deepEqual(opened, [{ kind: 'topic', id: 'trail', message: 'a', land: 'ask' }]);
  more().click();
  view.refresh();
  await turn();
  assert.equal(find('.wh-explanation'), null);
  assert.equal(more().textContent, 'More');
  assert.equal(doc.activeElement, more());
});

test('a refresh during an outstanding detail read keeps the panel and the exact named link', async t => {
  let resolve;
  const { find, view, calls } = await setup(t, () => new Promise(done => { resolve = done; }));
  find('.wh-disclosure').click();
  const panel = find('.wh-expanded');
  view.refresh();
  await turn();
  assert.equal(find('.wh-expanded'), panel);
  assert.equal(calls.filter(([view]) => view === 'source').length, 1);
  resolve({ ...full, body: sentence.replace('/map', '/different-map') });
  await turn();
  const link = find('.wh-explanation').querySelector('a');
  assert.equal(link.href, 'https://example.test/different-map');
  link.focus();
  view.refresh();
  await turn();
  assert.equal(find('.wh-explanation').querySelector('a'), link);
  assert.equal(link.ownerDocument.activeElement, link);
});

test('a late first read cannot replace a newer disclosure or paint into a retired visit', async t => {
  const reads = [];
  const { find, files, view } = await setup(t, () => new Promise(resolve => reads.push(resolve)));
  find('.wh-disclosure').click();
  find('.wh-disclosure').click();
  find('.wh-disclosure').click();
  reads[1]({ ...full, body: 'New details.' });
  reads[0](full);
  await turn();
  assert.equal(find('.wh-explanation').textContent, 'New details.');
  find('.wh-disclosure').click();
  find('.wh-disclosure').click();
  view.clear();
  reads[2](full);
  await turn();
  assert.equal(files.length, 1);
});

test('a withheld, moved, revised or removed source never paints its words or media', async t => {
  let source;
  const { find, files } = await setup(t, () => source);
  for (const changed of [{ withheld: true }, { removal: {} }, { withdrawal: {} }, { topic_id: 'other' },
    { source_ref: { kind: 'message', id: 'b' } }, { revision: 2 }]) {
    source = { ...full, ...changed };
    find('.wh-disclosure').click();
    await turn();
    assert.equal(find('.wh-explanation'), null);
    assert.ok(find('.wh-dossier'));
    find('.wh-disclosure').click();
  }
  assert.deepEqual(files, []);
});

test('read-only topics retain More, forget superseded details, and lose the card after the last answer', async t => {
  const { find, item, view, pulse } = await setup(t, undefined, { readOnly: true });
  assert.equal(find('.wh-reply'), null);
  find('.wh-disclosure').click();
  await turn();
  assert.ok(find('.wh-explanation'));
  item.revision++;
  view.refresh();
  await turn();
  assert.equal(find('.wh-explanation'), null);
  pulse.asks = [];
  view.refresh();
  await turn();
  assert.equal(find('.wh-wait'), null);
  assert.equal(find('.wh-clear').textContent, '✓ All clear');
});

test('summary reads batch only this reader’s named questions as unrelated activity grows', async () => {
  for (const size of [10, 10000]) {
    const ids = Array.from({ length: 201 }, (_, i) => 'ask-' + i);
    const batches = [];
    const summary = await readTopicSummary({ topicId: 'trail', viewer: 'me', feed: true, current: () => true,
      read: async (name, args) => {
        if (name === 'topic_pulse') return { topic_id: 'trail', pulse: { headline: 'Updates' },
          asks: [...ids.map(message_id => ({ ...ask, message_id })),
            ...Array.from({ length: size }, (_, i) => ({ ...ask, actor_id: 'other', message_id: 'other-' + i }))] };
        assert.equal(name, 'topic_messages');
        assert.deepEqual(Object.keys(args).sort(), ['message_ids', 'topic_id']);
        batches.push(args.message_ids);
        return { items: args.message_ids.map(id => ({ id, topic_id: 'trail', intent: 'ask',
          question: { state: 'waiting', waiting_on: ['me'] } })) };
      } });
    assert.deepEqual(batches.map(batch => batch.length), [100, 100, 1]);
    assert.deepEqual(batches.flat(), ids);
    assert.equal(summary.asks.length, ids.length);
  }
});

test('1726 More keeps a matching marked opening through a refresh before and after the read', async t => {
  let resolve;
  const { find, view, pulse, calls } = await setup(t, () => new Promise(done => { resolve = done; }));
  pulse.asks[0].excerpt = 'Use blue?';
  view.refresh();
  await turn();
  find('.wh-disclosure').click();
  view.refresh();
  await turn();
  resolve({ ...full, body: 'Use `blue`?' });
  await turn();
  for (let i = 0; i < 2; i++) {
    assert.equal(find('.wh-question').textContent, 'Use blue?');
    assert.equal(find('.wh-question').querySelectorAll('.inline-code-copy').length, 1);
    assert.equal(find('.wh-explanation'), null);
    view.refresh();
    await turn();
  }
  assert.equal(calls.filter(([name]) => name === 'source').length, 1);
});
