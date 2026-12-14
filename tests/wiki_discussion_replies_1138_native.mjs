import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { project_name: projectName } = await control({ method: 'wiki_frame_setup', discussions: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
  const frame = page.locator('.wiki-page-frame');
  let refusedOriginBaseline = false;
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (!refusedOriginBaseline && name === 'changes' && args.scope?.id === 'wiki-long-subtitle') {
      refusedOriginBaseline = true;
      await route.abort('failed');
    } else await route.continue();
  });

  // The same Wiki can hold facts from its own topic and from another topic.
  for (const { pageName, field, topic } of [
    { pageName: projectName + ' New ✓ done', field: 'Project observation 1', topic: 't1' },
    { pageName: 'West Pier New', field: 'Place observation 1', topic: 'wiki-long-subtitle' },
  ]) {
    await frame.getByRole('button', { name: pageName, exact: true }).click();
    await frame.getByRole('tab', { name: 'About', exact: true }).click();
    const button = page.getByRole('button', { name: 'Discuss ' + field, exact: true });
    const row = frame.locator('[data-fact-row]').filter({ has: button });
    const posted = await control({
      method: 'wiki_frame_discuss', fact_id: await row.getAttribute('data-fact-row'), topic_id: topic,
    });
    assert.equal(posted.status, 'committed');
    await button.click();
    const discussion = row.locator('.wiki-discussion');
    const list = discussion.locator('.wiki-discussion-messages');
    await list.getByText('Another participant added a discussion.', { exact: true }).waitFor();
    const composer = discussion.getByRole('textbox', { name: 'Reply about ' + field + '…' });
    const writing = 'Keep this draft while the CLI replies arrive.';
    await composer.fill(writing);
    const original = await composer.elementHandle();

    const reply = 'CLI reply without a subject.';
    const first = await control({ method: 'wiki_frame_cli_reply', parent: posted.result.message_id, body: reply });
    await list.getByText(reply, { exact: true }).waitFor();
    const nested = 'Nested CLI reply without a subject.';
    await control({ method: 'wiki_frame_cli_reply', parent: first.message_id, body: nested });
    await list.getByText(nested, { exact: true }).waitFor();
    // A reply arriving keeps a held link's press, and the words being selected.
    const sourced = await control({ method: 'wiki_frame_cli_reply', parent: first.message_id,
      body: 'See the [staff report](https://example.test/report).' });
    const link = list.getByRole('link', { name: /staff report/ }).last();
    await link.waitFor();
    await link.scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      window.linkPresses = 0;
      window.keepPress = event => { if (event.target.closest('a')) { window.linkPresses += 1; event.preventDefault(); } };
      document.addEventListener('click', window.keepPress, true);
    });
    const held = await link.boundingBox();
    await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
    await page.mouse.down();
    const late = 'A reply that lands during a press.';
    try {
      await control({ method: 'wiki_frame_cli_reply', parent: sourced.message_id, body: late });
      await list.getByText(late, { exact: true }).waitFor();
    } finally { await page.mouse.up(); }
    assert.equal(await page.evaluate(() => window.linkPresses), 1, 'a held link keeps its press when a reply arrives');
    await page.evaluate(() => document.removeEventListener('click', window.keepPress, true));
    const words = await list.innerText();
    assert.ok(words.indexOf(reply) < words.indexOf(nested));
    assert.equal(await button.textContent(), '💬 1');
    assert.equal(await composer.evaluate((element, before) => element === before, original), true);
    assert.equal(await composer.inputValue(), writing);
    await composer.fill('');
    await composer.press('Escape');
    await discussion.waitFor({ state: 'detached' });
  }
  assert.equal(refusedOriginBaseline, true);
  assert.deepEqual(pageErrors, []);
  console.log(`${engine}: Same-topic and cross-topic CLI replies appeared live, in order, with drafts and counts preserved.`);
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}
