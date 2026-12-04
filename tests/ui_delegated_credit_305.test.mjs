import assert from 'node:assert/strict';
import test from 'node:test';
import { cardClass, paneClass } from '../web/author-colors.mjs';
import { creditedActor, delegationLabel, messageWriter } from '../web/message-attribution.mjs';
import { WorkThroughPage } from '../web/work-through.mjs';
import { StationTools } from '../web/work-through-tools.mjs';

test('a delegated message uses the principal’s color and names the writer separately', () => {
  const native = { author_id: 'tony', author_kind: 'human' };
  const delegated = { ...native, writer_id: 'tony-hands' };
  const source = { ...delegated, source_ref: { kind: 'message' } };
  const color = (id, kind) => {
    assert.equal(id, 'tony');
    assert.equal(kind, 'human');
    return 'green';
  };
  assert.equal(cardClass(delegated, 'cynthia', color), 'message-card person-card agent-green');
  assert.equal(paneClass(source, 'cynthia', color), 'reading-pane message-pane person-pane agent-green');
  assert.equal(cardClass(delegated, 'cynthia'), 'message-card');
  assert.equal(paneClass(source, 'cynthia'), 'reading-pane message-pane');
  assert.equal(cardClass(delegated, 'tony', color), 'message-card own-message');
  assert.equal(paneClass(source, 'tony', color), 'reading-pane message-pane own-message-pane');
  assert.equal(messageWriter(delegated), 'tony-hands');
  assert.equal(delegationLabel(delegated, () => 'Tony Espinoza'), 'Tony');
  assert.equal(delegationLabel(native, () => 'Tony Espinoza'), null);
  assert.equal(cardClass(native, 'tony', color), 'message-card own-message');
});

test('the run counts a delegated command for its writer, with original native credits', () => {
  const tools = new StationTools();
  const delegated = { by: 'tony', writer_id: 'tony-hands', kind: 'command' };
  tools.receive([delegated, { by: 'architect', kind: 'command' }], [], true);
  tools.advance(0);
  assert.equal(creditedActor(delegated), 'tony-hands');
  assert.equal(tools.commands.get('tony-hands'), 1);
  assert.equal(tools.commands.get('tony'), undefined);
  assert.equal(tools.commands.get('architect'), 1);
  assert.equal(tools.sparks[0].by, 'tony-hands');
  tools.stations = { filing: [{ actor_id: 'tony-hands', hosted: false }] };
  const live = { tools, members: new Map(), run: { mode: 'live' } };
  const tally = WorkThroughPage.prototype.stationTally;
  assert.match(tally.call(live, 'filing')?.detail ?? '', /^1 Theseus command\b/);
  tools.stations.filing.push({ actor_id: 'hosted-writer', hosted: true });
  tools.turns.set('hosted-writer', { kinds: { edit: 2 } });
  assert.match(tally.call(live, 'filing', 'hosted-writer')?.detail ?? '', /^2 tool calls last turn\b/);
});
