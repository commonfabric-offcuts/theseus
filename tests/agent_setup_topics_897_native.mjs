import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
for (const phone of [false, true]) {
  const width = phone ? 390 : 1280;
  const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const fullTitle = await fixture.control({ method: 'setup-topics-undo-title' });
    assert.ok(fullTitle.length > 1024);
    page = await browser.newPage({ viewport: { width, height: 890 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(9000);
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() !== 'POST' || !request.url().endsWith('/api/command')) return;
      const body = request.postDataJSON();
      if (body?.kind === 'participation.set' && body?.args?.actor_id === 'agent-a') requests.push(body);
    });
    const press = control => phone ? control.tap() : control.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const pill = page.locator('.topic-header-roster [data-topic-team="agent-a"]:not(.topic-header-measure *)');
    await pill.waitFor({ state: 'attached' });
    await press(page.getByRole('tab', { name: /^Agents/ }));
    await press(page.locator('.team-grid [data-team-actor="agent-a"]').getByRole('button', { name: 'Builder', exact: true }));
    await press(page.locator('[data-agent-view="agent-a"]').getByRole('button', { name: 'Agent setup', exact: true }));
    const topics = page.locator('.team-inline-setup').getByRole('button', { name: 'Topics…', exact: true });
    const joinedTopic = page.locator('[id$="-joined-topics"] a[href^="?topic=t1"]');
    await joinedTopic.waitFor({ state: 'attached' });
    await press(topics);
    const dialog = page.getByRole('dialog', { name: 'Topics Builder is in', exact: true });
    const row = dialog.locator('.agent-setup-topic').filter({ has: page.getByRole('link', { name: 'Topic', exact: true }) });
    const long = dialog.locator('.agent-setup-topic').filter({ has: page.getByRole('link', { name: /^A long title about workshop/ }) });
    const longLink = long.getByRole('link');
    const status = words => dialog.getByRole('status').filter({ hasText: words });
    const undo = dialog.getByRole('button', { name: 'Undo', exact: true });
    const remove = locator => locator.getByRole('button', { name: /^Remove Builder from/ });
    const addition = page.locator('.topic-agent-roster button[aria-label="Add Builder"]');
    await long.waitFor();
    const layout = await long.evaluate(node => {
      const title = node.querySelector('.agent-card-topic-title');
      const action = node.querySelector('button');
      const bounds = node.closest('dialog').getBoundingClientRect();
      return { lines: title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight),
        clamp: getComputedStyle(title).webkitLineClamp,
        clipped: title.scrollHeight > title.clientHeight,
        fits: action.getBoundingClientRect().right <= bounds.right && node.scrollWidth <= node.clientWidth + 1 };
    });
    assert.ok(Math.abs(layout.lines - 2) < 0.15 && layout.clamp === '2' && layout.clipped && layout.fits,
      `${width}: a long title uses two lines and leaves the action in view: ${JSON.stringify(layout)}`);
    if (phone) await longLink.focus();
    else await longLink.hover();
    await dialog.getByRole('link', { name: fullTitle, exact: true }).waitFor();
    assert.equal(await longLink.getAttribute('title'), fullTitle);
    await page.screenshot({ path: join(output, `topics-${width}.png`) });

    let releaseView;
    const gate = new Promise(resolve => { releaseView = resolve; });
    await page.route('**/api/view', async route => {
      const req = route.request().postDataJSON();
      if (req?.name === 'workspace_team_agent_dossiers' || req?.name === 'topic' && req.args.topic_id === 't1') await gate;
      return route.continue();
    });
    let conflicts = 2, secondStarted, releaseSecond;
    const secondRequest = new Promise(resolve => { secondStarted = resolve; });
    const secondGate = new Promise(resolve => { releaseSecond = resolve; });
    await page.route('**/api/command', async route => {
      const req = route.request().postDataJSON();
      if (!conflicts || req?.kind !== 'participation.set' ||
          req.target.topic_id !== 'build-topic' || req.args.present) return route.continue();
      conflicts--;
      if (!phone && conflicts === 1) {
        secondStarted();
        await secondGate;
      }
      return route.fulfill({ status: 200, json: { operation_id: req.operation_id, instance_id: req.instance_id,
        kind: req.kind, status: 'rejected', recorded: true, error: {
          code: 'REVISION_CONFLICT', message: 'The topic changed.',
          current_versions: { topic_revision: req.expected.topic_revision + 1 },
        } } });
    });
    try {
      await press(remove(row));
      await status('Removed from Topic').waitFor();
      await row.waitFor({ state: 'detached' });
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.locator('.topic-header-bar[data-pinned]').waitFor({ state: 'detached' });
      await pill.waitFor({ state: 'detached' });
      await addition.waitFor({ state: 'attached' });
      await page.screenshot({ path: join(output, `undo-${width}.png`) });
      await press(remove(long));
      if (!phone) {
        await secondRequest;
        await press(undo);
        await status('Undoing…').waitFor();
        await new Promise(resolve => setTimeout(resolve, 6100));
        assert.deepEqual(requests.filter(req => req.target.topic_id === 't1').map(req => req.args.present), [false],
          'Undo waits for the pending removal instead of sending concurrently');
        releaseSecond();
      }
      await long.getByRole('status').filter({ hasText: 'Someone else changed this at the same moment.' }).waitFor();
      if (phone) {
        assert.equal(await undo.isVisible(), true);
        await status('Removed from Topic').waitFor();
        await page.screenshot({ path: join(output, `row-refusal-${width}.png`) });
        await press(undo);
      }
      await status('Added back to Topic').waitFor();
      await row.waitFor();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await pill.waitFor({ state: 'attached' });
      await addition.waitFor({ state: 'detached' });
      assert.deepEqual(requests.filter(req => req.target.topic_id === 't1').map(req => req.args.present), [false, true]);
      await press(dialog.getByRole('button', { name: 'Close', exact: true }));
      await dialog.waitFor({ state: 'detached' });
      await joinedTopic.waitFor({ state: 'attached' });
    } finally {
      releaseSecond();
      releaseView();
    }
    await press(topics);
    await long.waitFor();

    if (!phone) {
      let began, finish;
      const started = new Promise(resolve => { began = resolve; });
      const waiting = new Promise(resolve => { finish = resolve; });
      const delaySuccess = async route => {
        const req = route.request().postDataJSON();
        if (req?.kind === 'participation.set' && req.target.topic_id === 'build-topic' && !req.args.present) {
          began();
          await waiting;
        }
        return route.fallback();
      };
      await page.route('**/api/command', delaySuccess);
      try {
        await press(remove(row));
        await status('Removed from Topic').waitFor();
        await press(remove(long));
        await started;
        await press(undo);
        await status('Undoing…').waitFor();
        finish();
        await status('Added back to Topic').waitFor();
        await status('Removed from A long title about workshop').waitFor();
        await row.waitFor();
        assert.equal(await undo.getAttribute('aria-disabled'), null, 'the newer Undo remains enabled');
        await press(undo);
        await long.waitFor();
      } finally {
        finish();
        await page.unroute('**/api/command', delaySuccess);
      }
    }

    const priorRequests = requests.length;
    await press(remove(long));
    await undo.waitFor();
    await press(undo);
    await long.waitFor();
    assert.deepEqual(requests.slice(priorRequests).filter(req => req.target.topic_id === 'build-topic').map(req => req.args.present),
      [false, true]);
    await press(remove(long));
    await undo.waitFor();
    const shownAt = Date.now();
    await undo.waitFor({ state: 'hidden' });
    assert.ok(Date.now() - shownAt >= 5300, 'Undo stays available for the six-second window');
    assert.equal(await long.count(), 0);
    assert.deepEqual(requests.slice(priorRequests).filter(req => req.target.topic_id === 'build-topic').map(req => req.args.present),
      [false, true, false]);

    if (!phone) {
      await press(remove(row));
      await undo.waitFor();
      await fixture.control({ method: 'setup-topics-fill' });
      const refused = page.waitForResponse(async response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'participation.set' &&
        (await response.json()).error?.code === 'TOO_MANY_PARTICIPANTS');
      await press(undo);
      await status("Topic is full, so Builder wasn't added back.").waitFor();
      await refused;
      assert.equal(await page.locator('#participants > .notice:not([hidden])').count(), 0,
        'a refusal from the sheet stays out of the header strip');
      assert.equal(await row.count(), 0);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.locator('.topic-header-bar[data-pinned]').waitFor({ state: 'detached' });
      await pill.waitFor({ state: 'detached' });
      await page.screenshot({ path: join(output, 'full-1280.png') });
    }
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}: long titles, six-second Undo, open topic projections and remote-topic restore`);
  } catch (error) {
    await page?.screenshot({ path: join(output, `failure-${width}.png`) }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
