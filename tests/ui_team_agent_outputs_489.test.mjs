import assert from 'node:assert/strict';
import test from 'node:test';
import { outputHref, TeamCardOutputs } from '../web/team-agent-outputs.js';
import { TeamPage } from '../web/team-page.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('Team output tiles use the readable message, exact Notebook revision and release routes', () => {
  const file = { topic_id: 'topic', source_ref: { kind: 'message', id: 'message' } };
  assert.equal(outputHref({ kind: 'file', ...file }), '?topic=topic&message=message');
  assert.equal(outputHref({ kind: 'page', owner_scope: { kind: 'workspace', id: 'team' },
    source_ref: { kind: 'memory', id: 'page', revision: 3 } }), '?workspace=team&page=page&revision=3');
  assert.equal(outputHref({ kind: 'release', topic_id: 'releases', message_id: 'record' }),
    '?topic=releases&message=record');
  assert.equal(outputHref({ kind: 'release', topic_id: 'releases' }), '?topic=releases');
  assert.equal(outputHref({ kind: 'release' }), null);
  assert.equal(outputHref({ kind: 'payload', ...file, link: '/preview' }, 'https://fixture.example/'),
    'https://fixture.example/preview');
  assert.equal(outputHref({ kind: 'payload', ...file, link: 'javascript:void(0)' }, 'https://fixture.example/'),
    '?topic=topic&message=message');
});

test('direct Agent Outputs register All without a roster card and preserve other controls', async () => {
  const doc = miniDocument();
  const host = Object.assign(doc.byId('team'), { ownerDocument: doc });
  const row = { actor_id: 'agent' };
  const page = new TeamPage({ host, workspace: 'team', member: row.actor_id });
  const cards = new TeamCardOutputs({ host, workspace: 'team', read: async () => ({ items: [{
    ...row, outputs: [{ kind: 'file', title: 'Report', attachment: {}, topic_id: 'topic', message_id: 'file' }],
    releases: [],
  }] }) });
  const section = cards.section(page, row, 'Agent', { compact: true });
  host.append(section);
  await cards.load([row.actor_id]);
  const all = section.querySelector('.agent-card-all');
  assert.equal(all.textContent, 'All ›');
  assert.ok(section.querySelector('.file-tile'));
  const more = page.button(row, 'more', 'More', () => {});
  const buttons = page.buttons.get(row.actor_id);
  assert.equal(buttons.get('card-outputs'), all);
  assert.equal(buttons.get('more'), more);
});

test('Team previews retain unchanged links when the cursor or other section changes', async () => {
  const doc = miniDocument();
  const actor = {actor_id: 'agent'};
  const preview = {
    actor_id: actor.actor_id,
    outputs: [{kind: 'file', title: 'Report', attachment: {}, topic_id: 'topic', message_id: 'file'}],
    releases: [{release: 477, topic_id: 'releases', message_id: 'release-477'}],
    next_cursor: {as_of_ms: 1000, before: null},
  };
  const cards = new TeamCardOutputs({host: {ownerDocument: doc}, workspace: 'team',
    read: async () => ({items: [structuredClone(preview)]})});
  const section = cards.section({button: () => doc.createElement('button')}, actor, 'Agent');
  doc.byId('team').append(section);
  await cards.load([actor.actor_id]);

  const tile = section.querySelector('.file-tile');
  const release = section.querySelector('.agent-output-releases').children[0];
  tile.focus();
  preview.next_cursor.as_of_ms += 60_000;
  await cards.load([actor.actor_id]);
  assert.ok(tile.isConnected && doc.activeElement === tile, 'the focused tile survives a cursor-only refresh');
  assert.ok(release.isConnected, 'the release link survives a cursor-only refresh');

  preview.releases[0] = {release: 478, topic_id: 'releases', message_id: 'release-478'};
  await cards.load([actor.actor_id]);
  assert.ok(tile.isConnected && doc.activeElement === tile, 'changing releases leaves the tile focused');
  const updatedRelease = section.querySelector('.agent-output-releases').children[0];
  assert.equal(updatedRelease.href, '?topic=releases&message=release-478');

  preview.outputs[0].title = 'Revised report';
  await cards.load([actor.actor_id]);
  assert.equal(section.querySelector('.file-tile').getAttribute('aria-label'), 'Revised report');
  assert.ok(updatedRelease.isConnected, 'changing outputs leaves the release link in place');
});

test('a recent release appears once without hiding a newer release outside the tiles', async () => {
  const doc = miniDocument();
  const actor = { actor_id: 'agent' };
  const tile = { kind: 'release', title: 'Release 477', release: 477, topic_id: 'releases', message_id: 'release-477' };
  const other = { release: 478, topic_id: 'releases', message_id: 'release-478' };
  const output = { ...actor, outputs: [tile], releases: [tile, other] };
  const cards = new TeamCardOutputs({ host: { ownerDocument: doc }, workspace: 'team', read: async () => ({ items: [output] }) });
  const section = cards.section({ button: () => doc.createElement('button') }, actor, 'Agent');
  await cards.load([actor.actor_id]);
  assert.equal(section.querySelector('.file-tile').href, '?topic=releases&message=release-477');
  assert.equal(section.querySelector('.agent-output-releases').children[0].textContent, 'Releases today: 478');
  output.releases = [tile];
  await cards.load([actor.actor_id]);
  assert.equal(section.querySelector('.agent-output-releases'), null);
});

test('folded Outputs counts a release outside the tile limit once', async () => {
  const doc = miniDocument();
  const actor = { actor_id: 'agent' };
  const release = { kind: 'release', title: 'Release 477', release: 477,
    topic_id: 'releases', message_id: 'release-477' };
  const notes = [1, 2, 3].map(revision => ({
    kind: 'page', title: 'Build note ' + revision, owner_scope: { kind: 'workspace', id: 'team' },
    source_ref: { kind: 'memory', id: 'note-' + revision, revision },
  }));
  const cards = new TeamCardOutputs({ host: { ownerDocument: doc }, workspace: 'team',
    read: async () => ({ items: [{ ...actor, outputs: [...notes, release], releases: [release] }] }) });
  const section = cards.section({ button: () => doc.createElement('button') }, actor, 'Agent', { compact: true });
  const view = cards.views.get(actor.actor_id);
  view.summary = doc.createElement('p');
  await cards.load([actor.actor_id]);
  assert.equal(view.summary.textContent, '4 · Note, Release');
  assert.equal(section.querySelector('.agent-output-releases').children[0].textContent, 'Releases today: 477');
});
