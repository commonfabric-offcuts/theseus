// Real outline, shell, page and topic navigation. Native input and geometry
// are checked separately in agents_rail_2039_native.mjs.
import assert from 'node:assert/strict';
import { Places } from '../web/in-place-navigation.mjs';
import { defer, fixture, settle, test } from './ui_inline_wiring.mjs';
import { outline1163, press1163, star1163 } from './fixtures/starred_unread_1163.mjs';

async function onAgents(t) {
  const cards = defer(), f = fixture(undefined, { loadTeamCardViews: () => cards.promise });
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
  const moves = [];
  nav.navigateTarget = (target, still) => { if (still()) moves.push(target); };
  const toggle = f.get('topic-team-link');
  const agents = () => {
    f.runObservation("openAgentsTab(document.getElementById('topic-team-link'))");
    assert.equal(toggle['aria-expanded'], 'true');
    assert.equal(nav.current.view, 'agents');
  };
  agents();
  t.after(() => { f.runObservation('closeTopicAgents(false, { force: true })'); cards.resolve({}); });
  let opening;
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
  assert.deepEqual(structuredClone(starts), [['root', true, true, true], ['oldest', false, true, true]]);
});

test('2039 a refused Agents switch keeps focus, selection and history for local and other-topic dossiers', async t => {
  const { f, nav, shell, moves, click, toggle } = await onAgents(t);
  const pane = f.runObservation('topicAgents'), index = shell.places.index;
  const retry = f.get('retry');
  pane.cards = { prepareToLeave() { retry.focus(); return false; }, dispose() {} };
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
  assert.deepEqual(moves, [{ kind: 'topic', id: 'other', message: 'root', land: 'dossier' }]);
  assert.equal(shell.places.index, index, 'no intermediate Feed entry on another topic');
});
