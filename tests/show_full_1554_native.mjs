// Start in the checkout under test with OUTPUT ENGINE [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'card-scroll.mjs', 'aim.css', 'glyphs.mjs', 'interaction-guide.mjs', 'look.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), before, cases: [] };

async function run(width, look) {
  const key = width + '-' + look, phone = width < 500;
  const log = { key, errors: [] };
  report.cases.push(log);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
    hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => log.errors.push(error.message));
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { agent, origin } = await control({ method: 'ready' });
    const topic_id = 'field-notes';
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes', participants: [agent] }] });
    async function post(operation_id, sender, body, reply_to) {
      const result = await control({ method: 'agent_message', topic_id, operation_id, sender, body, read: true,
        source: 'topic', reply_to, ...(sender === agent && { reply_without_quote: 'The plan covers the whole walk.' }) });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result.message_id;
    }
    const root = await post('start', 'person', 'Which landmarks should we look for along the coast?');
    const route = ['The light station overlooks a meadow of purple lupines.', 'Follow the sand trail past the tide pools.',
      'Watch for herons resting in the reeds by the bridge.', 'The path winds under the cypresses to a rocky bluff.'];
    const id = await post('walk', agent, '**The walk starts by the lighthouse.**\n\n' +
      Array.from({length: 64}, (_, i) => 'Stop ' + (i + 1) + '. ' + route[i % route.length]).join('\n\n'), root);
    const end = await post('end', 'person', 'I’ll bring binoculars and a tide chart.', id);
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    // The window normally grows to the entire message when the source arrives.
    // Hold that read until the person acts on the visible excerpt.
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    if (!phone) await page.route('**/api/view', async route => {
      const query = route.request().postDataJSON();
      if (query.name === 'source' && query.args?.source_ref?.id === id) await pending;
      await route.continue();
    });
    await page.goto(origin + '/?topic=' + topic_id, { timeout: 30000 });
    await page.locator('body[data-ready=true]').waitFor();
    log.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const press = target => phone ? target.tap() : target.click();
    const bar = page.locator('.message-bar:visible');
    const full = bar.locator('[data-act=full]');
    const more = bar.locator('[data-act=more]');
    const message = (parent, name) => page.locator(parent + ' .message-card[data-id="' + name + '"]:visible');
    const feed = message('#messages', id);
    async function light(card) {
      const folded = card.locator('.message-folded:visible');
      if (await folded.count()) await press(folded);
      const author = card.locator('.message-author');
      if (!phone) await author.hover();
      else {
        await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
        if (!await card.evaluate(el => el.classList.contains('lit')) || !await bar.isVisible())
          await card.tap({ position: { x: 5, y: 26 } });
      }
      await card.and(page.locator('.lit')).waitFor();
      await bar.waitFor();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    }
    async function inspect(card, label) {
      await light(card);
      await card.locator('[data-card-tool=full]').waitFor();
      if (!before) await full.waitFor();
      const bounds = await card.evaluate(el => (el.closest('.message-window') || el).getBoundingClientRect().toJSON());
      const rect = await bar.boundingBox();
      const actions = await bar.locator('button:visible').evaluateAll(nodes => nodes.map(n => n.dataset.act));
      const targets = await bar.locator('button:visible').evaluateAll(nodes =>
        nodes.map(node => [node.getBoundingClientRect().width, node.getBoundingClientRect().height]));
      log[label] = { actions, rect, bounds, targets };
      if (phone) assert.ok(targets.every(([w, h]) => w >= 44 && h >= 44));
      if (!before) assert.ok(rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height);
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width && rect.x >= bounds.x - 1 &&
        rect.x + rect.width <= bounds.right + 1, label + ' toolbar fits');
      const expected = width < 360 ? ['pin', 'more'] : ['update', 'pin', 'more'];
      if (!before) expected.splice(expected.indexOf('pin'), 0, 'full');
      assert.deepEqual(actions, expected);
      if (!before) {
        assert.equal(await full.getAttribute('aria-label'), 'Show full message');
        assert.equal(await full.locator('[data-glyph=full]').count(), 1);
      }
      await shot(label);
    }
    async function expanded(card, label) {
      await card.and(page.locator('[data-full=shown]')).waitFor();
      await card.locator('[data-card-tool=full]').waitFor({ state: 'hidden' });
      await full.waitFor({ state: 'hidden' });
      assert.ok(await card.getByText('Stop 64.', { exact: false }).count());
      log[label] = await card.boundingBox();
      await shot(label);
    }
    await inspect(feed, 'feed');
    if (!phone) {
      await press(feed.getByRole('button', { name: 'Pop out message', exact: true }));
      const floating = message('.message-window', id);
      await inspect(floating, 'window');
      if (before) await floating.locator('[data-card-tool=full]').click();
      else await full.click();
      release();
      await expanded(floating, 'window-expanded');
      await page.locator('.message-window-close').click();
      await feed.waitFor();
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await light(feed);
    }
    for (const action of before ? ['bottom', 'menu'] : ['toolbar', 'again', 'bottom', 'menu']) {
      if (action === 'menu') {
        await press(more);
        await press(page.locator('.message-menu-list [data-menu-key="Show full message"]'));
      } else if (action === 'bottom') await press(feed.locator('[data-card-tool=full]'));
      else if (phone || action === 'again') await press(full);
      else {
        await full.focus();
        await page.keyboard.press('Enter');
        await feed.or(more).and(page.locator(':focus')).waitFor();
        log.focus = await page.evaluate(() => document.activeElement.dataset.act || document.activeElement.className);
      }
      await expanded(feed, 'feed-' + action);
      if (action !== 'menu') {
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        await light(feed);
      }
    }
    await light(message('#messages', end));
    assert.equal(await full.isVisible(), false);
    assert.deepEqual(log.errors, []);
    console.log(engine, key, log.feed.actions.join(' '));
  } catch (error) {
    log.failure = error.stack;
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [1440, 390, 320]) for (const look of ['black', 'paper']) await run(width, look);
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
