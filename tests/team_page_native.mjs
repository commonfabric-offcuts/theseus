import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

// Standalone native evidence against an isolated instance. The caller supplies
// the test browser, Playwright and its own output directory.
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
let browser, releasePage;
const cases = [];
const refreshFailures = [];
try {
  const { origin } = await fixture.control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme, hasTouch: width === 390, isMobile: width === 390, locale: 'en-US', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const reads = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
        const value = request.postDataJSON();
        reads.push(value.view ?? value.name);
      }
    });
    await page.goto(origin + '/?workspace=w1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(reads.filter(name => name === 'workspace_team').length, 0);
    await page.goto(origin + '/?team=w1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('heading', { name: 'Team', exact: true }).waitFor();
    await page.getByText('6 agents and Tony · 1 of 8 hosted seats in use').waitFor();
    assert.ok(reads.includes('workspace_team'), JSON.stringify(reads));
    assert.deepEqual(await page.locator('.team-card-name').allTextContents(),
      ['Tony', 'Builder', 'New seat', 'Relay', 'Reviewer', 'Scribe', 'Watcher']);
    await page.locator('[data-team-agent=agent-a].agent-violet').waitFor();
    await page.locator('[data-team-agent=agent-b].agent-olive').waitFor();
    const owner = page.locator('[data-team-actor=owner]');
    assert.equal(await owner.locator('.team-identity-dot').evaluate(dot => getComputedStyle(dot).backgroundColor),
      await owner.locator('.team-card-name').evaluate(name => getComputedStyle(name).color));
    const roleColor = role => page.locator(`.team-role.${role}`).evaluate(chip => getComputedStyle(chip).backgroundColor);
    assert.equal(await roleColor('owner'), await roleColor('coordinator'));
    await page.getByText('In its seat, not in Theseus yet', { exact: true }).waitFor();
    assert.match(await page.locator('[data-team-actor=agent-a]').innerText(), /Building item 230 · since/);
    assert.match(await page.locator('[data-team-actor=agent-b]').innerText(), /Waiting: 1 ask · oldest/);
    assert.match(await page.locator('[data-team-actor=watcher]').innerText(), /Idle · since/);
    assert.match(await page.locator('[data-team-actor=relay]').innerText(), /Last wrote .* ago[\s\S]*Theseus sees only what it posts/);
    assert.match(await page.locator('[data-team-actor=scribe]').innerText(), /4 waiting since [\s\S]*Last visible turn/);
    const geometry = await page.evaluate(() => {
      const grid = document.querySelector('.team-grid');
      return { columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        width: document.documentElement.scrollWidth, viewport: innerWidth };
    });
    assert.equal(geometry.columns, width === 390 ? 1 : 3);
    assert.equal(geometry.width, geometry.viewport);
    await page.screenshot({ path: join(output, `team-${width}-${colorScheme}.png`), fullPage: true });

    const ask = page.locator('[data-team-actor=agent-b]').getByRole('button', { name: '1 ask', exact: true });
    if (width === 390) await ask.tap(); else await ask.click();
    const sheet = page.getByRole('dialog', { name: 'Open asks · Reviewer' });
    const link = sheet.getByRole('link');
    await link.waitFor();
    assert.match(await link.getAttribute('href'), /^\?topic=t1&message=m-/);
    if (width === 390) {
      const placement = await sheet.evaluate(dialog => ({
        bottom: dialog.getBoundingClientRect().bottom,
        viewport: visualViewport.offsetTop + visualViewport.height,
      }));
      assert.ok(Math.abs(placement.bottom - placement.viewport) <= 1, JSON.stringify(placement));
      await sheet.getByRole('button', { name: 'Close' }).tap();
    } else await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(await ask.evaluate(button => button === document.activeElement), true);
    const more = page.getByRole('button', { name: 'More for Reviewer', exact: true });
    await more.click();
    await page.keyboard.press('Tab');
    const category = page.getByRole('button', { name: 'Waiting deliveries · 1' });
    assert.equal(await category.evaluate(button => button === document.activeElement), true);
    await page.keyboard.press('Enter');
    const deliveries = page.getByRole('dialog', { name: 'Waiting deliveries · Reviewer' });
    const close = deliveries.getByRole('button', { name: 'Close', exact: true });
    assert.equal(await close.evaluate(button => button === document.activeElement), true);
    await deliveries.getByRole('link').waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await deliveries.getByRole('link').evaluate(link => link === document.activeElement), true);
    await page.keyboard.press('Escape');
    await deliveries.waitFor({ state: 'hidden' });
    if (width === 1280 && colorScheme === 'light') {
      let pageHeld;
      const held = new Promise(resolve => { pageHeld = resolve; });
      const resume = new Promise(resolve => { releasePage = resolve; });
      let delayNext = true;
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name === 'workspace_team_holds' && request.args.category === 'teams') {
          request.args.limit = 1;
          if (request.args.cursor && delayNext) {
            delayNext = false;
            const response = await route.fetch({ postData: request });
            pageHeld();
            await resume;
            await route.fulfill({ response });
          } else await route.continue({ postData: request });
        } else await route.continue();
      });
      await page.getByRole('button', { name: 'More for Builder', exact: true }).click();
      await page.getByRole('button', { name: 'Team outcomes · 2' }).click();
      const teams = page.getByRole('dialog', { name: 'Team outcomes · Builder' });
      const first = await teams.getByRole('link', { name: 'Hidden', exact: true }).elementHandle();
      const nextPage = teams.getByRole('button', { name: 'More', exact: true });
      await nextPage.click();
      await held;

      const firstPageRecheck = page.waitForResponse(response => {
        const request = response.request().postDataJSON();
        return request?.name === 'workspace_team_holds' && request.args.category === 'teams' && !request.args.cursor;
      });
      await fixture.control({ method: 'unrelated-commit', color: 'green', revision: 1 });
      await firstPageRecheck;
      await page.waitForFunction(() => !document.querySelector('.team-sheet-more').hasAttribute('aria-disabled'));

      const second = teams.getByRole('link', { name: 'Release work', exact: true });
      const keptExpansion = await second.count() === 1;
      if (!keptExpansion) refreshFailures.push('A Team refresh lost the pending More click.');
      assert.ok(await first.evaluate(link => link.isConnected), 'The confirmed first page keeps its links');
      releasePage();
      if (!keptExpansion) await nextPage.click();
      const focused = await second.elementHandle();
      assert.ok(await focused.evaluate(link => link === document.activeElement));
      const rechecked = page.waitForResponse(response => {
        const request = response.request().postDataJSON();
        return request?.name === 'workspace_team_holds' && request.args.category === 'teams' && request.args.cursor;
      }, { timeout: 3500 }).then(response => response.finished().then(() => true), () => false);
      await fixture.control({ method: 'unrelated-commit', color: 'peach', revision: 2 });
      const checked = await rechecked;
      if (checked) await page.waitForFunction(() => !document.querySelector('.team-sheet-more').hasAttribute('aria-disabled'));
      if (!checked || !await focused.evaluate(link => link.isConnected && link === document.activeElement)) {
        refreshFailures.push('An unchanged Team refresh dropped the second page or moved focus.');
      }
      await fixture.control({ method: 'revoke-team' });
      await teams.getByRole('link', { name: 'Hidden', exact: true }).waitFor({ state: 'detached' });
      await teams.getByRole('link', { name: 'Release work', exact: true }).waitFor();
      assert.equal(await page.locator('.team-sheet a[href="?workspace=hidden-outcome"]').count(), 0);
    }
    if (width === 390 && colorScheme === 'dark') {
      await fixture.control({ method: 'revoke-viewer' });
      await page.waitForFunction(() => document.querySelector('.team-grid').childElementCount === 0);
      if (await page.locator('.team-back').textContent() !== '← Outcome') {
        refreshFailures.push('A denied Team refresh kept the former outcome title.');
      }
    }
    cases.push({ width, colorScheme, columns: geometry.columns, errors });
    assert.deepEqual(errors, []);
    await context.close();
  }
  assert.deepEqual(refreshFailures, []);
} finally {
  releasePage?.();
  await browser?.close();
  child.stdin.end();
  const exited = await fixture.exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ cases, fixtureExit: exited.code, refreshFailures }, null, 2));
  assert.equal(exited.code, 0, fixture.errors());
}
