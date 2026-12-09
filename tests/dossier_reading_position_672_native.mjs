import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  if (output) await mkdir(output, { recursive: true });
  const results = [];
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const label = `${width}-${theme}`;
    if (only && only !== label) continue;
    const topic = `record-position-${label}`, phone = width === 390;
    const reduced = theme === 'dark';
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
      colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop record' }] });
    let serial = 0;
    const post = async (sender, body, { parent, read = false } = {}) => {
      const result = await control({ method: 'agent_message', topic_id: topic, operation_id: `${topic}-${++serial}`,
        sender, body, read, join: sender !== 'person', whole_topic: true, post_args: {
          ...(parent && { reply_to: parent, reply_without_quote: 'Workshop follow-up.' }),
          ...(sender !== 'person' && { intent: 'tell', addressees: [actor] }),
        } });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result.message_id;
    };
    const details = title => Array.from({ length: 16 }, (_, i) =>
      `${title} ${i + 1}. Confirm where the workshop team will set up the room and check supplies.`).join('\n\n');
    const root = await post('person', 'Plans for the workshop');
    const other = 'fixture-outside-agent';
    await post(agent, 'Initial room plan', { parent: root, read: true });
    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();
    const stack = page.locator(`.reply-stack[data-stack="${root}"]`);
    const card = id => stack.locator(`.message-card[data-id="${id}"]:not([data-window-reference])`);
    await stack.waitFor();
    let release;
    const waitForSeed = new Promise(resolve => { release = resolve; });
    await page.route('**/api/command', async route => {
      if (route.request().postDataJSON()?.kind === 'topic.read_through') await waitForSeed;
      await route.continue();
    });
    const earlier = [];
    for (let i = 1; i <= 3; i++) {
      const id = await post(agent, details(`Earlier plan ${i}`), { parent: root });
      await card(id).waitFor();
      earlier.push(id);
    }
    const survivor = await post(agent, details('Keep this room plan'), { parent: root });
    await card(survivor).waitFor();
    const tail = await post(other, details('Keep this supply plan'), { parent: root });
    await card(tail).waitFor();
    const seeded = [...earlier, survivor, tail];
    const receipts = seeded.map(id => page.waitForResponse(response => {
      const request = response.request();
      if (request.method() !== 'POST' || !request.url().endsWith('/api/command')) return false;
      const command = request.postDataJSON();
      return command.kind === 'topic.read_through' && command.args.seen_revisions?.[id] === 1;
    }));
    release();
    for (const [index, id] of seeded.entries()) {
      await card(id).scrollIntoViewIfNeeded();
      assert.equal((await (await receipts[index]).json()).status, 'committed');
    }
    await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await page.locator('.new-below').waitFor({ state: 'hidden' });
    await card(survivor).evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 180, behavior: 'instant' }));
    const initial = await card(survivor).evaluate(node => ({
      top: node.getBoundingClientRect().top, height: node.getBoundingClientRect().height,
      distance: document.scrollingElement.scrollHeight - innerHeight - scrollY,
      overflowAnchor: getComputedStyle(document.documentElement).overflowAnchor,
    }));
    assert.equal(initial.overflowAnchor, 'none');
    assert.ok(initial.distance > 120, JSON.stringify(initial));
    await page.evaluate(({ id, top }) => {
      const samples = [];
      const sample = () => {
        const node = document.querySelector(`#messages [data-id="${id}"]`);
        const slot = document.querySelector('.record-fold-space');
        samples.push({ delta: node ? Math.abs(node.getBoundingClientRect().top - top) : null,
          slot: Boolean(slot), height: slot?.getBoundingClientRect().height ?? 0, y: scrollY, max: document.scrollingElement.scrollHeight - innerHeight });
        if (!window.stopRecordSampling) requestAnimationFrame(sample);
      };
      window.recordSamples = samples;
      requestAnimationFrame(sample);
    }, { id: survivor, top: initial.top });
    const one = await post(agent, details('First arrival'), { parent: root });
    await card(one).waitFor();
    await card(earlier.at(-1)).waitFor({ state: 'hidden' });
    const pill = page.locator('.new-below');
    await page.getByRole('button', { name: 'Read 1 new message below', exact: true }).waitFor();
    if (!reduced) await page.waitForFunction(() => window.recordSamples.some(sample => sample.slot));
    await page.waitForFunction(() => !document.querySelector('.record-fold-space'));
    const samples = await page.evaluate(() => {
      window.stopRecordSampling = true;
      return window.recordSamples;
    });
    const active = samples.filter(sample => sample.slot);
    if (output) await writeFile(join(output, `${label}-frames.json`), JSON.stringify({initial,samples}, null, 2));
    assert.ok(samples.every(sample => sample.delta !== null && sample.delta <= 1),
      `${label}: anchor moved ${Math.max(...samples.map(sample => sample.delta))} px beginning at ${initial.top}`);
    if (reduced) assert.equal(active.length, 0);
    else assert.ok(active.length > 2 && active[0].height > active.at(-1).height, `${label}: the temporary space collapses`);

    const two = await post(other, details('Second arrival'), { parent: root });
    await card(two).waitFor();
    await page.getByRole('button', { name: 'Read 2 new messages below', exact: true }).waitFor();
    assert.equal(await pill.textContent(), '↓ 2 new');
    if (output) await page.screenshot({ path: join(output, `${label}-catch-up.png`) });
    await (phone ? pill.tap() : pill.click());
    await page.waitForFunction(() => document.scrollingElement.scrollHeight - innerHeight - scrollY <= 1);
    await pill.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.scrollBy({ top: -78, behavior: 'instant' }));
    const three = await post(agent, details('Followed arrival'), { parent: root });
    await card(three).waitFor();
    try {
      await card(three).evaluate(node => new Promise((resolve, reject) => {
        const by = performance.now() + 2500;
        const first = scrollY;
        let landed;
        const check = now => {
          const last = scrollY, bottom = node.getBoundingClientRect().bottom;
          if (bottom > 0 && bottom <= innerHeight + 1) landed ??= now;
          else landed = undefined;
          if (landed !== undefined && now - landed >= 180) resolve();
          else if (performance.now() > by) reject(new Error(JSON.stringify({ bottom, first, last,
            distance: document.scrollingElement.scrollHeight - innerHeight - scrollY })));
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }));
    } catch (error) {
      throw new Error(`${label}: the arrival within 120 pixels should scroll into view`, { cause: error });
    }
    assert.equal(await pill.isVisible(), false);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const four = await post(other, details('Manual catch-up'), { parent: root });
    await card(four).waitFor();
    await page.getByRole('button', { name: 'Read 1 new message below', exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.record-fold-space'));
    await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await page.waitForFunction(() => document.scrollingElement.scrollHeight - innerHeight - scrollY <= 1);
    await pill.waitFor({ state: 'hidden' });
    assert.deepEqual(failures, []);
    const result = { width, theme, reduced, samples: samples.length, animationFrames: active.length,
      maxAnchorMovement: Math.max(...samples.map(sample => sample.delta)), count: 2, clearedBy: ['press', 'scroll'],
      followedFrom: 78 };
    results.push(result);
    console.log(JSON.stringify(result));
    await context.close();
  }
  if (output) await writeFile(join(output, 'summary.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
