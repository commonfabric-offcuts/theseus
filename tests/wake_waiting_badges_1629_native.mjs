// Run from the checkout being served, passing OUT and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['open-dossiers.mjs', 'dossier-list-row.mjs', 'rails.css']);
const fixture = fileURLToPath(new URL('./fixtures/ask_snooze_1588.py', import.meta.url));
await mkdir(out, { recursive: true });
const browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
const results = [];
try {
  for (const look of ['black', 'paper']) await exercise(look);
} finally {
  await browser.close();
  await writeFile(join(out, 'observations.json'), JSON.stringify(results, null, 2));
}
// Save both themes and both wake cycles even if the served build drops a badge.
for (const { look, steps } of results) {
  for (const { name, expected, badges } of steps) assert.deepEqual(badges, expected, look + ' ' + name);
}

async function exercise(look) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce',
    colorScheme: look === 'paper' ? 'light' : 'dark' });
  const report = { engine, look, steps: [], errors: [], commands: [] };
  results.push(report);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const command = request.postDataJSON();
    if (['ask.snooze', 'ask.unsnooze'].includes(command.kind)) report.commands.push(command.kind);
  });
  page.setDefaultTimeout(10000);
  const child = spawn('/usr/bin/python3', ['-IB', fixture]);
  const { control, exit, errors } = fixtureControl(child);
  const shot = name => page.screenshot({ path: join(out, look + '-' + name + '.png') });
  try {
    const { owner, ids } = await control({ method: 'prepare_rail' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(owner + '/?topic=t1&message=' + ids.long + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.assets = await verifyPencilBuild(page, build);
    const rail = page.locator('#things .things-sec[data-key=dossiers]');
    const toggle = rail.locator('.things-disclosure');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const header = page.locator('.topic-header-wait');
    const panel = page.locator('.for-you-window');
    const target = panel.locator('[data-dossier="' + ids.plain + '"] .ask-snooze');
    const wake = panel.locator('button[data-wake="' + ids.plain + '"]');
    const row = key => rail.locator('[data-open-dossier="' + ids[key] + '"]');
    const snapshot = async (name, awake) => {
      const total = awake ? 3 : 2;
      await header.and(page.locator('[aria-label="' + total + ' for you"]')).waitFor();
      await row('plain').locator('.open-dossier-detail').filter({ hasText: 'Waiting on you' })
        .waitFor({ state: awake ? 'visible' : 'hidden' });
      const { items } = await control({ method: 'rail' });
      const expected = [], badges = [], rows = [];
      for (const key of ['options', 'long', 'plain']) {
        const data = items.find(item => item.root_id === ids[key]);
        assert.equal(data.waits, key !== 'plain' || awake);
        assert.equal(data.unread, key === 'options' ? 2 : 0, key);
        const count = data.waits ? data.wait_counts.questions + data.wait_counts.to_accept : 0;
        expected.push(count);
        const actual = await row(key).evaluate(button => {
          const badge = button.closest('li').querySelector('.open-dossier-unread');
          const rect = badge.getBoundingClientRect(), style = getComputedStyle(badge);
          const swatch = document.createElement('span');
          swatch.style.backgroundColor = 'var(--highlight)';
          button.append(swatch);
          const gold = getComputedStyle(swatch).backgroundColor;
          swatch.remove();
          return { detail: button.querySelector('.open-dossier-detail').innerText, signal: badge.dataset.signal,
            count: badge.textContent, gold: style.backgroundColor === gold, color: style.backgroundColor,
            visible: rect.width > 0 && rect.height > 0 && style.visibility === 'visible' };
        });
        assert.equal(actual.detail.includes('Waiting on you'), Boolean(count));
        badges.push(actual.visible && actual.gold && actual.signal === 'waiting' ? Number(actual.count) : 0);
        rows.push({ key, unread: data.unread, ...actual });
      }
      assert.equal(expected.reduce((a, b) => a + b, 0), total);
      report.steps.push({ name, total, expected, badges, rows });
      console.log(engine, look, name, expected, badges);
      await shot(name);
    };
    await row('long').waitFor();
    await header.click();
    for (const turn of [1, 2]) {
      await target.click();
      await page.locator('dialog.ask-snooze-menu[open] button').first().click();
      await wake.waitFor();
      await snapshot('snoozed-' + turn, false);
      await wake.click();
      await target.waitFor();
      await snapshot('wake-' + turn, true);
    }
    assert.deepEqual(report.commands, ['ask.snooze', 'ask.unsnooze', 'ask.snooze', 'ask.unsnooze']);
    assert.deepEqual(report.errors, []);
  } catch (error) {
    await shot('error');
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
