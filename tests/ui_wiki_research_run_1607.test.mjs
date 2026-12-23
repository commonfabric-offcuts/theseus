import assert from 'node:assert/strict';
import test from 'node:test';
import { matches, miniDocument } from './fixtures/mini_dom.mjs';
import { ResearchHome } from '../web/wiki-research-home.mjs';
import { createSentences } from '../web/wiki-table-view.mjs';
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
  assert.equal(home.keeperState.textContent, 'is looking into this\u00a0· started ' + clock.format(told));
  assert.equal(home.keeperAction.hidden, true);
  show({ told_ms: now - hour, read: true, deadline_ms: now - 1000 },
    { next_due_ms: now + 23 * hour, ready_by_ms: now + 24 * hour });
  assert.equal(home.keeperState.textContent, "didn't finish\u00a0·");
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
  assert.equal(home.keeperState.textContent, 'Updated ' + clock.format(last) + '\u00a0· 3\u00a0of\u00a04 questions answered');
  const note = 'Not answered in the ' + clock.format(last) + ' run';
  assert.ok(home.openingDetails.text.includes(note));
  assert.ok(home.questionContent(question, question.words).text.includes(note));
  assert.ok(home.host.children.indexOf(home.groups.get('open_questions').panel) <
    home.host.children.indexOf(home.homeSections.host));
  home.paintHeader({ ...completed, keeper_tell: null, cadence: 'on_request' });
  assert.equal(home.keeperAction.textContent, 'Ask Kiran');
  assert.match(home.keeperState.textContent, /3\sof\s4/);
  home.paintHeader({ ...completed, cadence: 'paused', paused_ms: last });
  assert.equal(home.keeperAction.textContent, 'Start again');
});

