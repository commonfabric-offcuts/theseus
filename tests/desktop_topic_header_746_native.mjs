import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const results = [];
try {
  for (const colorScheme of ['light', 'dark']) {
    if (only && colorScheme !== only) continue;
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width: 1280, height: 930 }, colorScheme });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    const openingAttention = Promise.withResolvers();
    let delayAttention = true;
    await page.route('**/api/view', async route => {
      const view = route.request().postDataJSON();
      if (delayAttention && (view.name === 'topic_dossier_counts' ||
          (view.name === 'topic_unread' && view.args?.agent_attention))) await openingAttention.promise;
      return route.continue();
    });
    await page.addInitScript(() => {
      window.headerArrivals = [];
      document.addEventListener('animationstart', event => {
        if (event.animationName !== 'team-card-arrival' || !event.target.closest('.topic-header-bar')) return;
        window.headerArrivals.push(event.target.querySelector('[data-topic-agent]')?.dataset.topicAgent);
      });
    });
    const screenshot = name => page.screenshot({ path: join(output, `${colorScheme}-${name}.png`) });
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      const { first: most, last } = await fixture.control({ method: 'desktop-topic-header' });
      const first = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'Keep the first review date?' });
      await fixture.control({ method: 'desktop-header-ask', actor: most, words: 'Would you reserve this slot?' });
      await fixture.control({ method: 'desktop-header-ask', actor: most, words: 'Should the slot be 30 minutes?' });
      await page.goto(origin + '/?topic=t1');

      const bar = page.locator('.topic-header-bar');
      const title = page.locator('#topic-title');
      const tabs = bar.getByRole('tablist');
      const roster = bar.locator('#participants .chips');
      const visible = () => roster.locator('[data-topic-agent]').evaluateAll(pills => pills.map(pill => pill.dataset.topicAgent));
      const more = bar.locator('.topic-header-more');
      const popover = bar.getByRole('dialog');
      const waiting = bar.locator('.topic-header-wait');
      await tabs.getByRole('tab', { name: 'Feed', selected: true }).waitFor();
      await tabs.getByRole('tab', { name: 'Agents', exact: true }).waitFor();
      assert.equal(await bar.locator('.topic-header-agent-count').count(), 0);
      delayAttention = false;
      openingAttention.resolve();
      await page.locator('body[data-ready=true]').waitFor();
      await waiting.getByText('3 for you', { exact: true }).waitFor();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.locator('.topic-header-bar[data-pinned]').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.topic-header-bar [data-topic-agent]')?.dataset.topicAgent === 'header-helper-00');
      assert.deepEqual(await page.evaluate(() => window.headerArrivals), []);
      await more.waitFor();
      const layout = await page.evaluate(() => {
        const title = document.querySelector('#topic-title');
        const style = getComputedStyle(title);
        const bar = document.querySelector('.topic-header-bar');
        const row = document.querySelector('.title-row');
        return {
          words: title.textContent.length, hasTitleAttribute: title.hasAttribute('title'),
          titleHeight: title.clientHeight, lineHeight: parseFloat(style.lineHeight), clamp: style.webkitLineClamp,
          height: bar.getBoundingClientRect().height,
          gap: bar.getBoundingClientRect().top - row.getBoundingClientRect().bottom,
          noSideways: document.documentElement.scrollWidth <= innerWidth,
        };
      });
      assert.ok(layout.words > 300 && !layout.hasTitleAttribute);
      assert.equal(layout.clamp, '2');
      assert.ok(layout.titleHeight <= 2 * layout.lineHeight + 1);
      assert.equal(layout.height, 48);
      assert.equal(layout.gap, 12);
      assert.ok(layout.noSideways);
      assert.equal((await visible())[0], most);
      assert.equal(await page.locator('#topic-description').isVisible(), false);
      const add = roster.getByRole('button', { name: 'Add to this topic', exact: true });
      await add.click();
      const picker = bar.locator('.topic-add-row');
      await picker.getByRole('button', { name: 'Relay', exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement?.matches('.topic-add-row input'));
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      assert.ok(await add.evaluate(button => button === document.activeElement));

      await waiting.click();
      const forYou = page.locator('.for-you-window');
      await forYou.locator(`[data-dossier="${first}"] a.for-you-dossier`).click();
      await page.locator(`[data-question-source="${first}"]:focus, [data-id="${first}"]:focus`).waitFor();
      if (await forYou.isVisible()) await forYou.getByRole('button', { name: 'Close For you' }).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      await more.click();
      await popover.locator(`[data-topic-agent="${last}"]`).waitFor();
      assert.match(await popover.locator('h2').textContent(), /more in this topic/i);
      await screenshot('popover');
      await page.keyboard.press('Escape');
      await popover.waitFor({ state: 'hidden' });
      assert.equal(await more.evaluate(button => button === document.activeElement), true);
      await more.click();
      await popover.waitFor();
      await page.mouse.click(2, 2);
      await popover.waitFor({ state: 'hidden' });

      await more.hover();
      const before = await visible();
      assert.ok(!before.includes(last));
      await fixture.control({ method: 'desktop-header-unread', actor: last });
      await more.locator('.topic-header-more-dot').waitFor();
      assert.deepEqual(await visible(), before);
      await fixture.control({ method: 'desktop-header-ask', actor: last, words: 'Can we move the last review?' });
      await waiting.getByText('4 for you', { exact: true }).waitFor();
      const foldedWait = more.locator('.pill-wait-count');
      await foldedWait.waitFor();
      assert.match(await foldedWait.innerText(), /^[1-4]$/);
      const badge = await foldedWait.evaluate(node => ({
        height: node.getBoundingClientRect().height,
        color: getComputedStyle(node).color,
        background: getComputedStyle(node).backgroundColor,
      }));
      assert.equal(badge.height, 18);
      assert.equal(badge.color, 'rgb(27, 20, 4)');
      assert.notEqual(badge.background, 'rgba(0, 0, 0, 0)');
      assert.deepEqual(await visible(), before);
      await screenshot('waiting-folded');

      await more.click();
      await popover.hover();
      await popover.locator(`[data-topic-agent="${last}"]`).waitFor();
      assert.deepEqual(await visible(), before);
      await page.mouse.click(2, 2);
      await popover.waitFor({ state: 'hidden' });
      await roster.locator(`[data-topic-agent="${last}"]`).first().waitFor();
      const after = await visible();
      assert.equal(after[0], last);
      assert.deepEqual(after.filter(id => before.includes(id)), before.filter(id => after.includes(id)));
      await page.waitForFunction(id => window.headerArrivals.includes(id), last);
      const arriving = roster.locator('.pill-arrive').filter({ has: page.locator(`[data-topic-agent="${last}"]`) });
      await arriving.evaluate(async pill => {
        const fade = pill.getAnimations().find(animation => animation.effect.getTiming().duration === 220);
        await fade?.finished;
        if (!pill.classList.contains('pill-arrive')) throw Error('The arrival ring ended with the fade');
      });
      await arriving.waitFor({ state: 'detached' });
      await screenshot('waiting-front');

      const agents = tabs.getByRole('tab', { name: /^Agents/ });
      assert.match(await agents.innerText(), /Agents\s+\d+/);
      await more.click();
      await popover.getByRole('button', { name: 'All in Agents ›' }).click();
      await tabs.getByRole('tab', { name: /^Agents/, selected: true }).waitFor();
      await page.locator('.topic-agent-roster').waitFor();
      await tabs.getByRole('tab', { name: 'Feed' }).click();
      await tabs.getByRole('tab', { name: 'Feed', selected: true }).waitFor();
      assert.equal(await page.locator('body').getAttribute('data-topic-agents'), null);

      const done = bar.getByRole('button', { name: 'Mark done' });
      assert.equal(await done.isVisible(), false);
      await fixture.control({ method: 'desktop-header-review' });
      await bar.getByText('Ready for review', { exact: true }).waitFor();
      assert.equal(await bar.getByText('Keep this note in settings.', { exact: true }).count(), 0);
      await done.click();
      await done.waitFor({ state: 'hidden' });
      assert.equal(await fixture.control({ method: 'desktop-header-state' }), 'done');

      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await bar.waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.topic-header-bar[data-phone]').waitFor();
      await page.locator('.topic-header .topic-header-roster').waitFor();
      assert.equal(await title.getAttribute('title'), await title.textContent());
      const compactAgents = tabs.getByRole('tab', { name: /^Agents/ });
      await compactAgents.click();
      await page.locator('.topic-agent-roster').waitFor();
      const crossed = await fixture.control({ method: 'desktop-header-crossed-waits' });
      await page.setViewportSize({ width: 1280, height: 930 });
      await page.locator('.topic-header-bar:not([data-phone]) .topic-header-roster').waitFor({ state: 'attached' });
      await page.goto(`${origin}/?topic=${crossed.topic}`);
      await page.locator('body[data-ready=true]').waitFor();
      const sourceCard = id => page.locator(`#messages [data-id="${id}"]`).first();
      await sourceCard(crossed.oldest).waitFor({ state: 'attached' });
      await sourceCard(crossed.newer).waitFor({ state: 'attached' });
      await waiting.getByText('2 for you', { exact: true }).click();
      const scoped = forYou.getByRole('button', { name: 'Crossed cover waits · 1' });
      await scoped.waitFor();
      assert.equal(await scoped.getAttribute('aria-pressed'), 'true');
      const roots = await forYou.locator('.for-you-list-row:visible').evaluateAll(rows => rows.map(row => row.dataset.dossier));
      assert.deepEqual(roots, [crossed.second], 'For you omits the dossier already open in the feed.');
      assert.deepEqual(errors, []);
      results.push({ colorScheme, layout, before, after, crossedWait: { roots } });
    } catch (error) {
      await screenshot('failure').catch(() => {});
      if (errors.length) console.error(errors);
      throw error;
    } finally {
      openingAttention.resolve();
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
}
assert.ok(results.length);
await writeFile(join(output, 'report.json'), JSON.stringify(results, null, 2) + '\n');
