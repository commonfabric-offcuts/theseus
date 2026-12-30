import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { PencilSearch } from '../web/pencil-search.mjs';

const hidden = { groups: [], unfollowed_matches: true };
const topic = { kind: 'topic', results: [{ id: 't', title: 'Coast', match: {} }] };

function fixture() {
  const doc = miniDocument();
  const create = doc.createElement;
  const node = tag => Object.assign(create(tag), { ownerDocument: doc, scrollIntoView() {} });
  doc.createElement = node;
  const status = node('p'), calls = [], answers = [];
  // The small test DOM normally stores text separately from children.
  Object.defineProperty(status, 'textContent', {
    set(value) { this.replaceChildren(value); }, get() { return this.children.join(''); },
  });
  const search = new PencilSearch({
    status, panel: node('section'), list: node('div'), input: node('input'), scope: node('p'),
    current: () => true, scopeName: () => 'Harbor', outcomes: async () => null,
    outcomeColor: () => null, actorName: author => author,
    read: async (query, kinds, limit, current, more, everywhere, include) => {
      calls.push({ query, kinds, more, everywhere, include });
      return answers.shift();
    },
  });
  search.setActive(true);
  search.input.value = 'Coast';
  const run = async (answer, { refresh = false } = {}) => {
    clearTimeout(search.timer);
    search.ready = !refresh;
    search.refreshReady = refresh;
    answers.push(answer);
    await search.run(search.input.value);
  };
  return { search, status, calls, run, answers, button: () => status.querySelector('button') };
}

test('only a positive Core hint on an empty everywhere search offers inclusion', async () => {
  const { search, run, status, button } = fixture();
  for (const value of [undefined, false, 1, 'true']) {
    await run({ groups: [], unfollowed_matches: value });
    assert.equal(button(), null);
    assert.equal(status.textContent, 'Nothing matches "Coast".');
  }
  await run({ ...hidden, groups: [topic] });
  assert.equal(button(), null);
  assert.equal(search.rows[0].id, 't');
  await run(hidden);
  assert.equal(button().textContent, 'Include unfollowed');
  assert.ok(status.children.includes(button()), 'the status layout requires a direct child button');
  const previous = button();
  search.setEverywhere(false);
  search.changed();
  await run(hidden);
  assert.equal(button(), null);
  assert.equal(status.textContent, 'Nothing in Harbor matches "Coast".');
  const version = search.version;
  previous.onclick();
  assert.equal(search.version, version, 'a discarded action cannot restart a later search');
});

test('a fact-only refresh can reveal a hidden match but cannot rule out other kinds', async () => {
  const { run, button } = fixture();
  await run({ groups: [] });
  assert.equal(button(), null);
  await run(hidden, { refresh: true });
  assert.ok(button());
  await run({ groups: [] }, { refresh: true });
  assert.ok(button());
});

for (const page of [false, true]) {
  test(`an unfollowed topic remains discoverable after followed facts appear${page ? ', page' : ''} and disappear`, async () => {
    const { search, run, button, calls, answers } = fixture();
    const fact = { words: 'Coast walk', outcome: { id: 'w1', title: 'Harbor' }, author: 'Pat', updated_at: 1 };
    await run(hidden);
    assert.ok(button());
    const results = Array.from({ length: page ? 5 : 1 }, (_, i) => ({ ...fact, id: 'f' + (i + 1) }));
    const group = { kind: 'knowledge', results, ...(page ? { more: 'next', total: 6 } : {}) };
    await run({ groups: [group] }, { refresh: true });
    assert.equal(search.rows[0].id, 'f1');
    assert.equal(button(), null);
    if (page) {
      answers.push({ groups: [{ kind: 'knowledge', results: [{ ...fact, id: 'f6' }] }] });
      await search.more(search.groups[0], 5);
      assert.equal(search.rows[5].id, 'f6');
      assert.equal(button(), null);
    }
    await run({ groups: [] }, { refresh: true });
    assert.equal(button()?.textContent, 'Include unfollowed');
    assert.equal(calls.length, page ? 4 : 3);
    for (const call of calls.slice(1)) assert.deepEqual(call.kinds, ['knowledge']);
    if (page) search.setEverywhere(false);
    else search.input.value = 'Marsh';
    search.changed();
    assert.equal(button(), null);
    await run({ groups: [] });
    assert.equal(search.lastPaint.unfollowedMatches, false);
    await run({ groups: [group] }, { refresh: true });
    await run({ groups: [] }, { refresh: true });
    assert.equal(button(), null);
    assert.equal(search.status.textContent, page ? 'Nothing in Harbor matches "Coast".' : 'Nothing matches "Marsh".');
  });
}

test('fact refreshes keep the override and leaving Search clears it even for the same query', async () => {
  const { search, calls, run, button } = fixture();
  await run(hidden);
  button().onclick();
  await run({ groups: [topic] });
  await run(hidden, { refresh: true });
  assert.equal(button(), null);
  assert.equal(search.rows[0].id, 't');
  assert.deepEqual(calls.at(-1).kinds, ['knowledge']);
  assert.equal(calls.at(-1).include, true);
  search.setActive(false);
  search.setActive(true);
  await run(hidden);
  assert.ok(button());
  assert.equal(calls.at(-1).include, false);
  assert.equal(calls.length, 4);
});

test('a late included answer cannot populate a new query or opt it in', async () => {
  const { search, calls, run, button, status } = fixture();
  await run(hidden);
  button().onclick();
  let finish;
  const pending = run(new Promise(resolve => { finish = resolve; }));
  assert.equal(calls.at(-1).include, true);
  search.input.value = 'Marsh';
  search.changed();
  finish({ groups: [topic] });
  await pending;
  assert.equal(search.rows.length, 0);
  await run({ groups: [] });
  assert.equal(calls.at(-1).include, false);
  assert.equal(status.textContent, 'Nothing matches "Marsh".');
});
