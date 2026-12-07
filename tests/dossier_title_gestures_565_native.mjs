// Actual title, pencil and editor gestures on an isolated Core and Chromium.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.argv.includes('--webkit') ? 'webkit' : 'chromium';
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;
const cases = [390, 1280].flatMap(width => ['bookends', 'paper'].map(look => ({ width, look })));

try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium'
    ? { executablePath: process.env.AIM_CHROME } : {});
  for (const { width, look } of cases) {
    const key = width + '-' + look;
    if (process.argv[3] && !process.argv[3].startsWith('--') && process.argv[3] !== key) continue;
    const topic = 'titles-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Dossier title gestures' }] });
    const post = async (name, replyTo = null) => {
      const r = await control({
        method: 'agent_message', sender: actor, topic_id: topic, whole_topic: true, read: true,
        operation_id: topic + '-' + name, body: name,
        post_args: replyTo ? { reply_to: replyTo, reply_without_quote: 'Fixture reply' }
          : { divergence_reason: 'An independent dossier on the fixture page' },
      });
      assert.equal(r.status, 'committed', JSON.stringify(r));
      return r.result.message_id;
    };
    const single = await post('One message dossier');
    const multi = await post('Dossier with some replies');
    await post('A reply in this dossier', multi);
    const touch = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 920 }, hasTouch: touch, isMobile: touch,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    await context.addInitScript(style => localStorage.setItem('theseus-look', style === 'paper' ? 'paper' : ''), look);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const views = [], commands = [], pageErrors = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/view') views.push(request.postDataJSON()?.name);
      if (path === '/api/command') commands.push(request.postDataJSON()?.kind);
    });
    page.on('pageerror', error => pageErrors.push(error.message));
    const observation = { key, checks: [] };
    report.push(observation);
    try {
      await page.goto(origin + '/?' + new URLSearchParams({ topic }));
      await page.locator('body[data-ready=true]').waitFor();
      const stack = id => page.locator(`#messages > .reply-stack[data-stack="${id}"]`);
      await stack(multi).locator('.stack-name').first().waitFor();
      await page.waitForLoadState('networkidle');
      observation.openingReads = views.filter(name => name !== 'changes');
      if (process.argv.includes('--open-only')) {
        const chevron = stack(multi).locator(':scope > .stack-toggle');
        await chevron.click();
        await stack(multi).locator(':scope > .stack-toggle[data-state=folded]').waitFor({ state: 'attached' });
        await page.waitForLoadState('networkidle');
        views.length = 0;
        await chevron.click();
        await stack(multi).locator(':scope > .stack-toggle[data-state=open]').waitFor({ state: 'attached' });
        await page.waitForLoadState('networkidle');
        observation.dossierOpeningReads = views.filter(name => name !== 'changes');
        continue;
      }
      await page.evaluate(() => {
        window.titleEvents = [];
        for (const type of ['click', 'dblclick']) document.addEventListener(type, event => {
          if (event.target.closest?.('.stack-name')) window.titleEvents.push([type, event.detail, event.isTrusted]);
        }, true);
      });
      if (touch && !process.argv.includes('--red')) {
        const section = stack(multi);
        assert.equal(await section.locator('.message-card.lit').count(), 0, 'the cold dossier has no reading light');
        const pencil = section.locator('.stack-pen').first();
        await pencil.scrollIntoViewIfNeeded();
        const hit = await pencil.evaluate(button => {
          const box = button.getBoundingClientRect(), style = getComputedStyle(button, '::after');
          const x = box.right + 6, y = box.top + box.height / 2;
          return { x, y, width: style.width, height: style.height, found: document.elementFromPoint(x, y) === button };
        });
        assert.deepEqual([hit.width, hit.height, hit.found], ['44px', '44px', true]);
        await page.touchscreen.tap(hit.x, hit.y);
        const input = section.locator('.stack-rename-input');
        await input.waitFor();
        await input.press('Escape');
        observation.checks.push('first pencil tap');
      }
      for (const [id, state] of [[single, 'single'], [multi, 'open'], [multi, 'folded']]) {
        const section = stack(id);
        const title = section.locator('.stack-name').first();
        const pencil = section.locator('.stack-pen').first();
        const input = section.locator('.stack-rename-input');
        const chevron = section.locator(':scope > .stack-toggle');
        if (state === 'folded') {
          await chevron.click();
          await section.locator(':scope > .stack-toggle[data-state=folded]').waitFor({ state: 'attached' });
          await page.waitForLoadState('networkidle');
        }
        const name = await title.textContent();
        const fold = await section.getAttribute('data-fold');
        if (touch) await title.tap();
        else await title.click();
        assert.equal(await input.count(), 0, `single title press opens no editor (${state})`);
        assert.equal(await section.getAttribute('data-fold'), fold, 'single title press leaves the dossier level alone');
        assert.equal(await title.evaluate(node => getComputedStyle(node).cursor), 'text');
        assert.equal(await title.getAttribute('role'), null, 'the title remains text');
        assert.equal(await title.evaluate(node => getComputedStyle(node).userSelect), 'text');
        await page.waitForTimeout(450);
        if (touch) {
          await title.tap();
          await title.tap();
        } else await title.dblclick();
        await input.waitFor();
        assert.deepEqual(await input.evaluate(node => [node.value, node.selectionStart, node.selectionEnd, node === document.activeElement]),
          [name, 0, name.length, true], `title gesture selects the entire name (${state})`);
        const events = await page.evaluate(() => window.titleEvents);
        if (touch) {
          const taps = events.filter(([type]) => type === 'click').slice(-2);
          assert.equal(taps.length, 2);
          assert.ok(taps.every(([, , trusted]) => trusted), 'two native touch clicks reached the title');
          assert.equal(await page.evaluate(() => visualViewport.scale), 1, 'double tap does not zoom');
        } else assert.deepEqual(events.at(-1), ['dblclick', 2, true]);
        await input.fill('Uncommitted words');
        const beforeCancel = commands.filter(kind => kind === 'stack.name').length;
        await input.press('Escape');
        await input.waitFor({ state: 'detached' });
        assert.equal(await title.textContent(), name);
        assert.equal(await section.getAttribute('data-fold'), fold, 'editing preserves the dossier level');
        assert.equal(commands.filter(kind => kind === 'stack.name').length, beforeCancel, 'Escape cancels without a write');
        if (!touch) await title.hover();
        assert.equal(await pencil.evaluate(node => getComputedStyle(node).opacity), '1');
        await (touch ? pencil.tap() : pencil.click());
        await input.waitFor();
        if (state === 'open') await page.screenshot({ path: join(out, key + '-editor.png'), animations: 'disabled' });
        await input.press('Escape');

        const star = section.locator('.stack-star').first();
        await star.focus();
        // WebKit's default tab policy skips native buttons with plain Tab.
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
        assert.equal(await pencil.evaluate(node => node === document.activeElement), true, 'keyboard Tab reaches the pencil');
        for (const key of ['Enter', 'Space']) {
          await pencil.focus();
          await page.keyboard.press(key);
          await input.waitFor();
          await input.press('Escape');
          await input.waitFor({ state: 'detached' });
        }
        observation.checks.push(state);
      }
      assert.deepEqual(pageErrors, []);
    } catch (error) {
      observation.error = error.message;
      observation.titleEvents = await page.evaluate(() => window.titleEvents).catch(() => []);
      await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, report, fixtureExit, fixtureErrors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
