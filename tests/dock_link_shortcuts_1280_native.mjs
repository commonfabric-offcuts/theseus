import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', onlyWidth] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observed = [];
await mkdir(out, { recursive: true });
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390].filter(width => !onlyWidth || width === Number(onlyWidth))) for (const single of [false, true]) {
    const topic = `dock-shortcuts-${width}-${single}`;
    process.stdout.write(`Checking ${engine} at ${width}px, one dossier at a time: ${single}\n`);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Dock shortcuts' }] });
    const roots = [];
    for (const body of ['Field notes', 'Trail notes', 'Weather notes', 'River notes']) {
      const receipt = await control({ method: 'agent_message', topic_id: topic,
        operation_id: topic + '-' + roots.length, sender: agent, source: 'topic',
        body, addressees: [actor], read: true, join: roots.length === 0,
        divergence_reason: 'An independent test dossier.' });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      const root = receipt.result.message_id;
      const reply = await control({ method: 'agent_message', topic_id: topic, sender: agent,
        operation_id: topic + '-reply-' + roots.length, reply_to: root,
        body: 'A note on this dossier.', reply_without_quote: 'A fixture reply to open a dossier.', read: true });
      assert.equal(reply.status, 'committed', JSON.stringify(reply));
      if (single) {
        const star = await control({ method: 'stack_act', topic_id: topic, sender: actor, message_id: root,
          operation_id: topic + '-star-' + roots.length, kind: 'message.star', args: { starred: true } });
        assert.equal(star.status, 'committed', JSON.stringify(star));
      }
      roots.push(root);
    }
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce',
      isMobile: width === 390, hasTouch: width === 390 });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      await page.addInitScript(() => {
        const open = window.open;
        window.dockLinkOpens = [];
        window.open = function (...args) {
          window.dockLinkOpens.push(args);
          return Reflect.apply(open, this, args);
        };
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const rail = page.locator('#things');
      const row = root => rail.locator(`button[data-open-dossier="${root}"]:visible`);
      const expose = async locator => {
        const opener = page.locator('#things-open');
        if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await opener.click();
        const dock = rail.locator('details[data-key=dossiers]');
        await dock.locator(':scope > summary').waitFor();
        if (!await dock.evaluate(details => details.open)) await dock.locator(':scope > summary').click();
        await locator.waitFor();
      };
      const state = () => page.evaluate(() => ({
        href: location.href,
        single: document.querySelector('#messages').hasAttribute('data-single-dossier-view'),
        current: [...document.querySelectorAll('button[data-open-dossier][aria-current=true]')]
          .map(row => row.dataset.openDossier),
        selected: [...document.querySelectorAll('button[data-open-dossier][aria-selected=true]')]
          .map(row => row.dataset.openDossier),
        center: [...document.querySelectorAll('#messages .reply-stack:not([hidden])')]
          .filter(stack => stack.getClientRects().length).map(stack => stack.dataset.dossier),
      }));
      const feed = page.locator('#messages');
      const choice = rail.locator(`button[data-view=${single ? 'one' : 'feed'}]`);
      await expose(choice);
      if (await choice.getAttribute('aria-pressed') !== 'true') await choice.click();
      await choice.and(rail.locator('[aria-pressed=true]')).waitFor({ state: 'attached' });
      const feedMode = page.locator('#messages[data-single-dossier-view]');
      await feedMode.waitFor({ state: single ? 'attached' : 'detached' });
      await expose(row(roots[0]));
      const [first, middle, last, outside] = await rail.locator('button[data-open-dossier]:visible')
        .evaluateAll((rows, roots) => rows.map(row => row.dataset.openDossier).filter(id => roots.includes(id)), roots);
      assert.ok(outside, 'four Dock rows are available');

      const selectRange = async () => {
        await expose(row(first));
        await row(first).click();
        await expose(row(last));
        await row(last).hover();
        await row(last).click({ modifiers: ['Shift'] });
        assert.deepEqual((await state()).selected, [first, middle, last], 'Shift-click selects the full range');
      };
      await selectRange();
      assert.deepEqual(await page.evaluate(() => window.dockLinkOpens), [], 'selection never opens a window');
      await row(first).click({ modifiers: ['Meta', 'Shift'] });
      assert.deepEqual((await state()).selected, [middle, last], 'Command-Shift-click drops only the clicked row');
      await row(first).click({ modifiers: ['Meta', 'Shift'] });
      assert.deepEqual((await state()).selected, [first, middle, last], 'Command-Shift-click adds only the clicked row');
      await row(middle).press('Space');
      assert.deepEqual((await state()).selected, [first, last], 'Space toggles only the focused row');

      const target = row(outside);
      await feed.locator('.reply-stack[data-dossier]:visible').first().waitFor();
      const before = await state();
      assert.equal(before.single, single, 'the source Feed is in the requested view');
      if (single) {
        assert.equal(before.center.length, 1, 'one center dossier is visible before Command-click');
        assert.notEqual(before.center[0], outside, 'the destination differs from the center dossier');
      }
      assert.equal(await target.getAttribute('title'), null);
      assert.ok(await target.getAttribute('aria-label'));
      const link = new URL('?' + new URLSearchParams({ topic, message: outside, land: 'dossier' }), origin);
      await target.hover();
      const [opened] = await Promise.all([
        context.waitForEvent('page', { timeout: 5000 }),
        target.click({ modifiers: ['Meta'] }),
      ]);
      await opened.waitForURL(link.href);
      assert.equal(context.pages().length, 2, 'Command-click opens one destination');
      assert.deepEqual(await page.evaluate(() => window.dockLinkOpens.splice(0)),
        [[link.search, '_blank', 'noopener,noreferrer']]);
      assert.deepEqual(await state(), before, 'the source keeps its selected and visible dossiers');
      await opened.close();

      await page.keyboard.press('Escape');
      assert.deepEqual((await state()).selected, []);
      await expose(target);
      await target.click();
      await feed.locator(`.reply-stack[data-dossier="${outside}"]:visible`).waitFor();
      assert.equal(context.pages().length, 1, 'plain click stays in the source page');
      await selectRange();

      const label = single ? 'Close 3' : 'Archive 3';
      await row(last).press('Shift+F10');
      const menu = page.getByRole('menu', { name: '3 dossiers selected', exact: true });
      const [batch] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'stack.batch'),
        menu.getByRole('menuitem', { name: label, exact: true }).click(),
      ]);
      const receipt = await batch.json();
      const { args } = batch.request().postDataJSON();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      assert.equal(args.act, 'stack.aside');
      assert.deepEqual(new Set(args.targets.map(target => target.message_id)), new Set([first, middle, last]));
      await expose(row(outside));
      for (const root of [first, middle, last]) {
        if (single) await row(root).and(rail.locator('[data-kept]')).waitFor();
        else await row(root).waitFor({ state: 'detached' });
      }
      assert.deepEqual(await page.evaluate(() => window.dockLinkOpens), []);
      observed.push({ width, single: before.single, center: before.center,
        commandClick: outside, range: [first, middle, last], action: label });
    } finally {
      await context.close();
    }
  }
  await writeFile(join(out, 'observations.json'), JSON.stringify(observed, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
