// node tests/reply_placeholder_1448_native.mjs OUTPUT_DIRECTORY chromium|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const title = 'Which station should your morning train leave from if the oldest bridge is closed and the coach carrying the survey team arrives after noon?';
assert.equal(title.length, 140);
const build = pencilBuild(['card-replies.mjs', 'inline-composer.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [], faults = [];
let browser;

// Placeholder wrapping need not contribute to textarea.scrollHeight. Measure
// the text with the placeholder's own type in the available content box.
function measure(field) {
  const style = getComputedStyle(field), hint = getComputedStyle(field, '::placeholder');
  const width = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = field.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const probe = document.createElement('span');
  Object.assign(probe.style, { position: 'fixed', visibility: 'hidden', whiteSpace: 'pre',
    font: hint.font || style.font, letterSpacing: hint.letterSpacing, lineHeight: style.lineHeight });
  probe.textContent = field.placeholder;
  document.body.append(probe);
  const line = probe.getBoundingClientRect();
  probe.remove();
  return { placeholder: field.placeholder, label: field.getAttribute('aria-label'), value: field.value,
    visible: field.matches(':placeholder-shown'), width, height, textWidth: line.width, lineHeight: line.height,
    overflowX: field.scrollWidth - field.clientWidth, overflowY: field.scrollHeight - field.clientHeight };
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'station-reports';
  const [topic] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Station reports', participants: [agent] }] });
  assert.equal(topic.status, 'committed');
  const question = body => control({ method: 'agent_message', operation_id: randomUUID(), topic_id, sender: agent,
    source: 'topic', whole_topic: true, body, post_args: {
      intent: 'ask', addressees: [actor], divergence_reason: 'An unnamed station question.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [
        { actor_id: actor, text: body, options: ['North station', 'South station'], default: 'North station', reason: null },
      ] },
    } });
  const other = await question('Which station should be first?');
  const ask = await question(title);
  for (const receipt of [other, ask]) assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    const key = [engine, width, look].join('-'), phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => faults.push(error.message));
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      // Switch with the dock loaded, just as when choosing an unnamed Ask.
      const choose = async mode => {
        const button = page.locator('.dock-view-button[data-view=' + mode + ']:visible');
        if (!await button.isVisible()) await page.locator('#things-open').click();
        await button.click();
        await page.locator('.dock-view-button[data-view=' + mode + '][aria-pressed=true][aria-disabled=false]').first()
          .waitFor({ state: 'attached' });
      };
      await choose('feed');
      await page.locator('button[data-open-dossier="' + ask.result.message_id + '"]').first().waitFor({ state: 'attached' });
      await choose('one');
      const select = async id => {
        const row = page.locator('button[data-open-dossier="' + id + '"]:visible').first();
        if (!await row.isVisible() && await page.locator('#things-open[aria-expanded=false]').isVisible()) await page.locator('#things-open').click();
        await row.click();
        await page.locator('[data-center-dossier][data-dossier="' + id + '"]').waitFor();
      };
      await select(other.result.message_id);
      await select(ask.result.message_id);
      if (await page.locator('#open-dossiers-popup').isVisible()) await page.keyboard.press('Escape');
      if (await page.locator('#things-close').isVisible()) await page.locator('#things-close').click();
      await page.locator('[data-center-dossier][data-dossier="' + ask.result.message_id + '"]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await verifyPencilBuild(page, build);
      if (!phone) await page.locator('#new-message').click();
      const sheet = page.locator('#inline-composer');
      const field = sheet.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]');
      for (let round = 1; round <= 2; ++round) {
        await sheet.getByRole('tab', { name: 'Reply', exact: true }).click();
        await field.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const result = { key, round, ...await field.evaluate(measure) };
        cases.push(result);
        console.log(JSON.stringify(result));
        if (round === 1) {
          await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
          await sheet.getByRole('tab', { name: 'Dossier', exact: true }).click();
        }
      }
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, engine + '.json'), JSON.stringify(cases, null, 2) + '\n');
}

assert.deepEqual(faults, []);
for (const row of cases) {
  assert.equal(row.placeholder, 'Write a reply…', row.key);
  assert.equal(row.label, 'Reply in ' + title, row.key);
  assert.equal(row.value, '');
  assert.ok(row.visible && row.textWidth > 0 && row.textWidth <= row.width && row.lineHeight <= row.height, JSON.stringify(row));
  assert.equal(row.overflowX, 0, row.key);
  assert.equal(row.overflowY, 0, row.key);
}
