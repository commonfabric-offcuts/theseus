import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = 'shift-start-' + width;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail survey' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ topic_id, operation_id: topic_id + '-' + ++serial, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const ids = new Set();
    for (const title of ['Survey index', 'Field notes', 'Creek crossing', 'North ridge map', 'Trail photographs']) {
      const { message_id } = await commit({ method: 'agent_message', sender: agent, source: 'topic',
        body: title, read: true, join: ids.size === 0, divergence_reason: 'An independent survey dossier.' });
      ids.add(message_id);
    }

    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    const rail = page.locator('#things');
    const railRows = rail.locator('button[data-open-dossier]');
    const row = id => rail.locator('button[data-open-dossier="' + id + '"]');
    const head = id => page.locator('#messages .reply-stack[data-stack="' + id + '"] .stack-head').first();
    const click = el => phone ? el.tap() : el.click();
    const order = async () => railRows.evaluateAll((nodes, ids) => nodes.map(node => node.dataset.openDossier)
      .filter(id => ids.includes(id)), [...ids]);
    const selected = () => rail.locator('button[data-open-dossier][aria-selected=true]')
      .evaluateAll(nodes => nodes.map(node => node.dataset.openDossier));
    const focused = id => row(id).evaluate(node => node === document.activeElement);
    const check = async (wanted, active, scenario) => {
      if (active) await row(active).and(page.locator(':focus')).waitFor();
      assert.deepEqual(await selected(), wanted, scenario);
      if (active) assert.equal(await focused(active), true, 'the selection ends with focus on its last row');
    };
    await Promise.all([...ids].map(id => row(id).waitFor()));
    const [first, start, next, later] = await order();
    const archive = async id => {
      const source = await control({ method: 'agent_view', actor, name: 'source',
        args: { source_ref: { kind: 'message', id } } });
      await commit({ method: 'stack_act', sender: actor, message_id: id, kind: 'stack.aside', args: { through: source.seq } });
      await page.locator('#messages .reply-stack[data-stack="' + id + '"]').waitFor({ state: 'hidden' });
    };
    const writes = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind.startsWith('stack.'))
        writes.push(request.postDataJSON().kind);
    });

    await row(start).focus();
    await page.keyboard.press('Shift+ArrowDown');
    await check([start, next], next, 'the existing rail-only path');
    await page.keyboard.press('Escape');
    await check([], null, 'Escape cancels the selection');
    await click(row(start));
    await head(start).and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Shift+ArrowDown');
    await check([start, next], next, 'the feed title includes the originally clicked rail row');
    await page.screenshot({ path: join(out, engine + '-' + width + '-' + colorScheme + '.png') });

    await page.keyboard.press('Shift+ArrowDown');
    await check([start, next, later], later, 'another Shift-Down keeps the original anchor');
    await page.keyboard.press('Escape');
    await click(row(start));
    await head(start).and(page.locator(':focus')).waitFor();
    await archive(next);
    if (!phone) await row(next).waitFor({ state: 'detached' });
    await page.keyboard.press('Shift+ArrowDown');
    await check([start, later], later, 'removing the old neighbor selects the next surviving row');
    await page.keyboard.press('Escape');
    await click(row(start));
    await head(start).and(page.locator(':focus')).waitFor();
    const roster = request => request.url().endsWith('/api/view') && request.postDataJSON()?.name === 'topic_open_dossiers';
    const release = Promise.withResolvers();
    const holdRoster = async route => {
      if (!roster(route.request())) return route.fallback();
      await release.promise;
      await route.continue();
    };
    await page.route('**/api/view', holdRoster);
    try {
      const requested = page.waitForRequest(roster);
      await archive(first);
      await head(start).focus();
      await page.keyboard.press('Shift+ArrowDown');
      await requested;
      await page.keyboard.press('Escape');
      release.resolve();
      await row(first).waitFor({ state: 'detached' });
      await check([], null, 'Escape cancels a pending selection before the refreshed rows arrive');
    } finally {
      release.resolve();
      await page.unroute('**/api/view', holdRoster);
    }
    if (phone) await page.locator('#things-open').tap();
    const last = (await railRows.evaluateAll(nodes => nodes.map(node => node.dataset.openDossier))).at(-1);
    await click(row(last));
    await head(last).and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Shift+ArrowDown');
    await head(last).and(page.locator(':focus')).waitFor();
    await check([], null, 'the last row leaves focus on its feed title');
    assert.deepEqual(writes, [], 'the keyboard selection sends no dossier writes');
    console.log(engine + ' ' + width + ' ' + colorScheme + ': feed and rail anchors, Escape, late refresh, last row and changed neighbor passed');
    await page.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
