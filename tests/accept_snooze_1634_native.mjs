// Run from the checkout under test with OUT chromium|webkit [--quick] [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...options] = process.argv.slice(2);
const before = options.includes('--before');
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const build = pencilBuild(['dossier-cover.mjs', 'for-you-window.mjs', 'for-you-snoozed.mjs', 'ask-snooze.mjs', 'stack-look.css']);
const results = [];
await mkdir(out, { recursive: true });
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function run(width, look) {
  const key = [engine, width, look].join('-'), phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
    colorScheme: look === 'paper' ? 'light' : 'dark', isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const result = { key, commands: [], steps: [], errors: [], leaving: [] };
  results.push(result);
  let navigating = false;
  page.setDefaultTimeout(10000);
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  page.on('pageerror', error => {
    if (engine === 'webkit' && navigating && /\/api\/(?:view|command) due to access control checks\.$/.test(error.message))
      result.leaving.push(error.message);
    else result.errors.push(error.message);
  });
  const press = target => phone ? target.tap() : target.click();
  const shot = async (label, target) => {
    await target.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, key + '-' + label + '.png') });
    result.steps.push(label);
  };
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
  const menu = page.locator('dialog.ask-snooze-menu[open]');
  const snoozed = panel.locator('.snoozed-row');
  async function navigate(url) {
    navigating = true;
    try {
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
    } finally { navigating = false; }
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await page.evaluate(() => document.fonts.ready);
  }
  async function showWindow() {
    const opener = phone ? page.locator('#phone-for-you[aria-haspopup=dialog]') : panel.locator('.floating-window-title');
    await opener.waitFor();
    if (!await panel.locator('.for-you-list').isVisible()) await press(opener);
    await panel.locator('.for-you-list').waitFor();
  }
  async function command(target, kind, id) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === kind),
      press(target),
    ]);
    const request = response.request().postDataJSON(), receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    assert.equal(request.target.message_id, id);
    assert.equal(receipt.result.message_id, id);
    result.commands.push({ kind, id, args: request.args });
    return request.args;
  }
  async function controls(host, label) {
    await host.locator('.cover-accept').waitFor();
    const buttons = await host.evaluate(el => [...el.querySelectorAll('button, a')].map(b => {
      const { x, y, width, height } = b.getBoundingClientRect();
      return { label: b.textContent.trim(), x, y, width, height };
    }).filter(b => b.width && b.height));
    result[label] = buttons;
    if (before) assert.equal(await host.locator('.ask-snooze').count(), 0);
    else {
      assert.deepEqual(buttons.map(b => b.label), ['👍 Accept', 'Reply…', 'Snooze']);
      for (const [i, a] of buttons.entries()) {
        assert.ok(a.x >= -1 && a.x + a.width <= width + 1, JSON.stringify(a));
        for (const b of buttons.slice(i + 1)) assert.ok(
          a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 ||
          a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1, JSON.stringify(buttons));
      }
    }
    await shot(label, host);
  }
  async function snooze(host, id) {
    await press(host.locator('.ask-snooze'));
    const saved = await command(menu.locator('button').filter({ hasText: /^In 1 hour/ }), 'ask.snooze', id);
    await menu.waitFor({ state: 'hidden' });
    return saved.until_ms;
  }
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { item, preview, note } = await fixture.control({ method: 'dossier-wait-counts', landing_note: true });
    const topic = origin + '/?topic=t1';
    const main = topic + '&message=' + note + '&land=dossier';
    const dossier = page.locator('#messages .reply-stack[data-stack="' + preview + '"] .cover-reader-wait.cover-payload');
    const strip = dossier.locator('.cover-payload-acceptance');
    const card = panel.locator('.for-you-list-row[data-dossier="' + preview + '"]');
    const actions = card.locator('.agent-card-wait-actions');
    await navigate(topic);
    result.served = await verifyPencilBuild(page, build);
    await controls(strip, 'dossier');
    const id = await dossier.getAttribute('data-cover-wait-source');
    assert.ok(id && id !== preview);
    await navigate(main);
    await showWindow();
    await controls(actions, 'for-you');
    const wake = async (until, label) => {
      await card.waitFor({ state: 'detached' });
      await snoozed.waitFor();
      assert.match(await snoozed.locator('strong').textContent(), /^.+: Review the revised mock$/);
      assert.match(await snoozed.locator('span').first().textContent(), /\d+:\d\d [AP]M · .+ · .+/);
      if (label) await shot(label, snoozed);
      const args = await command(snoozed.getByRole('button', { name: 'Wake now' }), 'ask.unsnooze', id);
      assert.equal(args.if_until_ms, until);
      await snoozed.waitFor({ state: 'detached' });
      await actions.getByRole('button', { name: '👍 Accept' }).waitFor();
      if (label === 'snoozed') await shot('woken', actions);
    };
    if (!before) {
      for (let i = 0; i < 2; i++) await wake(await snooze(actions, id), i ? null : 'snoozed');
      await navigate(topic);
      const until = await snooze(strip, id);
      await navigate(main);
      await showWindow();
      // A folded dossier can stop a feed jump at its summary. The snoozed
      // deliverable link must open the exact preview without waking it.
      const link = snoozed.locator('.upcoming-place');
      await link.waitFor();
      assert.equal(new URL(await link.getAttribute('href'), topic).searchParams.get('message'), id);
      await press(link);
      const exact = page.locator('#reader[open]').filter({ hasText: 'Review the revised mock' });
      await exact.waitFor();
      await shot('snoozed-preview', exact);
      await navigate(main);
      await showWindow();
      await wake(until, 'dossier-snoozed');
    }
    await navigate(topic + '&message=' + id);
    const reader = page.locator('#reader[open] #reader-cover');
    await reader.waitFor();
    if (!await reader.evaluate(element => element.open)) await press(reader.locator(':scope > summary'));
    const readerActions = reader.locator('.cover-payload-acceptance');
    await controls(readerActions, 'reader');
    if (!before) {
      await snooze(readerActions, id);
      await press(readerActions.locator('.cover-accept'));
      await reader.locator('.cover-payload-acceptance[data-state=done]').waitFor({ state: 'attached' });
      await reader.getByText('Accepted', { exact: true }).first().waitFor();
      await shot('accepted', reader);
    }
    await navigate(main);
    await showWindow();
    if (!before) {
      await panel.getByText('Color samples', { exact: true }).first().waitFor();
      assert.equal(await snoozed.count(), 0);
      assert.equal(await card.count(), 0);
    }
    assert.equal((await fixture.control({ method: 'record-dossier-preview-release', item })).recorded, true);
    const release = panel.locator('[data-release-item="' + item + '"]');
    const ok = release.getByRole('button', { name: 'OK', exact: true });
    await ok.waitFor();
    assert.equal(await release.locator('.ask-snooze').count(), 0);
    await shot('release', ok);
    assert.deepEqual(result.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    console.error(key, result.steps, result.commands, result.errors);
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  } finally {
    await context.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}
try {
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) {
    if (!options.includes('--quick') || width === 390 && look === 'paper') await run(width, look);
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify({ results, before, engine, version: browser.version() }, null, 2));
}
