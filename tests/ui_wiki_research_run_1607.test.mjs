import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { ResearchHome } from '../web/wiki-research-home.mjs';
import * as sections from '../web/wiki-research-sections.mjs';

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const hour = 3_600_000;
const agent = { keeper_id: 'k', research_agent_id: 'k', research_agent_name: 'Kiran' };
const question = { id: 'q1', words: 'Did the tide change?', status: 'open' };

function fixture(t) {
  const doc = miniDocument(), host = doc.byId('home');
  host.ownerDocument = doc;
  const keeper = { root: doc.byId('keeper'), wiki: { keeper_name: 'Kiran' }, canManage: true,
    writing: { bootstrap: { actor_kind: 'human' } }, setResearchOverview() {} };
  keeper.root.textContent = 'Kiran';
  const home = new ResearchHome({ host, keeper, current: () => true, pendingActions: new Map(),
    envelope: args => args, frame: { closeNameIn() {}, card: {} },
    picture: () => ({ root: doc.byId('picture'), dispose() {} }) });
  t.after(() => home.dispose());
  return home;
}

test('A Tell starts the run, including unread and manual receipts. Its own deadline wins over the next cycle.', t => {
  const home = fixture(t);
  const now = Date.now();
  const show = (receipt, extra = {}) => home.paintHeader({ ...agent, keeper_tell: receipt, ...extra });
  const told = now - 3 * hour;
  show({ told_ms: told, deadline_ms: now + hour }, { next_due_ms: now - 48 * hour });
  assert.equal(home.keeperState.textContent, 'is looking into this · started ' + clock.format(told));
  assert.equal(home.keeperAction.hidden, true);
  show({ told_ms: now - hour, read: true, deadline_ms: now - 1000 },
    { next_due_ms: now + 23 * hour, ready_by_ms: now + 24 * hour });
  assert.equal(home.keeperState.textContent, "didn't finish ·");
  assert.equal(home.keeperAction.textContent, 'Ask again');
  assert.deepEqual(home.keeperRequest.args, { keeper_id: 'k', ask_again: true });
  show({ told_ms: now - hour }, { ready_by_ms: now - 500 });
  assert.match(home.keeperState.textContent, /^is looking into this/);
  show({ told_ms: told }, { ready_by_ms: now + hour });
  assert.equal(home.keeperAction.hidden, false);
  for (const [manage, kind] of [[false, 'human'], [true, 'agent']]) {
    home.keeper.canManage = manage;
    home.keeper.writing.bootstrap.actor_kind = kind;
    show({ told_ms: told });
    assert.equal(home.keeperAction.hidden, true);
    assert.equal(home.keeperState.textContent, "didn't finish");
  }
});

test('The open page crosses the deadline without a new Tell and cancels the timer when a run finishes', async t => {
  const home = fixture(t), now = Date.now();
  home.paintHeader({ ...agent, keeper_tell: { told_ms: now, deadline_ms: now + 25 } });
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(home.keeperAction.textContent, 'Ask again');
  home.paintHeader({ ...agent, last_run_ms: now, keeper_tell: { told_ms: now, deadline_ms: now + 100 } });
  assert.equal(home.keeperState.textContent, 'Updated ' + clock.format(now));
  assert.equal(home.keeperAction.hidden, true);
});

test('A completion wins ties and uses the Core totals even when only one question was displayed', t => {
  const home = fixture(t), last = Date.now() - hour;
  home.paintOpening(question, agent);
  assert.match(home.openingDetails.text, /No answer yet/);
  const completed = { ...agent, last_run_ms: last, question_counts: { answered: 3, total: 4 },
    keeper_tell: { told_ms: last, deadline_ms: last } };
  home.paintOpening(question, completed);
  assert.equal(home.keeperState.textContent, 'Updated ' + clock.format(last) + ' · 3 of 4 questions answered');
  const note = 'Not answered in the ' + clock.format(last) + ' run';
  assert.ok(home.openingDetails.text.includes(note));
  assert.ok(home.questionContent(question, question.words).text.includes(note));
  assert.ok(home.host.children.indexOf(home.groups.get('open_questions').panel) <
    home.host.children.indexOf(home.homeSections.host));
  home.paintHeader({ ...completed, keeper_tell: null, cadence: 'on_request' });
  assert.equal(home.keeperAction.textContent, 'Ask Kiran');
  assert.match(home.keeperState.textContent, /3 of 4/);
  home.paintHeader({ ...completed, cadence: 'paused', paused_ms: last });
  assert.equal(home.keeperAction.textContent, 'Start again');
});

test('Secondary previews open their own answer and keep source numbers', t => {
  const home = fixture(t);
  home.openingAnswerId = 'other';
  const answer = { id: 'a2', words: 'The tide rose.\nDetails here.', source_count: 1, sources: [{ number: 1, kind: 'path' }] };
  const paragraph = home.answerParagraph(answer);
  const link = paragraph.querySelector('[role=button]');
  assert.equal(link.text, 'The tide rose.');
  assert.equal(paragraph.querySelector('sup').text, '1');
  let opened;
  home.openFact = id => { opened = id; };
  link.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(opened, 'a2');
});

test('Also found excludes older and off-page answers, including table values, without reading each fact', async () => {
  const args = { wiki_id: 'w', page_id: 'home' };
  const calls = [];
  const read = async (name, query) => {
    calls.push(name);
    assert.equal(query.limit, 100);
    if (query.fact_id) {
      assert.equal(query.fact_id, 'q1');
      return { fact_id: 'q1', items: [{ fact_id: 'a' }, { fact_id: 'older' }] };
    }
    return { page: { id: 'home' }, items: query.cursor ? [
      { kind: 'question', fact_id: 'q2', answer: { fact_id: 'b', count: 1 } }, { kind: 'claim', fact_id: 'stray' },
    ] : [{ kind: 'question', fact_id: 'q1', answer: { fact_id: 'a', count: 2 } }],
    next_cursor: query.cursor ? null : [1] };
  };
  assert.equal(await sections.readHomeLinks(read, args, () => true, 1), null);
  assert.equal(calls.length, 1);
  const { answers, facts } = await sections.readHomeLinks(read, args, () => true, 4);
  assert.equal(calls.length, 4);
  assert.deepEqual(answers, new Set(['a', 'older', 'b']));
  assert.deepEqual(facts.map(fact => fact.fact_id), ['stray']);
  const items = ['a', 'older', 'b', 'other'].map(fact_id => ({ fact_id }));
  assert.deepEqual(sections.unlinkedFindings(items, answers), [{ fact_id: 'other' }]);
  const [row] = sections.unlinkedFindings([{ fact_id: 'a', cells: [{ values: items }] }], answers);
  assert.equal(row.fact_id, 'other');
  assert.deepEqual(row.cells[0].values, [{ fact_id: 'other' }]);
  assert.equal(items.length, 4);
});
