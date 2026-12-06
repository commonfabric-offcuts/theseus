import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [];
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const workspace = { workspace_id: 'w1' };
  const topics = [
    { id: 'next-ready', title: 'Make the Reader open at the saved place' },
    { id: 'next-companion', title: 'Remember how many release days are shown' },
  ];
  const auditor = 'fixture-landing-auditor';
  const landingCommand = numbers => ['/usr/bin/python3', '-I', '/fixture/tools/landing/land_detached.py',
    '/fixture/work/' + numbers.join('-') + '-land'];
  await control({ method: 'coordinator', coordinator: agent, operation_id: 'group-preview-coordinator' });
  await control({ method: 'pipeline_review_roles', ...workspace });
  for (const topic of topics) {
    await control({ method: 'light_outcome', outcome: workspace.workspace_id, exists: true, topic });
  }
  let serial = 0;
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const options = async () => (await view('pipeline', { ...workspace, section: 'now' })).facts.release_options;
  async function pipeline(kind, target, args, sender, at_ms) {
    const response = await control({ method: 'pipeline', operation_id: 'group-preview-' + ++serial,
      kind: 'pipeline.' + kind, target, args, sender, at_ms, ...workspace });
    assert.equal(response.status, 'committed', JSON.stringify(response));
    return response.result;
  }

  const base = 'a'.repeat(40);
  await pipeline('configure', workspace, { enabled: true, ships_in_releases: true });
  const stages = [
    { stage_id: 'build', name: 'Build' }, { stage_id: 'review', name: 'Review' },
    { stage_id: 'wait', name: 'Wait' }, { stage_id: 'combine', name: 'Combine', scope: 'release' },
    { stage_id: 'checks', name: 'Checks', scope: 'release' },
  ];
  await pipeline('stages_set', workspace, { stages });

  const pieces = [];
  for (const topic of topics) {
    const { number } = await pipeline('item_add', workspace, { title: topic.title, section: 'now',
      size: 'small', sources: [{ note: 'Synthetic bookshop release preview.' }] });
    const target = await pipeline('piece_start', workspace, { numbers: [number], topic_id: topic.id, stage_id: 'build' });
    pieces.push({ number, topic: topic.id, target: { piece_id: target.piece_id } });
  }

  // Three completed releases provide a real three-minute forecast from Core.
  const historyTopic = 'shipped-repairs';
  const earlier = Date.now() - 3_600_000;
  const recordRelease = (release, commit, items, ms) => control({ method: 'targets', kind: 'release',
    operation_id: 'group-preview-release-' + release,
    record: { release, commit, items, source: 'backfill', deployed_at: new Date(ms).toISOString().replace('Z', '+00:00') } });
  await recordRelease(426, '6'.repeat(40), [], earlier - 60_000);
  await control({ method: 'light_outcome', outcome: workspace.workspace_id, exists: true,
    topic: { id: historyTopic, title: 'Previously shipped bookshop repairs' } });
  for (const [index, commit] of ['7'.repeat(40), '8'.repeat(40), base].entries()) {
    const ms = earlier + index * 300_000;
    const { number } = await pipeline('item_add', workspace, { title: 'Earlier bookshop repair',
      section: 'now', size: 'small', sources: [{ note: 'Synthetic release history.' }] });
    const { piece_id: built } = await pipeline('piece_start', workspace,
      { numbers: [number], topic_id: historyTopic, stage_id: 'wait' }, actor, ms);
    const { piece_id: released, release_number } = await pipeline('combine', workspace,
      { piece_ids: [built], topic_id: historyTopic, commit_sha: commit }, actor, ms);
    const target = { piece_id: released };
    await pipeline('stage_enter', target, { stage_id: 'checks', left_outcome: 'approved' }, actor, ms + 60_000);
    await pipeline('piece_finish', target, {}, actor, ms + 180_000);
    await recordRelease(release_number, commit, [number], ms + 180_000);
  }
  async function approve(piece, head) {
    await pipeline('freeze', piece.target, { base_commit: base, head_commit: head, files: ['web/fixture.mjs'] });
    await pipeline('stage_enter', piece.target, { stage_id: 'review', left_outcome: 'passed' });
    await pipeline('stage_enter', piece.target, { stage_id: 'wait', left_outcome: 'approved' });
    const { observation } = await view('pipeline_landing_path', piece.target);
    await pipeline('landing_path_record', piece.target, { path: 'ordinary', refusal: null, base_commit: base,
      candidate_commit: head, carry_commit: head, guarded_paths: [], evidence_required: ['Whole Node suite comparison'],
      blocking_waiters: [], observation }, agent);
    await pipeline('landing_path_compare', piece.target, { base_commit: base, candidate_commit: head,
      carry_commit: head, observation, status: 'passed', reason: null }, agent);
    const result = await control({ method: 'agent_message', operation_id: 'group-preview-verdict-' + piece.number,
      sender: auditor, source: 'topic', join: true, topic_id: piece.topic, addressees: [agent], intent: 'tell',
      body: `(codex) ship item ${piece.number}, round 1 at ${head}`,
      divergence_reason: 'Exact-head review for the group fixture.' });
    assert.equal(result.status, 'committed');
    const proof = await view('pipeline_landing_path', piece.target);
    assert.deepEqual(proof.offer?.audit, { message_id: result.result.message_id, revision: 1 });
    await pipeline('landing_path_offer', piece.target, { base_commit: base, carry_commit: head,
      audit: proof.offer.audit, argv: landingCommand([piece.number]) }, agent);
  }

  await approve(pieces[0], 'b'.repeat(40));
  const awaiting = await options();
  assert.ok(awaiting.single.token);
  assert.equal(awaiting.group.blocker, 'companion_approval');
  assert.deepEqual(awaiting.group.approval_pending_items, [pieces[1].number]);

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME_FOR_TESTING });
  const url = origin + '/?pipeline=w1';
  async function display(width, colorScheme, phase, verify) {
    const page = await browser.newPage({ viewport: { width, height: 940 }, colorScheme, reducedMotion: 'reduce' });
    try {
      if (colorScheme === 'light') await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const traffic = [], pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') traffic.push(request.postDataJSON().name);
      });
      await page.goto(url);
      const block = page.locator('section[aria-label="Next release"]');
      await block.waitFor();
      await verify(page, block);
      assert.deepEqual(pageErrors, []);
      assert.equal(await block.evaluate(el => el.scrollWidth <= el.clientWidth), true, 'release options fit the card');
      assert.equal(traffic.includes('pipeline_item'), false, 'the comparison opens without per-item reads');
      await block.screenshot({ path: join(output, [phase, width, colorScheme].join('-') + '.png') });
      observations.push({ phase, width, colorScheme, traffic });
    } finally { await page.close(); }
  }

  await display(390, 'light', 'waiting', async (_page, block) => {
    assert.ok(await block.getByText(`Waiting for ${pieces[1].number}’s approval.`).isVisible());
    assert.equal(await block.getByText(/^Live about /).count(), 1);
    assert.equal(await block.getByRole('button', { name: 'Choose ship the ready fix now' }).isEnabled(), true);
    assert.equal(await block.getByRole('button', { name: 'Choose ship the proposed group' }).count(), 0);
  });

  await approve(pieces[1], 'c'.repeat(40));
  const sources = [];
  for (const piece of pieces) {
    sources.push((await view('pipeline_landing_path', piece.target)).release_group_source);
  }
  const numbers = pieces.map(piece => piece.number);
  await pipeline('release_group_record', workspace, { piece_ids: pieces.map(piece => piece.target.piece_id),
    sources, base_commit: base, candidate_commit: 'd'.repeat(40), comparison_sha256: 'f'.repeat(64),
    fallback_at_ms: Date.now() + 600_000 }, agent);
  const checked = await options();
  assert.ok(checked.single.token && checked.group.token);
  assert.ok(checked.single.estimated_live_ms > Date.now());
  assert.equal(checked.single.estimated_live_ms, checked.group.estimated_live_ms);

  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    await display(width, theme, 'comparison', async (_page, block) => {
      assert.ok(await block.getByText('1 fewer deploy if grouped').isVisible());
      assert.equal(await block.getByText(/^Live about /).count(), 2);
      assert.ok(await block.getByText(new RegExp(`^If the group isn’t cleared to merge by .+, ship ${numbers[0]} on its own\\.$`)).isVisible());
      assert.equal(await block.getByRole('button', { name: 'Choose ship the proposed group' }).isEnabled(), true);
    });
  }
  await display(1280, 'light', 'choice', async (page, block) => {
    await block.getByRole('button', { name: 'Choose ship the proposed group' }).click();
    await block.getByText(/You chose the proposed group/).waitFor();
    assert.equal((await options()).selected.option, 'group');
    const { message_id: offer } = await pipeline('release_group_offer', workspace,
      { topic_id: pieces[0].topic, argv: landingCommand(numbers) }, agent);
    await page.reload();
    const link = block.getByRole('link', { name: 'Open the landing offer' });
    await link.waitFor();
    const chosen = block.locator('.pl-release-chosen');
    assert.ok(await chosen.getByText('✓ Chosen', { exact: true }).isVisible());
    assert.equal(await chosen.getByRole('button').count(), 0);
    assert.notEqual(await chosen.evaluate(el => getComputedStyle(el).borderColor),
      await block.locator('article').first().evaluate(el => getComputedStyle(el).borderColor));
    const query = new URL(await link.getAttribute('href'), url).searchParams;
    assert.equal(query.get('topic'), pieces[0].topic);
    assert.equal(query.get('message'), offer);
  });
  const offered = await options();
  await pipeline('release_group_merge_gate', workspace,
    { action: 'admit', message_id: offered.selected_offer.message_id }, agent);
  await display(390, 'light', 'merge-admitted', async (_page, block) => {
    assert.ok(await block.getByText(/Cleared to merge\. It goes live once the landing check passes\./).isVisible());
    assert.equal(await block.getByRole('button').count(), 0);
    assert.ok(await block.getByRole('link', { name: 'Open the landing offer' }).isVisible());
  });
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ observations, ended, fixtureErrors: errors() }, null, 2) + '\n');
}
