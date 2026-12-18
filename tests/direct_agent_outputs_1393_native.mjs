import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const fixture = fixtureControl(child);
const errors = [], visits = [];
let browser, page;
try {
  const { origin, agent, actor } = await fixture.control({ method: 'ready' });
  // The agent belongs to the outcome and t1, but has no card in the conversation roster.
  const name = 'Ferry map.png';
  const post = await fixture.control({ method: 'agent_message', sender: agent, operation_id: '1393-map',
    topic_id: 't1', source: 'topic', member: true, join: true, addressees: [actor], intent: 'tell',
    divergence_reason: 'The ferry map is a separate deliverable.',
    body: 'A map of the ferry routes.', attachments: [{ name, png: [640, 480] }] });
  assert.equal(post.status, 'committed', JSON.stringify(post));

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  context.setDefaultTimeout(10000);
  const open = async url => {
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.stack ?? error.message));
    await page.goto(origin + url);
  };
  const check = async route => {
    const day = page.locator(`[data-agent-view="${agent}"]`);
    const outputs = day.locator('.agent-card-outputs');
    const all = outputs.getByRole('button', { name: 'All ›', exact: true });
    const history = page.locator('.agent-card-output-sheet[open]');
    const tile = host => host.locator('.file-tile[aria-label="' + name + '"]');
    await outputs.getByRole('heading', { name: 'Outputs', exact: true }).waitFor();
    await tile(outputs).waitFor();
    assert.equal(await all.getAttribute('data-team-member'), agent);
    await page.screenshot({ path: join(output, route + '.png') });
    for (let visit = 0; visit < 2; visit++) {
      await all.click();
      await tile(history).waitFor();
      if (route === 'direct' && !visit) await page.screenshot({ path: join(output, 'history.png') });
      await history.getByRole('button', { name: 'Close', exact: true }).click();
      await history.waitFor({ state: 'detached' });
      await all.and(page.locator(':focus')).waitFor();
    }
    assert.deepEqual(errors, []);
    visits.push(route);
  };
  const link = '/?conversation=w1&member=' + encodeURIComponent(agent);
  await open(link);
  await check('direct');
  await open(link);
  await check('reopen');

  await open('/?topic=t1');
  await page.getByRole('tab', { name: 'Agents', exact: true }).click();
  const pill = page.locator(`[data-team-actor="${agent}"] button[data-team-action="agent"]`);
  await pill.click();
  await check('gallery');
  await page.getByRole('button', { name: '‹ Agents', exact: true }).click();
  await pill.and(page.locator(':focus')).waitFor();
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) errors.push(...await page.locator('.notice:visible').allTextContents());
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  const fixtureExit = await fixture.exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, visits, errors, fixtureExit }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, fixture.errors());
}