test('The lead question stays visible exactly once when its answer takes over the headline', t => {
  const home = fixture(t);
  const answer = { id: 'a', words: 'The tide rose.', source_count: 0, sources: [] };
  home.paintOpening({ ...question, status: 'answered', answer }, agent);
  assert.equal(home.leadQuestion.text, question.words);
  assert.equal(home.openAnswer.text, answer.words);
  home.paintOpening(question, agent);
  assert.equal(home.leadQuestion.text, '');
  assert.equal(home.headline.textContent, question.words);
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

test('Page-backed rows disappear only if filtering removed every value', () => {
  const page = { page_id: 'p', cells: [{ values: [{ fact_id: 'linked' }] }] };
  const empty = { page_id: 'other', cells: [{ values: [] }] };
  assert.deepEqual(sections.unlinkedFindings([page, empty], new Set(['linked'])), [empty]);
});

function overview(t, read) {
  const home = fixture(t), list = home.homeSections;
  const create = home.node.bind(home);
  const node = home.node = (...args) => {
    const el = create(...args);
    el.ownerDocument = home.doc;
    el.matches = selector => matches(el, selector);
    return el;
  };
  Object.assign(list.frame, { node, button: home.button.bind(home), doc: home.doc, writing: {},
    canPaintWikiList: (_, current) => current(), restoreFactOpener() {}, view: read,
    factWords: fact => node('span', '', fact.words),
    readSectionView: (run, args) => run('view', args) });
  list.renderers = {
    table: async () => ({ renderView() {}, createSentences }),
    checklist: async () => ({ renderView() {}, createControls: () => ({ holding: () => false }) }),
  };
  return list;
}

test('Linked rows, checklist controls and empty table prose do not keep Also found visible', async t => {
  const page = { id: 'home' }, linked = { fact_id: 'linked', words: 'Already answered.' };
  const items = [{ kind: 'table', name: 'Sites' }, { kind: 'checklist', name: 'Work' }];
  let prose = [linked];
  const list = overview(t, (name, args) => {
    if (name === 'knowledge_wiki_sections') return { page, items, total_sections: 2 };
    if (args.section === 'Open questions') return { page, items: [{ kind: 'question', answer: linked }] };
    if (name === 'knowledge_page') return { page, items: args.section === 'Sites' ? prose : [linked] };
    const table = args.section === 'Sites';
    return { page_id: page.id, section: args.section, view: { kind: table ? 'table' : 'checklist', rows: 'records' },
      items: table ? [{ ...linked, cells: [{ values: [linked] }] }] : [linked] };
  });
  await list.load(page.id);
  assert.equal(list.panels.size, 2);
  assert.equal(list.host.hidden, true);
  prose = [linked, { fact_id: 'new', words: 'A separate finding.' }];
  await list.load(page.id);
  assert.equal(list.host.hidden, false);
  assert.equal(list.panels.get('Work').root.hidden, true);
  assert.match(list.list.text, /A separate finding/);
  assert.doesNotMatch(list.list.text, /Already answered/);
});

test('Expanding the catalog updates non-question findings filed in Open questions', async t => {
  const page = { id: 'home' }, facts = [{ fact_id: 'a', words: 'An earlier finding.' }];
  const catalog = ['A', 'B', 'C', 'D', 'E'].map(name => ({ name, kind: 'sentences' }));
  const list = overview(t, (name, args) => {
    if (name === 'knowledge_wiki_sections') return { page, total_sections: catalog.length,
      items: args.cursor ? catalog.slice(4) : catalog.slice(0, 4), next_cursor: args.cursor ? null : [4] };
    return { page, items: args.section === 'Open questions' ? facts.slice() : [] };
  });
  await list.load(page.id);
  assert.match(list.list.text, /An earlier finding/);
  facts.push({ fact_id: 'b', words: 'A later finding.' });
  assert.equal(list.more.hidden, false);
  await list.expand();
  assert.equal(list.more.hidden, true);
  assert.match(list.list.text, /A later finding/);
});

for (const kind of ['checklist', 'timeline', 'chart', 'table']) {
  test('Also found keeps prose omitted by a ' + kind + ' without repeating rows or linked answers', async t => {
    const page = { id: 'home' }, section = 'Next survey';
    const task = { fact_id: 'task', kind: 'task', words: 'Check the pier marker.' };
    const fact = { fact_id: 'fact', words: 'Herons returned.' };
    const answer = { fact_id: 'answer', words: 'Already answered.' };
    const queries = [];
    const list = overview(t, (name, args) => {
      if (name === 'knowledge_wiki_sections') return { page, items: [{ kind, name: section }], total_sections: 1 };
      if (args.section === 'Open questions') return { page, items: [{ kind: 'question', answer }] };
      if (name === 'knowledge_page') {
        queries.push(args);
        return { page, items: [task, fact, answer] };
      }
      const row = kind === 'table' ? { cells: [{ values: [task] }] } : task;
      return { page_id: page.id, section, view: { kind, rows: 'records' }, items: [row] };
    });
    list.frame.readChart = read => read();
    list.frame.recoverQuestionActions = () => {};
    list.renderers[kind] = async () => ({
      renderView({ host }) { host.textContent = task.words; },
      ...(kind === 'table' && { createSentences }),
    });
    for (let pass = 1; pass <= 2; pass++) {
      await list.load(page.id);
      assert.equal(list.host.hidden, false);
      assert.equal(list.list.text.match(/Herons returned/g)?.length, 1);
      assert.equal(list.list.text.match(/Check the pier marker/g)?.length, 1);
      assert.doesNotMatch(list.list.text, /Already answered/);
      assert.equal(queries.length, pass, 'one bounded read also supplies the comment deadline');
      assert.equal(queries.at(-1).limit, 100);
      assert.equal(queries.at(-1).page_subject, undefined);
    }
  });
}

test('More rows removes a prose duplicate, and More sentences reads only its own next page', async t => {
  const page = { id: 'home' }, section = 'Next survey';
  const first = { fact_id: 'a', kind: 'task', words: 'Check the pier marker.' };
  const second = { fact_id: 'b', kind: 'task', words: 'Read the gauge.' };
  const later = { fact_id: 'c', words: 'Herons returned.' };
  const reads = [];
  const list = overview(t, (name, args) => {
    if (name === 'knowledge_wiki_sections') return { page, items: [{ kind: 'checklist', name: section }], total_sections: 1 };
    if (args.section === 'Open questions') return { page, items: [] };
    if (name === 'knowledge_page') {
      reads.push(args.cursor);
      return args.cursor ? { page, items: [later] } :
        { page, items: [{ ...first, field: 'You can', state: 'current' }, second], next_cursor: ['prose'] };
    }
    return { page_id: page.id, section, view: { kind: 'checklist' }, items: [args.cursor ? second : first],
      next_cursor: args.cursor ? null : ['rows'] };
  });
  list.renderers.checklist = async () => ({
    renderView({ host, items }) { host.textContent = items.map(item => item.words).join(' '); },
  });
  await list.load(page.id);
  const panel = list.panels.get(section);
  assert.match(panel.root.text, /Read the gauge/);
  assert.doesNotMatch(panel.body.text, /Read the gauge/);
  await list.moreFacts(panel);
  assert.match(panel.body.text, /Read the gauge/);
  assert.equal(panel.root.text.match(/Read the gauge/g)?.length, 1);
  assert.deepEqual(reads, [undefined]);
  const more = [...panel.root.descendants()].find(el => el.textContent === 'More sentences');
  assert.equal(more.hidden, false);
  await more.onclick();
  assert.deepEqual(reads, [undefined, ['prose']]);
  assert.match(panel.root.text, /Herons returned/);
  assert.equal(more.hidden, true);
});

test('Prose-only panels hide empty structured views but preserve chart errors, pending ticks and drafts', async t => {
  const page = { id: 'home' }, fact = { fact_id: 'herons', words: 'Herons returned.' };
  const catalog = ['timeline', 'chart', 'checklist', 'table'].map(kind => ({ name: kind, kind }));
  let problem, pending = [];
  const list = overview(t, (name, args) => {
    if (name === 'knowledge_wiki_sections') return { page, items: catalog, total_sections: catalog.length };
    if (args.section === 'Open questions') return { page, items: [] };
    if (name === 'knowledge_page') return { page, items: [{ ...fact, fact_id: args.section }] };
    return { page_id: page.id, section: args.section, view: { kind: args.section }, items: [],
      chartProblem: args.section === 'chart' ? problem : null };
  });
  list.frame.readChart = read => read();
  list.frame.recoverQuestionActions = () => {};
  let entry;
  for (const { kind } of catalog) list.renderers[kind] = async () => ({
    renderView({ host }) { host.textContent = 'Empty view'; },
    createControls({ host }) {
      entry = list.home.node('input', 'wiki-task-input');
      entry.hidden = true;
      host.append(entry);
      return { holding: () => false, snapshot: () => pending };
    },
  });
  await list.load(page.id);
  for (const panel of list.panels.values()) {
    assert.equal(panel.root.hidden, false);
    assert.match(panel.root.text, /Herons returned/);
    assert.equal(panel.body.hidden, true, panel.kind);
  }
  assert.equal(entry.parent.hidden, true);
  problem = { fact_id: 'invalid' };
  pending = [['operation', true]];
  await list.load(page.id);
  assert.equal(list.panels.get('chart').body.hidden, false);
  assert.equal(list.panels.get('checklist').body.hidden, false);
  assert.equal(entry.parent.hidden, false);
  entry.hidden = false;
  entry.value = 'Unfinished task';
  pending = [];
  await list.load(page.id);
  assert.equal(entry.parent.hidden, false);
  assert.equal(entry.value, 'Unfinished task');
});
