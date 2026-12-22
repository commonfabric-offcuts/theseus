import assert from 'node:assert/strict';
import test from 'node:test';
import { completionChoice, completionTarget, readCompletion } from '../web/wiki-completion.mjs';
import { menuRouteValid, menuRouteHash, menuRouteRead } from '../web/menu-route.mjs';

const ids = ['m-ask', 2, 'm-choice'];
const options = ['Review proposals', 'Looks right', 'Needs changes'];
function sample(ordinal, edit = {}) {
  const wiki = { id: 'wiki-A', keeper_id: 'keeper', topic_id: 'topic', purpose: 'learns' };
  const row = { actor_id: 'person', revision: 2, options, default: 'Looks right',
    answer: { ordinal, option: options[ordinal], reply_id: 'm-choice' } };
  const ask = { id: 'm-ask', revision: 2, author_kind: 'agent', author_id: 'keeper',
    wiki_done: { wiki_id: wiki.id, keeper_id: wiki.keeper_id, topic_id: wiki.topic_id, scheduled: true }, question: { choice_rows: [row] }, ...edit };
  const read = async (name, args) => {
    if (name === 'topic_messages') {
      assert.deepEqual(args, { topic_id: 'topic', message_ids: ['m-ask'] });
      return { items: [ask] };
    }
    if (name === 'knowledge_wiki_setup') return { research_agent: { id: 'keeper' } };
    assert.equal(name, 'knowledge_wiki');
    assert.deepEqual(args, { wiki_id: wiki.id });
    return { wiki };
  };
  return { wiki, ask, row, resolve: (current = () => true) => readCompletion(read, current, 'topic', 'person', ids) };
}

test('the default settles normally and only the two follow-ups navigate', async () => {
  const { row, resolve } = sample(1);
  assert.equal(completionChoice(row, 1), false);
  assert.equal(await resolve(), undefined);
  assert.equal(completionChoice({ ...row, default: 'Other' }, 2), false);
  assert.equal(completionChoice({ ...row, options: options.slice(1) }, 1), true);
});

test('Review proposals opens this Wiki and Needs changes targets the matching keeper Ask', async () => {
  for (const ordinal of [0, 2]) {
    const { wiki, ask, resolve } = sample(ordinal);
    if (ordinal === 2) wiki.keeper_id = null;
    assert.deepEqual(await resolve(), ordinal === 0
      ? { wiki, ask, review: true } : { wiki, ask, review: false, keeper: 'keeper' });
  }
});

test('replayed labels, stale choices and lost access cannot commandeer navigation', async () => {
  for (const edit of [{ revision: 3 }, { removal: {} }, { withheld: true }, { withdrawal: {} },
    { author_id: 'other' }, { wiki_done: null }, { wiki_done: { topic_id: 'topic', wiki_id: 'wiki-A' } },
    { wiki_done: { topic_id: 'topic', wiki_id: 'wiki-A', keeper_id: 'keeper' } }]) {
    assert.equal(await sample(0, edit).resolve(), undefined);
  }
  const { row, resolve } = sample(2);
  let calls = 0;
  assert.equal(await resolve(() => ++calls < 2), undefined);
  row.actor_id = 'someone-else';
  assert.equal(await resolve(), undefined);
  row.actor_id = 'person';
  row.answer.reply_id = 'later';
  assert.equal(await resolve(), undefined);
});

test('a cross-topic handoff carries only the Ask, revision and answer identifiers', () => {
  const target = { kind: 'topic', id: 'topic', act: 'wiki-completion', choice: JSON.stringify(ids) };
  const route = menuRouteRead(new URL('https://fixture.invalid/' + menuRouteHash(target)));
  assert.equal(menuRouteValid({ ...target, ...route }), true);
  assert.deepEqual(completionTarget(route.choice), ids);
  for (const choice of ['oops', '[]', '["a",0,"b"]', '["a",2,"/b"]', '["a",2,"b",3]']) {
    assert.equal(menuRouteValid({ ...target, choice }), false);
  }
  assert.equal(menuRouteValid({ ...target, message: 'other' }), false);
});

test('Needs changes on a previous keeper’s open Ask quotes it to the current keeper', async () => {
  const { wiki, ask, resolve } = sample(2);
  wiki.keeper_id = 'successor';
  const action = await resolve();
  assert.equal(action?.keeper, 'successor');
  assert.equal(action.ask, ask);
  assert.equal(action.ask.author_id, 'keeper');
  assert.equal(action.review, false);
  ask.withdrawal = { by: 'theseus' };
  assert.equal(await resolve(), undefined);
});

test('Review proposals on the former keeper’s Ask follows the Wiki through a handoff', async () => {
  const { wiki, ask, resolve } = sample(0);
  wiki.keeper_id = 'successor';
  assert.deepEqual(await resolve(), { wiki, ask, review: true });
  wiki.keeper_id = null;
  wiki.purpose = 'records';
  assert.deepEqual(await resolve(), { wiki, ask, review: true });
  ask.removal = {};
  assert.equal(await resolve(), undefined);
});

test('without a keeper or researcher Needs changes quotes without offering the former author', async () => {
  const { wiki, ask, resolve } = sample(2);
  wiki.keeper_id = null;
  wiki.purpose = 'records';
  assert.deepEqual(await resolve(), { wiki, ask, review: false, keeper: null });
});
