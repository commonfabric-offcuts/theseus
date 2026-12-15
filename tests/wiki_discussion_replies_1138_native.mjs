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
  const { origin, actor } = await control({ method: 'ready' });
  const { wiki, project_name: projectName } = await control({ method: 'wiki_frame_setup', discussions: true });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const contents = await view('knowledge_wiki_contents', { wiki_id: wiki });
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
  for (const { name, pageName, field, topic } of [
    { name: projectName, pageName: projectName + ' New ✓ done', field: 'Project observation 1', topic: 't1' },
    { name: 'West Pier', pageName: 'West Pier New', field: 'Place observation 1', topic: 'wiki-long-subtitle' },
  ]) {
    const pageId = contents.items.find(entry => entry.name === name).id;
    const { items } = await view('knowledge_page', { wiki_id: wiki, page_id: pageId, section: 'About' });
    const factId = items.find(fact => fact.field === field).fact_id;
    const posted = await control({
      method: 'wiki_frame_discuss', fact_id: factId, topic_id: topic,
    });
    assert.equal(posted.status, 'committed');
    await frame.getByRole('button', { name: pageName, exact: true }).click();
    await frame.getByRole('tab', { name: 'About', exact: true }).click();
    const prose = frame.locator('.wiki-section-prose');
    const button = prose.locator('[data-subject="fact:' + factId + '"]');
    const rejectReply = async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'editor_state' && args.source_ref?.kind === 'fact' && args.source_ref.id === factId) {
        await route.abort('failed');
      } else await route.fallback();
    };
    if (topic === 't1') await page.route('**/api/view', rejectReply);
    await button.click();
    const discussion = prose.getByRole('region', { name: 'Discussion about ' + field });
    const list = discussion.locator('.wiki-discussion-messages');
    await list.getByText('Another participant added a discussion.', { exact: true }).waitFor();
    const composer = discussion.getByRole('textbox', { name: 'Reply about ' + field + '…' });
    if (topic === 't1') {
      const opening = discussion.locator('.wiki-discussion-writing');
      const retry = opening.getByRole('button', { name: 'Retry', exact: true });
      await retry.waitFor();
      await page.unroute('**/api/view', rejectReply);
      await control({ method: 'wiki_frame_cli_reply', parent: posted.result.message_id, body: 'Arrived while the reply box was unavailable.' });
      await list.getByText('Arrived while the reply box was unavailable.', { exact: true }).waitFor();
      await opening.getByRole('status').waitFor();
      await retry.click();
      await composer.waitFor();
      await retry.waitFor({ state: 'detached' });
    }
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
    } finally { await page.mouse.up(); }
    assert.equal(await page.evaluate(() => window.linkPresses), 1, 'a held link keeps its press when a reply arrives');
    await list.getByText(late, { exact: true }).waitFor();
    await page.evaluate(() => document.removeEventListener('click', window.keepPress, true));
    const words = await list.innerText();
    assert.ok(words.indexOf(reply) < words.indexOf(nested));
    const total = topic === 't1' ? 6 : 5;
    await page.waitForFunction(({ control, total }) =>
      control.textContent === '💬 ' + total || control.getAttribute('aria-label')?.includes(', ' + total + ' messages,'),
      { control: await button.elementHandle(), total });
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
