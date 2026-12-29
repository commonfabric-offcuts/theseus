// Exercise the built app's fresh app.mjs runs, including its actual bootstrap
// and the outline's in-place navigation. Hold only the Add fact response.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--media', '--knowledge-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const held = Promise.withResolvers(), release = Promise.withResolvers();
let browser, page;
try {
  const { origin, actor } = await control({ method: 'ready' });
  await control({ method: 'knowledge_seed' });
  await control({ method: 'navigation_topics', topics: [{ id: 't2', title: 'Second harbor' }] });
  const total = async () => (await control({ method: 'agent_view', actor, name: 'knowledge', args: { topic_id: 't1' } })).current_count;
  const before = await total();
  browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  page.setDefaultTimeout(9000);
  const sent = [], failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    if (command.kind !== 'knowledge.add') return route.continue();
    sent.push(command);
    const response = await route.fetch();
    held.resolve(await response.json());
    await release.promise;
    await route.fulfill({ response });
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('#messages .message-card').first().waitFor();
  const outline = await page.locator('#outline').elementHandle();
  const dialog = page.getByRole('dialog', { name: 'Add a fact' });
  const open = async () => {
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    // The shelves change height as they arrive. Wait for the topic facts
    // and use the keyboard to avoid clicking a moving target in WebKit.
    const allFacts = page.locator('.knowledge-all-facts').filter({ hasText: 'by subject' });
    await allFacts.waitFor();
    await allFacts.press('Enter');
    await page.getByRole('button', { name: '＋ Add a fact' }).click();
    await dialog.waitFor();
  };
  const move = async id => {
    const toggle = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure').first();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await page.locator('#outline a.nav-item[data-topic-id=' + id + ']').first().click();
    await page.waitForFunction(id => new URL(location.href).searchParams.get('topic') === id &&
      document.body.dataset.ready === 'true' && document.querySelector('#messages .message-card'), id);
    assert.ok(await outline.evaluate(node => node === document.getElementById('outline')), 'navigation stayed in the same tab document');
  };
  await open();
  const words = 'One held observation for ' + engine;
  await dialog.getByLabel('Subject', { exact: true }).fill('Tides');
  await dialog.getByLabel('Fact', { exact: true }).fill(words);
  await dialog.getByLabel('Source type').selectOption('url');
  await dialog.getByLabel('Source URL').fill('https://example.org/tide');
  await dialog.getByRole('button', { name: 'Add fact', exact: true }).click();
  const receipt = await Promise.race([held.promise, page.waitForTimeout(9000).then(() => null)]);
  assert.equal(receipt?.status, 'committed');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 600 });
  await move('t2');
  await move('t1');
  await open();
  assert.equal(await dialog.getByLabel('Fact', { exact: true }).inputValue(), words, 'returning to A must recover the pending fact');
  await dialog.getByRole('button', { name: 'Check fact', exact: true }).click();
  release.resolve();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(sent.map(command => command.operation_id), [receipt.operation_id]);
  assert.equal(await total(), before + 1);
  assert.deepEqual(failures, []);
  console.log('PASS', engine, 'Add fact, Escape, A → B → A, Check fact, one command and one committed fact');
} catch (error) {
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  release.resolve();
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
