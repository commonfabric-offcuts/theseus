// Run against each checkout's web build and isolated Core. Supply OUT [control|candidate] [filter].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode = 'candidate', filter = ''] = process.argv.slice(2);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = fileURLToPath(new URL('./fixtures/coming_up_1641.py', import.meta.url));
const build = pencilBuild(['for-you-snoozed.mjs', 'for-you-window.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });

async function exercise(browser, key, width, look) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', fixture]);
  const { control, exit, errors } = fixtureControl(child);
  const snapshot = () => control({ method: 'snapshot' });
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
  page.setDefaultTimeout(8000);
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
  const fold = panel.locator('.for-you-snoozed');
  const shot = tag => page.screenshot({ path: join(out, key + '-' + tag + '.png') });
  const report = { mode, key, errors: [], commands: [], receipts: [] };
  page.on('pageerror', error => report.errors.push(error.message));
  const press = el => phone ? el.tap() : el.click();
  const row = what => fold.locator('.snoozed-row').filter({ hasText: what });
  const place = (el, block = 'center') => el.evaluate((e, block) => e.scrollIntoView({ block }), block);
  const opener = page.locator(phone ? '#phone-for-you[aria-haspopup=dialog]' : '.topic-header-wait');
  const notices = panel.locator('.for-you-action-notice');
  page.on('request', req => {
    if (req.url().endsWith('/api/command')) {
      const cmd = req.postDataJSON();
      if (/^(action[.]|wiki[.]|ask[.]unsnooze|message[.]choose)/.test(cmd.kind)) report.commands.push(cmd);
    }
  });
  try {
    const { origin, ids, upcoming, waiting } = report.initial = await snapshot();
    assert.equal(waiting, 2);
    assert.equal(upcoming.total, 9);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.build = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await press(opener);
    const heading = fold.locator('h3 button');
    await heading.filter({ hasText: mode === 'control' ? 'Snoozed · 1' : 'Coming up · 9' }).waitFor();
    const tally = panel.locator('.for-you-arrival-count');
    // The scoped count can briefly show 2+ during the first page refresh.
    await tally.filter({ hasText: /^ · 2$/ }).waitFor({ state: 'attached' });
    await place(heading, 'start');
    await shot('fold');
    if (mode === 'control') {
      assert.equal(await notices.count(), 0);
      assert.equal(await fold.locator('[data-wake]').count(), 1);
      return;
    }
    const waitingMark = fold.locator('.upcoming-wait').first();
    report.waitingColor = await waitingMark.evaluate(el => getComputedStyle(el).color);
    assert.equal(report.waitingColor, look === 'black' ? 'rgb(240, 207, 142)' : 'rgb(128, 91, 25)');
    await place(fold.locator('.snoozed-row:has([data-wake])'), 'start');
    await shot('timers');
    await place(row('Check the lamp timers'), 'start');
    report.waitingLines = await fold.locator('.upcoming-wait').evaluateAll(labels =>
      labels.map(label => new Set([...label.getClientRects()].map(rect => rect.top)).size));
    assert.deepEqual(report.waitingLines, [1, 1]);
    await shot('waiting');
    await press(row('Update the forecast').locator('.upcoming-more'));
    await place(row('Update the forecast'));
    await shot('menu');
    if (phone) {
      for (const box of await fold.locator('.upcoming-menu button:visible').evaluateAll(nodes =>
        nodes.map(b => [b.offsetWidth, b.offsetHeight]))) assert.ok(box.every(n => n >= 44), JSON.stringify(box));
    }
    await press(row('Update the forecast').locator('.upcoming-more'));
    await place(notices.first(), 'start');
    await shot('notices');
    const names = await fold.locator('.snoozed-row strong').allTextContents();
    assert.deepEqual(names, upcoming.items.map(i => i.what));
    assert.equal(await fold.locator('.upcoming-wait').count(), 2);
    assert.equal(await notices.count(), 2);
    assert.match(await notices.nth(1).innerText(), /Check the tide is done · neon/);
    assert.match(await notices.first().innerText(), /Read the buoy failed · Show why/);
    assert.equal(await row('Harbor routes wiki').locator('.upcoming-run').count(),
      Number(upcoming.items.find(i => i.kind === 'wiki').can_ask_again === true));
    report.controls = await fold.locator('button:visible').evaluateAll(nodes =>
      nodes.map(b => [b.textContent, b.offsetWidth, b.offsetHeight]));
    if (phone) for (const [, w, h] of report.controls) assert.ok(w >= 44 && h >= 44, JSON.stringify(report.controls));
    assert.equal(await panel.evaluate(p => p.scrollWidth <= p.clientWidth + 1), true);
    await press(heading);
    assert.equal(await heading.getAttribute('aria-expanded'), 'false');
    await press(heading);
    const mutate = async (button, kind) => {
      const receipt = page.waitForResponse(r => r.url().endsWith('/api/command') &&
        r.request().postDataJSON().kind === kind).then(r => r.json());
      const [, answer] = await Promise.all([press(button), receipt]);
      report.receipts.push(answer);
      assert.equal(answer.status, 'committed', JSON.stringify(answer));
      assert.equal(answer.recorded, true);
      return answer.result;
    };
    const slot = (page, name) => page.items.find(i => i.target.root_id === ids[name] || i.target.wiki_id === ids[name]);
    const run = await mutate(row('Update the forecast').locator('.upcoming-run'), 'action.run');
    assert.equal(run.root_id, ids.run);
    assert.equal(run.by, 'owner');
    assert.equal(slot((await snapshot()).upcoming, 'run').next_ms, slot(upcoming, 'run').next_ms);
    const openMenu = async text => {
      await press(row(text).locator('.upcoming-more'));
      await row(text).locator('.upcoming-menu').waitFor();
      // On phones the menu can scroll under the opening touch. Exercise a
      // separate deliberate tap, outside Chromium's double-tap interval.
      if (phone) await page.waitForTimeout(550);
    };
    for (const [text, op] of [['Check the wind', 'skip'], ['Check the moorings', 'pause']]) {
      await openMenu(text);
      const result = await mutate(row(text).locator('.upcoming-' + op), 'action.schedule');
      assert.equal(result.root_id, ids[op]);
      await row(text).waitFor({ state: 'detached' });
      assert.ok(!slot((await snapshot()).upcoming, op));
    }
    const tell = await mutate(row('Compost suppliers research').locator('.upcoming-run'), 'wiki.tell_keeper');
    assert.equal(tell.wiki_id, ids.learns);
    assert.equal(slot((await snapshot()).upcoming, 'learns').next_ms, slot(upcoming, 'learns').next_ms);
    // On the Records-capable projection an unread Tell retires just
    // Run now. Pause and the original scheduled time remain available.
    if (slot(upcoming, 'keeps').can_ask_again) {
      // Scrolling the next Wiki into view can put its Run now under the
      // last tap. Chromium correctly suppresses a second tap at that spot.
      if (phone) await page.waitForTimeout(550);
      const records = await mutate(row('Harbor routes wiki').locator('.upcoming-run'), 'wiki.tell_keeper');
      assert.equal(records.wiki_id, ids.keeps);
      assert.deepEqual(report.commands.at(-1).args, { ask_again: true });
      await row('Harbor routes wiki').locator('.upcoming-run').waitFor({ state: 'detached' });
      assert.equal(slot((await snapshot()).upcoming, 'keeps').next_ms, slot(upcoming, 'keeps').next_ms);
    }
    await openMenu('Harbor routes wiki');
    await mutate(row('Harbor routes wiki').locator('.upcoming-pause'), 'wiki.update');
    await row('Harbor routes wiki').waitFor({ state: 'detached' });
    // Both copies must use the same in-flight choice even when Core has
    // not yet seen it. Inspect the DOM while the browser holds each request.
    report.held = [];
    await page.route('**/api/command', async route => {
      const cmd = route.request().postDataJSON();
      if (cmd.kind === 'message.choose') {
        const copies = await panel.locator('[data-choice-key]').evaluateAll((nodes, id) => nodes
          .filter(node => JSON.parse(node.dataset.choiceKey)[0] === id)
          .map(node => [...node.querySelectorAll('[data-option]')].map(button => button.disabled)), cmd.target.message_id);
        report.held.push(copies);
      }
      await route.continue();
    });
    for (const [text, op, option] of [['Check the lamp timers', 'confirm', 'Run'], ['Post the watch list', 'decline', 'Skip']]) {
      const choice = await mutate(row(text).locator('[data-option="' + option + '"]'), 'message.choose');
      assert.equal(choice.message_id, slot(upcoming, op).ask_id);
      assert.equal(choice.choice.option, option);
      assert.deepEqual(report.held.at(-1), [[true, true], [true, true]]);
      await row(text).waitFor({ state: 'detached' });
    }
    assert.equal((await snapshot()).waiting, 0);
    assert.equal(await tally.textContent(), '');
    const wake = await mutate(fold.locator('[data-wake]'), 'ask.unsnooze');
    assert.equal(wake.message_id, ids.wake);
    assert.equal((await snapshot()).waiting, 1);
    await fold.locator('[data-wake]').waitFor({ state: 'detached' });
    assert.equal(await tally.textContent(), ' · 1');
    await shot('settled');
    const reopen = async () => {
      if (!await heading.isVisible()) await press(opener);
      await heading.waitFor();
    };
    const notice = async (text, outcome) => {
      const seen = await mutate(notices.filter({ hasText: text }).locator('a'), 'action.notice_seen');
      assert.equal(seen.reply_id, ids[outcome + '_reply']);
      assert.equal((await snapshot()).notices.some(n => n.reply_id === seen.reply_id), false);
    };
    await notice('failed', 'failed');
    await page.locator('.cover-history-line .cover-action-detail:visible').filter({ hasText: 'The buoy is offline.' }).first().waitFor();
    await shot('history');
    await reopen();
    await notice('is done', 'done');
    await page.locator('#reader[open]').filter({ hasText: 'The tide peaks at noon.' }).waitFor();
    await shot('reply');
    await press(page.locator('#reader-close'));
    await page.locator('#reader[open]').waitFor({ state: 'detached' });
    await reopen();
    const sent = report.commands.length;
    await press(row('Update the forecast').locator('.upcoming-place'));
    await page.locator('.cover-action:focus, [data-schedule-action]:focus').first().waitFor();
    await shot('action');
    if (!phone) {
      const sheet = page.locator('#messages [data-cover-window-source="' + ids.run + '"]');
      await sheet.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      const floating = page.locator('.message-window[data-window-cover="' + ids.run + '"]');
      await floating.waitFor();
      await reopen();
      await press(row('Update the forecast').locator('.upcoming-place'));
      await floating.locator('[data-schedule-action="check"]:focus').waitFor();
      await shot('floating');
      await page.locator('[data-cover-window-reference="' + ids.run + '"] .message-window-return').press('Enter');
      await floating.waitFor({ state: 'detached' });
    }
    await reopen();
    await press(row('Send the forecast').locator('.upcoming-run'));
    await page.locator('.cover-action[data-phase="confirm"]:visible').filter({ hasText: 'This emails the crews.' }).first().waitFor();
    await shot('risk');
    await reopen();
    await press(row('Compost suppliers research').locator('.upcoming-place'));
    await page.waitForURL(url => url.searchParams.get('wiki') === ids.learns);
    await page.locator('#topic-knowledge:visible').waitFor();
    await shot('wiki');
    assert.equal(report.commands.length, sent);
    report.final = await snapshot();
    assert.deepEqual(report.final.notices, []);
    assert.deepEqual(report.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    report.problem = error.message;
    report.panel = await panel.allInnerTexts();
    report.current = await snapshot();
    await shot('failed');
    throw error;
  } finally {
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    await page.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

for (const engine of ['chromium', 'webkit']) {
  const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
      const key = [engine, width, look].join('-');
      if (new RegExp(filter).test(key)) await exercise(browser, key, width, look);
    }
  } finally { await browser.close(); }
}
