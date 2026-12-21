// Run from the checkout being compared, with OUT, chromium|webkit and optionally --control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode] = process.argv.slice(2);
const before = mode === '--control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-cover.mjs', 'reply-stacks.mjs', 'stack-feed.mjs', 'reader.mjs']);
const how = '| Slot | Work |\n| --- | --- |\n| Now | Check the trail markers |\n| Next | Print the guide |';
const opening = 'Can we mark the newly opened trail?';
const samples = [
  { key: 'named', name: 'Trail map update' },
  { key: 'unnamed' },
  { key: 'settled', name: 'Trail map update', settled: 'The trail is open. Bring a map.' },
  { key: 'stands', name: 'Trail map update', stands: 'The map is ready. The guide goes to print tomorrow.' },
];
const report = { engine, before, build, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function setup(sample, actor, agent) {
  const topic = 'trail-' + sample.key;
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ridge trails', participants: [agent] }] });
  const post = (key, sender, body, extra) => commit({ method: 'agent_message', operation_id: topic + '-' + key,
    topic_id: topic, source: 'topic', sender, body, read: true, ...extra });
  const { message_id: root } = await post('root', actor, opening, {
    divergence_reason: 'A separate map review.' });
  const { message_id: reply } = await post('reply', agent, 'I will check the signs at both entrances.', {
    reply_to: root, reply_without_quote: 'The whole question is about the signs.', join: true });
  const act = (kind, sender, args) => commit({ method: 'stack_act', kind: 'stack.' + kind, sender,
    operation_id: topic + '-' + kind, message_id: root, args });
  if (sample.name) await act('name', actor, { name: sample.name });
  const sections = sample.settled ? { how, settled: sample.settled } : { how };
  await act('cover', agent, { nature: 'Build', stands: sample.stands ?? null, sections });
  return { topic, root, reply };
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const sample of samples) {
    const { topic, root, reply } = await setup(sample, actor, agent);
    const expected = sample.stands ? 'The map is ready.' : sample.settled ? 'The trail is open.' : sample.name || opening;
    for (const width of [390, 1280]) {
      const phone = width === 390, key = sample.key + '-' + width;
      const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
        isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
      page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => report.errors.push({ key, message: error.message }));
      const press = locator => phone ? locator.tap() : locator.click();
      const shot = async stage => {
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: join(output, key + '-' + stage + '.png') });
      };
      const inspect = async sheet => {
        await sheet.locator('.cover-now-step').waitFor();
        assert.equal(await sheet.locator('.cover-now-step').textContent(), 'Check the trail markers');
        const titles = await sheet.locator('.cover-heading .cover-brief').allTextContents();
        assert.deepEqual(titles, before && !sample.stands ? [] : [expected]);
        assert.equal(await sheet.locator('.cover-full-status').count(), Number(Boolean(sample.stands)));
        assert.match(await sheet.locator('.cover-deep-body').textContent(), /Print the guide/);
        return titles;
      };
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'black' : 'paper');
      const url = origin + '/?topic=' + topic;
      await page.goto(url);
      const card = page.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
      const titles = await inspect(card);
      const heading = page.locator('#messages .reply-stack[data-stack="' + root + '"] .stack-name').first();
      assert.equal(await heading.textContent(), sample.name || opening);
      if (!report.served) report.served = await verifyPencilBuild(page, build);
      await card.scrollIntoViewIfNeeded();
      await shot('feed');
      const toggle = card.locator('.cover-deep-toggle');
      await press(toggle);
      await card.locator('.cover-deep-body .cover-slot-detail').last().waitFor();
      if (sample.key === 'named') await shot('how');
      await press(toggle);
      await page.goto(url + '&message=' + reply);
      const reader = page.locator('#reader-cover');
      const line = reader.locator(':scope > summary');
      await line.waitFor();
      const summary = await line.locator('.reader-cover-words').textContent();
      assert.equal(summary, before && !sample.stands && !sample.settled ? 'Slot, Work · 2 rows' : expected);
      await shot('summary');
      for (let turn = 0; turn < 2; turn++) {
        await press(line);
        await inspect(reader.locator('.dossier-cover'));
        if (!turn) await shot('open');
        await press(line);
        assert.equal(await line.locator('.reader-cover-words').textContent(), summary);
      }
      report.cases.push({ key, titles, summary });
      await context.close();
    }
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}
