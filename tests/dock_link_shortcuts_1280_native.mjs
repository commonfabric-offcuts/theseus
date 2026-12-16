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
  for (const width of [1440, 390].filter(width => !onlyWidth || width === Number(onlyWidth))) {
    const topic = 'dock-shortcuts-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Dock shortcuts' }] });
    const roots = [];
    for (const body of ['Field notes', 'Trail notes', 'Weather notes']) {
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
      roots.push(root);
    }
    const [first, destination] = roots;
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
        if (!await locator.isVisible() && await opener.isVisible()) await opener.click();
        const dock = rail.locator('details[data-key=dossiers]');
        await dock.locator(':scope > summary').waitFor();
        if (!await dock.evaluate(details => details.open)) await dock.locator(':scope > summary').click();
        await locator.waitFor();
      };
      const state = () => page.evaluate(() => ({
        href: location.href,
        current: [...document.querySelectorAll('button[data-open-dossier][aria-current=true]')]
          .map(row => row.dataset.openDossier),
        selected: [...document.querySelectorAll('button[data-open-dossier][aria-selected=true]')]
          .map(row => row.dataset.openDossier),
        center: [...document.querySelectorAll('#messages .reply-stack:not([hidden])')]
          .filter(stack => stack.getClientRects().length).map(stack => stack.dataset.dossier),
      }));
      for (const single of [false, true]) {
        const feed = page.locator('#messages');
        if (single) {
          const toggle = page.getByRole('button', { name: 'One dossier at a time' });
          await expose(toggle);
          await toggle.click();
          await page.locator('#messages[data-single-dossier-view]').waitFor();
        }
        await expose(row(first));
        await row(first).click();
        await feed.locator(`.reply-stack[data-dossier="${first}"]:visible`).waitFor();
        if (!single && width === 1440) {
          await row(roots[2]).click({ modifiers: ['Meta', 'Shift'] });
          assert.ok((await state()).selected.length > 0, 'the Dock has an active selection to preserve');
        }
        for (const [modifier, popup] of [['Meta', false], ['Shift', true]]) {
          const target = row(destination);
          await expose(target);
          const before = await state();
          assert.equal(await target.getAttribute('title'), null);
          assert.ok(await target.getAttribute('aria-label'));
          const link = new URL('?' + new URLSearchParams({ topic, message: destination, land: 'dossier' }), origin);
          await target.hover();
          const [opened] = await Promise.all([
            context.waitForEvent('page', { timeout: 5000 }),
            target.click({ modifiers: [modifier] }),
          ]);
          await opened.waitForURL(link.href);
          assert.equal(context.pages().length, 2, 'each click opens one destination');
          const calls = await page.evaluate(() => window.dockLinkOpens.splice(0));
          assert.deepEqual(calls, [[link.search, '_blank', popup ? 'popup,noopener,noreferrer' : 'noopener,noreferrer']]);
          assert.deepEqual(await state(), before, 'the source keeps its selected and visible dossiers');
          observed.push({ width, single, modifier, destination, popup });
          await opened.close();
        }
        await expose(row(destination));
        await row(destination).click();
        await feed.locator(`.reply-stack[data-dossier="${destination}"]:visible`).waitFor();
        assert.equal(context.pages().length, 1, 'plain click stays in the source page');
      }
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
