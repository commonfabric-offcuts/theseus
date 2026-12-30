// Run this driver against both builds from their respective repository roots.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { pieceTopic } from './posting_seed.mjs';
import { spokenTime } from '../web/times.mjs';

const [output, side, engine = 'chromium'] = process.argv.slice(2);
assert.ok(['control', 'head'].includes(side));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['pipeline.mjs', 'topic-state.mjs']);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { side, engine, checks: [], errors: [] };
const workspace = { workspace_id: 'w1' }, title = 'Release pipeline';
let serial = 0, browser;
async function pipeline(kind, target, args) {
  const receipt = await control({ method: 'pipeline', operation_id: 'rail-work-' + ++serial, kind, target, args });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

try {
  const facts = await control({ method: 'ready' });
  await pipeline('pipeline.configure', workspace, { enabled: true, title });
  await pipeline('pipeline.stages_set', workspace, { stages: [{ stage_id: 'build', name: 'Build' }] });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(facts.origin + '/?pipeline=w1');
  await page.locator('body[data-ready=true]').waitFor();
  report.assets = await verifyPencilBuild(page, build);

  const rail = page.locator('#pipeline-links');
  async function check(stage, active) {
    const { pipeline: row } = await control({ method: 'agent_view', actor: facts.actor, name: 'pipeline_row', args: workspace });
    assert.equal(row.title, title);
    if (active) {
      assert.equal(row.work?.observed, true);
      assert.equal(row.work.by, facts.agent);
      assert.ok(Number.isSafeInteger(row.work.seen_ms));
    } else assert.equal(row.work, null);
    const detail = active && side === 'head' ? facts.agent + ' · ' + spokenTime(row.work.seen_ms, 'short') : '';
    const text = active ? title + ' · ' + detail : title;
    const link = rail.getByRole('link', { name: text.trim(), exact: true });
    await link.waitFor();
    assert.equal(await link.textContent(), text);
    assert.equal(await link.getAttribute('aria-current'), 'page');
    assert.equal(await link.getAttribute('data-href'), '?pipeline=w1');
    assert.equal(await link.locator('.topic-work[aria-hidden=true]').count(), Number(active));
    assert.deepEqual(await link.locator('.sr-only').allTextContents(), active ? [' · ' + detail] : []);
    report.checks.push({ stage, work: row.work, text, accessible: await link.ariaSnapshot() });
    await page.screenshot({ path: join(output, stage + '.png') });
  }

  await check('initial', false);
  for (const pass of [1, 2]) {
    const { number } = await pipeline('pipeline.item_add', workspace, {
      title: 'Check ' + pass, section: 'now', size: 'small', sources: [{ note: 'Pipeline work' }],
    });
    const topic_id = await pieceTopic(control, facts, 'work-' + pass, 'Build check ' + pass);
    await pipeline('pipeline.piece_start', workspace, { numbers: [number], topic_id, stage_id: 'build' });
    await check('observed-' + pass, true);
    await pipeline('pipeline.item_move', { ...workspace, number }, { section: 'later', note: 'Set aside after checking.' });
    await check('idle-' + pass, false);
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.stopped = await exit;
  report.stderr = errors();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(report.stopped, { code: 0, signal: null });
  assert.equal(report.stderr, '');
}
