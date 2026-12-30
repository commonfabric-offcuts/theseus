// Run from either checkout. The candidate exercises the same isolated Core as the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode = 'candidate', filter = ''] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const control = mode === 'control';
const build = pencilBuild(['for-you-window.mjs', 'wheelhouse.mjs', 'stack-look.css', 'ask-choice-controls.mjs',
  ...(control ? [] : ['ask-snooze.mjs', 'for-you-snoozed.mjs'])]);
const fixturePath = fileURLToPath(new URL('./fixtures/ask_snooze_1588.py', import.meta.url));
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const key = [engine, width, look].join('-');
    if (!key.includes(filter)) continue;
    await exercise(key, width, look);
    console.log(mode, key, 'passed');
  }
} finally { await browser.close(); }

async function exercise(key, width, look) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', fixturePath]);
  const fixture = fixtureControl(child);
  const run = method => fixture.control({ method });
  const report = { mode, key, commands: [], errors: [], steps: [] };
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  await context.addInitScript(value => {
    if (location.protocol === 'http:') localStorage.setItem('theseus-look', value);
  }, look);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const navigating = new Set();
  report.navigationCancellations = [];
  context.on('weberror', event => {
    const source = event.page(), error = event.error(), line = error.stack?.split('\n')[0] || error.message;
    if (engine === 'webkit' && navigating.has(source) &&
        line === 'Fetch API cannot load ' + new URL(source.url()).origin + '/api/view due to access control checks.')
      report.navigationCancellations.push(line);
    else report.errors.push(line);
  });
  context.on('request', req => {
    if (!req.url().endsWith('/api/command')) return;
    const command = req.postDataJSON();
    if (['ask.snooze', 'ask.unsnooze'].includes(command.kind)) report.commands.push(command);
  });
  const shot = async (label, target = page) => {
    await target.screenshot({ path: join(out, key + '-' + label + '.png') });
    report.steps.push(label);
  };
  const press = el => phone ? el.tap() : el.click();
  const button = (host, name) => host.getByRole('button', { name, exact: true });
  const menu = page.locator('dialog.ask-snooze-menu[open]');
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
  const header = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
  const fold = panel.locator('.for-you-snoozed');
  const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Snoozed until' }).getByRole('button', { name: 'Undo' });
  const openWindow = async () => {
    if (phone) await header.and(page.locator('[aria-haspopup=dialog]')).waitFor();
    await press(header);
    await panel.locator('.for-you-list').waitFor();
  };
  try {
    const { owner, artist, ids } = await run('ready');
    const topic = owner + '/?topic=t1';
    const feed = page.locator('.wh-wait[data-ask="' + ids.options + '"]');
    const row = panel.locator('[data-dossier="' + ids.options + '"]');
    const ready = async url => {
      navigating.add(page);
      try { await page.goto(url); }
      finally { navigating.delete(page); }
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const counts = async n => {
      await header.and(page.locator('[aria-label="' + (phone ? 'For you · ' + n : n + ' for you') + '"]')).waitFor();
      await page.locator('#outline-only-waiting .n').filter({ hasText: new RegExp('^' + n + '$') }).waitFor({ state: 'attached' });
      await page.locator('#outline a.nav-item[data-topic-id=t1] .rail-need').filter({
        hasText: new RegExp('^' + (n === 1 ? 'Ask' : n + ' Asks') + '$') }).waitFor({ state: 'attached' });
      await page.locator('.wh-status').filter({ hasText: n + ' questions for you' }).waitFor({ state: 'attached' });
      const view = await run('view');
      assert.equal(view.count, n);
      assert.equal(view.snoozed.count, 5 - n);
      report.steps.push('waiting ' + n);
    };
    await ready(topic);
    await feed.waitFor();
    report.served = await verifyPencilBuild(page, build);
    await counts(5);
    if (control) {
      assert.equal(await feed.locator('.ask-snooze').count(), 0);
      await openWindow();
      await row.waitFor();
      assert.equal(await row.locator('.ask-snooze').count(), 0);
      await ready(topic + '&message=' + ids.options);
      await page.locator('#reader[open]').waitFor();
      assert.equal(await page.locator('#reader .ask-snooze').count(), 0);
      assert.deepEqual(report.errors, []);
      return;
    }
    const chip = feed.locator('.ask-snooze');
    assert.equal(await chip.locator('svg').getAttribute('width'), '15');
    if (phone) {
      await press(chip);
      assert.ok(await menu.locator('button').evaluateAll(nodes => nodes.every(n => n.getBoundingClientRect().height >= 44)));
      assert.ok(await menu.evaluate(el => Math.abs(el.getBoundingClientRect().bottom - innerHeight) < 2));
      await press(button(menu, 'Cancel'));
    } else {
      await chip.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      assert.match(await menu.locator('button:focus').textContent(), /evening/);
      await page.keyboard.press('Escape');
      await chip.and(page.locator(':focus')).waitFor();
    }
    // Inspect the local clock boundary using real gestures without submitting a simulated deadline.
    const evening = new Date();
    for (const [hour, minute, label] of [[16, 59, 'This evening'], [17, 0, 'Tomorrow evening']]) {
      evening.setHours(hour, minute, 0, 0);
      await page.clock.setFixedTime(evening);
      await press(chip);
      assert.ok((await menu.locator('button').nth(1).textContent()).startsWith(label));
      if (phone) await press(button(menu, 'Cancel'));
      else await page.keyboard.press('Escape');
    }
    await page.clock.setFixedTime(new Date());
    assert.equal(report.commands.length, 0);
    await press(chip);
    if (!phone) {
      const anchor = await chip.boundingBox(), box = await menu.boundingBox();
      assert.ok(box.height < 350 && (box.y >= anchor.y + anchor.height || box.y + box.height <= anchor.y));
    }
    await shot('menu');
    await press(menu.locator('button').first());
    await feed.waitFor({ state: 'hidden' });
    await counts(4);
    const oneHour = new Date(report.commands[0].args.until_ms);
    const sameDay = oneHour.toDateString() === new Date(+oneHour - 3600000).toDateString();
    const notice = page.locator('.kept-dossier-toast [role=status]').filter({ hasText: 'Snoozed until' });
    await notice.waitFor();
    assert.match(await notice.textContent(), sameDay ? /^Snoozed until \d/ : /^Snoozed until [A-Z][a-z]{2} \d/);
    await shot('snoozed');
    await press(undo);
    await counts(5);
    await chip.waitFor();
    await openWindow();
    if (!phone) {
      const reply = row.locator('.ask-choice-other:not(.ask-snooze)');
      await reply.focus();
      await page.keyboard.press('ArrowRight');
      await row.locator('.ask-snooze:focus').waitFor();
      await page.keyboard.press('ArrowLeft');
      await row.locator('.ask-choice-other:not(.ask-snooze):focus').waitFor();
    }
    await press(row.locator('.ask-snooze'));
    await press(button(menu, 'Pick a time…'));
    await press(button(menu, '‹ Back'));
    await press(button(menu, 'Pick a time…'));
    const date = menu.locator('[type=date]'), time = menu.locator('[type=time]');
    const tomorrow = await date.inputValue();
    assert.equal(await time.inputValue(), '09:00');
    await shot('picker');
    for (const value of ['2000-01-01', '2099-12-01']) {
      await date.fill(value);
      await press(button(menu, 'Snooze'));
      await menu.locator('[data-invalid]').waitFor();
      assert.equal(report.commands.length, 2);
    }
    await date.fill(tomorrow);
    await time.fill('09:35');
    await menu.locator('.snooze-notice').filter({ hasText: /9:35 AM · in/ }).waitFor();
    await press(button(menu, 'Snooze'));
    await row.waitFor({ state: 'hidden' });
    await counts(4);
    await fold.locator('h3').filter({ hasText: 'Coming up · 1' }).waitFor();
    if (phone) await undo.waitFor({ state: 'hidden', timeout: 10000 });
    await button(fold, 'Wake now').scrollIntoViewIfNeeded();
    await shot('fold');
    await press(fold.locator('h3 button'));
    await ready(topic);
    await openWindow();
    await fold.locator('button[aria-expanded=false]').waitFor();
    await press(fold.locator('h3 button'));
    await press(button(fold, 'Wake now'));
    await row.waitFor();
    await counts(5);
    await fold.waitFor({ state: 'hidden' });
    await ready(topic + '&message=' + ids.short);
    const reader = page.locator('#reader[open]');
    await press(reader.locator('.ask-snooze'));
    await press(menu.locator('button').filter({ hasText: /^Tomorrow[^ ]{3} 9 AM/ }));
    const personal = async host => {
      const badge = host.locator('.question-state').filter({ hasText: /^Snoozed · / }).first();
      await badge.waitFor();
      const when = (await badge.textContent()).slice('Snoozed · '.length);
      assert.match(when, /^[A-Z][a-z]{2} \d{1,2}(:\d{2})?\s[AP]M$/);
      assert.equal(await host.locator('.ask-snooze-line').first().textContent(), 'You snoozed this until ' + when);
    };
    await personal(reader);
    await notice.filter({ hasText: /^Snoozed until [A-Z][a-z]{2} \d/ }).waitFor();
    await shot('own-reader');
    await counts(4);
    await press(undo);
    await counts(5);
    await ready(topic + '&message=' + ids.options);
    await press(reader.locator('#reader-menu'));
    await press(page.locator('[data-menu-key=Snooze]:visible'));
    await press(menu.locator('button').first());
    await counts(4);
    await ready(topic);
    await openWindow();
    await fold.locator('.snoozed-row').waitFor();
    report.wake = await run('due');
    await row.locator('.ask-snooze-line').filter({ hasText: /back now/ }).waitFor();
    assert.equal(await panel.locator('.for-you-list-row').first().getAttribute('data-dossier'), ids.options);
    assert.ok(await row.evaluate(el => el.classList.contains('for-you-woken')));
    assert.match(await row.locator('.agent-card-wait-row').evaluate(el => getComputedStyle(el).boxShadow), /inset/);
    await feed.locator('.wh-wake').filter({ hasText: /back now/ }).waitFor({ state: 'attached' });
    await counts(5);
    await shot('wake');
    await ready(topic + '&message=' + ids.short);
    await press(reader.locator('.ask-snooze'));
    await press(menu.locator('button').first());
    await counts(4);
    // Keep both views open. Replacing the Reader as soon as it paints can
    // interrupt the asker's performance.record request in WebKit.
    report.askerCommands = [];
    const openAsker = async suffix => {
      const tab = await context.newPage();
      tab.setDefaultTimeout(7500);
      tab.on('request', req => {
        if (req.url().endsWith('/api/command')) report.askerCommands.push(req.postDataJSON().kind);
      });
      await tab.goto(artist + '/?topic=t1&message=' + ids.short + suffix);
      return tab;
    };
    const author = await openAsker('');
    const seen = author.locator('#reader[open]');
    await seen.locator('.question-state').filter({ hasText: 'Snoozed by Dana' }).waitFor();
    await seen.locator('.ask-snooze-line').filter({ hasText: /snoozed this until.*not waiting/ }).waitFor();
    assert.equal(await seen.locator('.for-you-still-needed,.ask-snooze').count(), 0);
    await shot('asker', author);
    const threadTab = await openAsker('&land=dossier');
    const thread = threadTab.locator('#messages .message-card[data-id="' + ids.short + '"]');
    await thread.locator('.question-state').filter({ hasText: 'Snoozed by Dana' }).first().waitFor();
    await thread.locator('.ask-snooze-line').filter({ hasText: /Dana snoozed this until/ }).first().waitFor();
    assert.equal(await thread.getByRole('button', { name: 'Still needed?' }).count(), 0);
    await shot('thread', threadTab);
    // Even after the final waiting Ask leaves, the fold must be reachable
    // without displaying a gold wait count or a fictitious answer.
    assert.equal(await run('rest'), 5);
    await ready(topic);
    await personal(page.locator('#messages .message-card[data-id="' + ids.short + '"]'));
    if (phone) {
      await press(page.locator('#rail-open'));
      await press(page.locator('#rail .ol-for-you'));
    } else {
      await press(page.locator('.wh-upcoming-more').first());
    }
    await panel.waitFor();
    assert.equal(await panel.locator('.for-you-list-row').count(), 0);
    await fold.locator('h3 button[aria-expanded=true]').filter({ hasText: 'Coming up · 5' }).waitFor();
    assert.equal(await header.isHidden(), true);
    assert.equal(await fold.locator('.snoozed-row:visible').count(), 5);
    await shot('all-snoozed');
    assert.deepEqual(report.commands.map(cmd => cmd.kind), ['ask.snooze', 'ask.unsnooze', 'ask.snooze',
      'ask.unsnooze', 'ask.snooze', 'ask.unsnooze', 'ask.snooze', 'ask.snooze']);
    assert.equal(new Set(report.commands.map(cmd => cmd.operation_id)).size, 8);
    assert.ok(!report.askerCommands.some(kind => ['ask.snooze', 'ask.unsnooze'].includes(kind)));
    const deadlines = new Map();
    for (const cmd of report.commands) {
      assert.ok(cmd.expected.authority);
      assert.deepEqual(Object.keys(cmd.expected), ['authority']);
      if (cmd.kind === 'ask.snooze') {
        assert.ok(Number.isSafeInteger(cmd.args.until_ms));
        deadlines.set(cmd.target.message_id, cmd.args.until_ms);
      } else assert.deepEqual(cmd.args, { if_until_ms: deadlines.get(cmd.target.message_id) });
    }
    assert.deepEqual(report.errors, []);
    // A second author replaces the prompt in For you. A fresh page must still
    // show the wake on the first Ask in Feed, and only on that Ask.
    await run('due');
    const later = await run('later');
    assert.deepEqual((await run('view')).items.map(row => row.wait.ask_id), [later]);
    await ready(topic);
    const second = page.locator('.wh-wait[data-ask="' + later + '"]');
    await second.waitFor();
    await feed.locator('.wh-wake').filter({ hasText: /back now/ }).waitFor();
    assert.equal(await second.locator('.wh-wake').count(), 0);
    await shot('two-prompts', page.locator('.wh-waits').filter({ has: feed }));

    // Hold a real Undo in flight until the other tab replaces tomorrow's timer.
    // Core must reject it even if this tab has not painted the new badge yet.
    const url = topic + '&message=' + ids.short;
    const other = await context.newPage();
    other.setDefaultTimeout(7500);
    await other.goto(url);
    const otherReader = other.locator('#reader[open]');
    await otherReader.locator('.ask-snooze').waitFor();
    await ready(url);
    await press(reader.locator('.ask-snooze'));
    await press(menu.locator('button').filter({ hasText: /^Tomorrow[^ ]{3} 9 AM/ }));
    await undo.waitFor();
    const isWake = req => req.url().endsWith('/api/command') && req.postDataJSON().kind === 'ask.unsnooze';
    let release;
    const delay = new Promise(resolve => { release = resolve; });
    await page.route('**/api/command', async route => {
      if (isWake(route.request())) await delay;
      await route.continue();
    });
    const waiting = page.waitForRequest(isWake);
    try {
      await press(undo);
      const old = (await waiting).postDataJSON();
      assert.deepEqual(old.args, { if_until_ms: report.commands[8].args.until_ms });
      await press(otherReader.locator('.ask-snooze'));
      const picker = other.locator('dialog.ask-snooze-menu[open]');
      await press(button(picker, 'Pick a time…'));
      await picker.locator('[type=time]').fill('18:00');
      await press(button(picker, 'Snooze'));
      await otherReader.locator('.ask-snooze-line').filter({ hasText: /6 PM/ }).first().waitFor();
      const result = page.waitForResponse(res => isWake(res.request()));
      release();
      const receipt = await (await result).json();
      assert.equal(receipt.error.code, 'SNOOZE_CHANGED');
      assert.equal(receipt.recorded, true);
    } finally { release(); }
    await reader.locator('.ask-snooze-line').filter({ hasText: /6 PM/ }).first().waitFor();
    const remaining = (await run('view')).snoozed.items.find(item => item.message_id === ids.short);
    assert.deepEqual(report.commands.slice(8).map(cmd => cmd.kind), ['ask.snooze', 'ask.unsnooze', 'ask.snooze']);
    assert.equal(new Set(report.commands.map(cmd => cmd.operation_id)).size, 11);
    assert.equal(remaining.until_ms, report.commands[10].args.until_ms);
    assert.ok(remaining.until_ms > report.commands[8].args.until_ms);
    await shot('replacement');
    assert.deepEqual(report.errors, []);
  } catch (error) {
    await shot('failure').catch(() => {});
    console.error(key, report.steps, report.errors);
    throw error;
  } finally {
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    await context.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}
