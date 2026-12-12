import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const browserType = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, errors, exit } = fixtureControl(fixture);
const cases = [], faults = [];
const stack = id => `#messages > .reply-stack[data-stack="${id}"]`;
const tab = '.stack-head-card > .stack-head';
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async request => {
    const receipt = await control(request);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const phone = width < 760, topic = `feed-spacing-${engine}-${width}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Spacing workshop' }] });
    const post = async (body, parent = null, unread = false) => (await commit({
      method: 'agent_message', operation_id: `${topic}-${body}`, topic_id: topic, source: 'topic',
      sender: parent || unread ? agent : actor, body, join: true, read: !unread,
      ...(parent ? { reply_to: parent, reply_without_quote: 'A fixture reply' } :
        { divergence_reason: 'A distinct fixture dossier' }),
    })).message_id;
    const roots = {};
    for (const name of ['singleton', 'cover', 'open two', 'open one', 'folded two', 'folded one']) {
      roots[name] = await post(name);
      if (name === 'singleton') continue;
      await post(`${name} reply`, roots[name]);
      if (name === 'cover') await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent,
        message_id: roots[name], operation_id: `${topic}-cover`, args: { nature: 'Tracking', stands: 'The cover is shown.' } });
    }

    const context = await browser.newContext({ viewport: { width, height: 780 }, hasTouch: phone, isMobile: phone,
      reducedMotion: 'reduce' });
    const page = await context.newPage(), pageErrors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => pageErrors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    try {
      await page.goto(`${origin}/?topic=${topic}`);
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator(`${stack(roots.cover)} > .dossier-cover`).waitFor();
      await page.locator(`${stack(roots.singleton)}[data-single=true]`).waitFor();
      for (const [name, level] of [['folded one', 'folded'], ['folded two', 'folded'], ['open one', 'open'], ['open two', 'open']]) {
        const toggle = page.locator(`${stack(roots[name])} > .stack-toggle`);
        for (let step = 0; step < 3 && await toggle.getAttribute('data-state') !== level; step++) {
          await press(toggle);
          await frames();
        }
        assert.equal(await toggle.getAttribute('data-state'), level, name);
      }
      await page.evaluate(() => scrollTo(0, 0));
      await frames();
      const layout = await page.evaluate(({ roots, tab }) => {
        const top = node => node.getBoundingClientRect().top;
        const bottom = node => node.getBoundingClientRect().bottom;
        const names = Object.fromEntries(Object.entries(roots).map(([name, id]) => [id, name]));
        const rows = [...document.querySelectorAll('#messages > .reply-stack')].filter(row => names[row.dataset.stack]);
        return {
          headerClearance: top(rows[0].querySelector(tab)) - bottom(document.querySelector('.topic-header')),
          gaps: rows.slice(1).map((row, i) => ({ from: names[rows[i].dataset.stack], to: names[row.dataset.stack],
            gap: top(row.querySelector(tab)) - bottom(rows[i]) })),
        };
      }, { roots, tab });
      assert.equal(layout.gaps.length, 5);
      assert.ok(layout.headerClearance >= 0, `First dossier clears the topic header: ${layout.headerClearance}px`);
      await page.screenshot({ path: join(output, `feed-${width}.png`) });

      if (phone) await press(page.locator('#things-open'));
      const dockRows = page.locator('#things button[data-open-dossier]:visible');
      await dockRows.nth(1).waitFor();
      const dockGeometry = await dockRows.evaluateAll(rows => rows.slice(0, 2).map(row => {
        const { top, bottom, height } = row.getBoundingClientRect();
        return { top, bottom, height };
      }));
      if (phone) await page.locator('#things-close').click();
      const anchor = page.locator(stack(roots.singleton));
      await anchor.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await frames();
      const top = () => anchor.evaluate(node => node.getBoundingClientRect().top);
      const before = await top(), arriving = await post('New subject arrives', null, true);
      await page.locator(stack(arriving)).waitFor();
      await page.locator('.new-above').waitFor();
      await frames();
      const after = await top();
      assert.ok(Math.abs(after - before) <= 1, `Arrival preserves the dossier position: ${before} → ${after}px`);
      assert.deepEqual(pageErrors, []);
      cases.push({ width, ...layout, dockGap: dockGeometry[1].top - dockGeometry[0].bottom,
        dockRowHeights: dockGeometry.map(row => row.height), arrivalTop: [before, after] });
      for (const { from, to, gap } of layout.gaps) {
        if (Math.abs(gap - 56) > 1) faults.push(`${width}px ${from} → ${to}: expected 56px, got ${gap}px`);
      }
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'native.json'), JSON.stringify({ engine, cases, faults }, null, 2));
}
assert.deepEqual(faults, []);
