// Real outline, shell, page and topic navigation. Native input and geometry
// are checked separately in agents_rail_2039_native.mjs.
import assert from 'node:assert/strict';
import { Places } from '../web/in-place-navigation.mjs';
import { defer, fixture, settle, test } from './ui_inline_wiring.mjs';
import { outline1163, press1163, star1163 } from './fixtures/starred_unread_1163.mjs';

async function onAgents(t) {
  const cards = defer(), f = fixture(undefined, { loadTeamCardViews: () => cards.promise });
  Object.assign(f.fresh, { dirty: new Map(), hasUnclassifiedContent: () => false });
  Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize();
  await settle();
  const row = outline1163(t), shell = f.runObservation('shell'), nav = f.owners().topicNavigation;
  shell.win.scrollTo = () => {};
  shell.places = new Places({
    replaceState() {},
    pushState(_state, _unused, href) { shell.win.location.href = new URL(href, shell.win.location.href).href; },
  });
  f.editor.dirty = false;
  f.registry.keepEditorsLocal = async () => {};
  const moves = [];
  shell.go = (target, still) => {
    if (shell.mayLeave({ still })) moves.push(structuredClone(target));
    return true;
  };
  const toggle = f.get('topic-team-link');
  const agents = () => {
    f.runObservation("openAgentsTab(document.getElementById('topic-team-link'))");
    assert.equal(toggle['aria-expanded'], 'true');
    assert.equal(nav.current.view, 'agents');
  };
  agents();
  t.after(() => { f.runObservation('closeTopicAgents(false, { force: true })'); cards.resolve({}); });
  let opening;
  row.subject.outline.loadedTopic = () => ({ wait_counts: { questions: 0, to_accept: 0 } });
  row.subject.outline.open = (target, title) => { opening = shell.open(target, title); };
  const click = (topic = 't1', unread = false) => {
    row.state.id = topic;
    row.paint([star1163('root')]);
    const link = row.state.links.get('root');
    const press = press1163(link, unread ? link.querySelector('.unread-count') : link);
    assert.ok(press.defaultPrevented);
    return opening;
  };
  return { f, agents, nav, moves, shell, click, toggle };
}

test('2039 a local dossier takes precedence over an earlier move still saving, twice', async t => {
  const { f, agents, nav, moves, shell, click, toggle } = await onAgents(t);
  const starts = f.runObservation(`(() => {
    const landed = [];
    landOnMessage = async (id, options) => {
      landed.push([id, options.dossier, options.serial === landingSerial, topicAgents === null]);
      return true;
    };
    return landed;
  })()`);
  for (const unread of [false, true]) {
    if (unread) agents();
    const guard = defer();
    nav.beforeLeave = () => guard.promise;
    const pending = shell.open({ kind: 'topic', id: 'earlier' }, 'Earlier');
    const before = shell.places.index;
    await click('t1', unread);
    assert.equal(toggle['aria-expanded'], 'false');
    assert.equal(shell.places.index, before + 1);
    assert.equal(nav.current.view, undefined);
    guard.resolve();
    assert.equal(await pending, false);
    assert.deepEqual(moves, []);
  }
  // Both the title and badge now choose the oldest unread. The explicit
  // dossier address still selects the root through the same Agents guard.
  agents();
  await shell.open({ kind: 'topic', id: 't1', message: 'root', land: 'dossier' }, 'Orchard plan');
  assert.deepEqual(structuredClone(starts), [['oldest', false, true, true], ['oldest', false, true, true], ['root', true, true, true]]);
});

test('2039 a refused Agents switch keeps focus, selection and history for local and other-topic dossiers', async t => {
  const { f, nav, shell, moves, click, toggle } = await onAgents(t);
  const pane = f.runObservation('topicAgents'), index = shell.places.index;
  const retry = f.get('retry');
  pane.cards = { prepareToLeave() { retry.focus(); return false; }, holdsRetirement: () => false, dispose() {} };
  for (const id of ['t1', 'other']) {
    toggle.focus();
    assert.equal(await click(id), false);
    assert.equal(f.document.activeElement, retry);
    assert.equal(f.runObservation('topicAgents'), pane);
    assert.equal(nav.current.view, 'agents');
    assert.equal(shell.places.index, index);
    assert.deepEqual(moves, []);
  }
  pane.cards = null;
  await click('other');
  assert.deepEqual(moves, [{ kind: 'topic', id: 'other', message: 'oldest', land: true, starRoot: 'root' }]);
  assert.equal(shell.places.index, index, 'no intermediate Feed entry on another topic');
});

test('2039 Setup can start saving during editor persistence or the final build read', async t => {
  const { f, nav, shell, moves, click } = await onAgents(t);
  const pane = f.runObservation('topicAgents'), initial = shell.places.index;
  let saving = false, checks = 0;
  pane.day = { inlineSetup: {
    prepareToLeave() { checks++; return !saving; }, holdsRetirement: () => false,
  }, dispose() {} };
  const guard = defer();
  nav.beforeLeave = () => guard.promise;
  const first = click('other');
  assert.equal(checks, 1);
  saving = true;
  guard.resolve();
  await first;
  assert.deepEqual(moves, [], 'a save started before the shell was asked to move');
  assert.equal(f.runObservation('topicAgents'), pane);
  assert.equal(shell.places.index, initial);

  saving = false;
  let way;
  const go = shell.go;
  shell.go = (target, still) => { way = { target, still }; return true; };
  await click('other', true);
  assert.equal(way.target.message, 'oldest');
  const before = checks;
  saving = true;
  shell.checkWriting(() => true);
  assert.equal(checks, before, 'unrelated guards leave Setup alone');
  assert.throws(() => shell.mayLeave(way), /Keep this page open/);
  assert.equal(f.runObservation('topicAgents'), pane);
  assert.equal(nav.current.view, 'agents');
  assert.equal(shell.places.index, initial);

  saving = false;
  shell.go = go;
  assert.equal(await click('other'), true);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].message, 'oldest');
});

test('2039 the grid Setup save can veto a move during local editor persistence', async t => {
  const { f, nav, shell, moves, click } = await onAgents(t);
  const pane = f.runObservation('topicAgents'), index = shell.places.index;
  const entered = defer(), persistence = defer();
  let saving = false;
  pane.cards = { prepareToLeave: () => !saving, holdsRetirement: () => false, dispose() {} };
  f.registry.keepEditorsLocal = async () => { entered.resolve(); await persistence.promise; };
  const moving = click('other');
  await Promise.race([entered.promise, moving.then(() => assert.fail('departure skipped local persistence'))]);
  saving = true;
  persistence.resolve();
  await moving;
  assert.deepEqual(moves, []);
  assert.equal(f.runObservation('topicAgents'), pane);
  assert.equal(nav.current.view, 'agents');
  assert.equal(shell.places.index, index);
  saving = false;
  assert.equal(await click('other'), true);
  assert.equal(moves.length, 1);
});
