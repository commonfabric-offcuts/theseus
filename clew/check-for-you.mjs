import { beforePreload } from './check-cold.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_CHROME && AIM_PLAYWRIGHT_CORE);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-for-you.py', import.meta.url)), fixture, scratch, ...(checkout ? ['--checkout', checkout] : [])],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

// Keep the app's CSP intact. The browser driver can otherwise compile
// polling strings with eval, which is disabled on this page.
async function until(page, predicate, value, { timeout = 6500 } = {}) {
  const end = Date.now() + timeout;
  while (!await page.evaluate(predicate, value)) {
    if (Date.now() > end) throw Error('Condition not reached: ' + predicate);
    await page.waitForTimeout(30);
  }
}

// Opening in a background People tab can put the first badge read behind
// identity confirmation. Nothing else should have to wake it, even when
// the server refuses more reads than the ordinary retry budget allows.
async function checkReturn(browser, { origin, instance }, changed) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const page = await browser.newPage();
  let probes = 0, reads = 0;
  try {
    await page.addInitScript(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }));
    await page.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch(), answer = await response.json();
      if (++probes > 1 && changed) answer.actor = 'visitor';
      await route.fulfill({ response, json: { ...answer, person: true } });
    });
    await page.route(origin + '/api/view', route => {
      if (route.request().postDataJSON().name === 'for_you' && ++reads <= 4)
        return route.fulfill({ status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY' } } });
      return route.continue();
    });
    await page.goto(origin + '/clew/');
    await page.locator('#for-you:not([hidden])').waitFor({ state: 'attached', timeout: 6500 });
    assert.equal(reads, 0);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    if (changed) {
      await page.locator('#load-error').waitFor({ timeout: 6500 });
      assert(await page.locator('#for-you').isHidden());
      assert.equal(reads, 0);
    } else {
      await until(page, () => document.querySelector('#for-you-waiting').textContent.trim() === '3',
        null, { timeout: 12000 });
      assert.equal(reads, 5);
    }
    assert(probes >= 2);
  } finally { await page.close(); }
}

async function check(browser, width, { origin, instance, ask, second, preview, arrival, elsewhere }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: 'dark' });
  const requests = [], assets = [], errors = [];
  await beforePreload(page);
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === origin + '/api/view') requests.push(request.postDataJSON().name);
    const path = new URL(request.url()).pathname;
    if (/\/(?:for-you\.(?:mjs|css)|ask\.css)$/.test(path)) assets.push(path);
  });
  const gate = Promise.withResolvers(), sessionGate = Promise.withResolvers();
  let bootstrapReads = 0, changedAsk = false, pendingSource;
  const sendAttempts = [];
  page.on('request', request => {
    if (request.url() === origin + '/api/command' && request.postDataJSON().kind === 'submission.prepare')
      sendAttempts.push(request);
  });
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'source' && args.source_ref?.id === ask && pendingSource) {
        const pending = pendingSource;
        pending.started.resolve();
        await pending.release.promise;
        try { await route.continue(); }
        catch { /* closing the panel canceled the read */ }
        finally { pending.finished.resolve(); }
        return;
      }
      if (name === 'source' && changedAsk && args.source_ref?.id === ask) {
        const response = await route.fetch(), source = await response.json();
        return route.fulfill({ response, json: { ...source, revision: source.revision + 1 } });
      }
      await route.continue();
    });
    if (width === 1440) await page.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch(), answer = await response.json();
      if (++bootstrapReads > 1) await sessionGate.promise;
      await route.fulfill({ response, json: { ...answer, person: true } });
    });
    await page.route(origin + '/api/command', async route => {
      if (route.request().postDataJSON().kind === 'message.thumb') {
        await gate.promise;
      }
      await route.continue();
    });
    const trigger = page.locator('#for-you');
    const url = new URL('/clew/', origin);
    url.search = new URLSearchParams({ topic: 'orchard', message: ask }).toString();
    await page.goto(url.href);
    await page.locator('.message-card:visible').first().waitFor();
    assert.equal(await trigger.count(), 1, 'For you is missing from the reader');
    await trigger.waitFor();
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    assert.deepEqual(assets.map(path => path.split('/').at(-1)), ['ask.css']);
    assert(!requests.some(name => ['coming_up', 'deliveries'].includes(name)));
    const waitCount = count => until(page, expected =>
      document.querySelector('#for-you-waiting').textContent.trim() === expected, count ? String(count) : '');
    await waitCount(3);
    assert.equal((await trigger.textContent()).trim(), 'For you 3');
    const main = page.locator('#reply textarea');
    await main.fill('The soil survey also needs to finish.');
    if (width === 390) {
      assert(await trigger.isHidden());
      await page.locator('#reply [data-close]').click();
      await trigger.waitFor();
    }
    const overlay = page.getByRole('dialog', { name: 'For you' });
    const row = id => overlay.locator('article[data-message="' + id + '"]');
    await trigger.click();
    const heading = overlay.locator('#for-you-title');
    const line = id => row(id).locator('..').locator('.for-you-line-button');
    assert(await heading.evaluate(node => node === document.activeElement));
    await heading.press('Enter');
    assert(await overlay.isVisible());
    if (width !== 390) {
      await page.mouse.click(10, 10);
      await overlay.waitFor({ state: 'detached' });
      assert(await trigger.evaluate(node => node === document.activeElement));
      await trigger.click();
      await overlay.waitFor();
      const { x, y, width, height } = await trigger.boundingBox();
      await page.mouse.click(x + width / 2, y + height / 2);
      await overlay.waitFor({ state: 'detached' });
      await trigger.click();
    }
    await row(ask).waitFor();
    await line(second).waitFor();
    await line(preview).waitFor();
    assert.equal(await heading.innerText(), 'For you 3');
    await row(arrival).waitFor();
    await row(elsewhere).waitFor();
    const snippet = await row(arrival).locator('.for-you-snippet').textContent();
    assert.match(snippet, /The evening ferry will be ten minutes late\. The last boat still calls at the island\. Wait at the east dock\./);
    assert(!/Earlier ferry schedule|Beyond the preview|\*\*/u.test(snippet));
    assert.deepEqual(assets.map(path => path.split('/').at(-1)).sort(), ['ask.css', 'for-you.css', 'for-you.mjs']);
    const geometry = await overlay.boundingBox();
    assert.equal(geometry.width, width === 390 ? 390 : 442);
    assert.equal(geometry.y, width === 390 ? 0 : 15);
    if (CLEW_PICTURES) {
      await page.evaluate(() => document.fonts.ready);
      const engine = browser.browserType().name();
      await page.screenshot({ path: join(CLEW_PICTURES, engine + '-for-you-' + width + '.png') });
      if (engine === 'webkit' && width !== 1280) {
        await row(arrival).evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: join(CLEW_PICTURES, engine + '-for-you-new-' + width + '.png') });
        await overlay.evaluate(node => { node.scrollTop = 0; });
      }
    }
    const initialAttention = requests.filter(name => name === 'attention').length;
    assert.equal(await overlay.locator('.for-you-scope').count(), 0);
    assert.equal(await overlay.locator('.for-you-waiting article[data-message]:visible').count(), 1);
    await line(preview).click();
    assert.equal(await row(preview).locator('.for-you-description').textContent(), 'The new seed packet labels are ready.');
    assert.equal((await trigger.textContent()).trim(), 'For you 3');
    if (width === 1440) {
      const order = () => overlay.locator('.for-you-new-row').evaluateAll(rows => rows.map(row => row.dataset.message));
      const original = await order();
      const kept = row(arrival).locator('.for-you-meta a').first();
      await kept.focus();
      host.stdin.write('tell\n');
      const { arrival: incoming } = JSON.parse((await lines.next()).value);
      await row(incoming).waitFor();
      assert.deepEqual(await order(), [incoming, ...original]);
      assert(await kept.evaluate(link => link === document.activeElement));
    }

    await Promise.all([
      page.waitForRequest(request => request.url() === origin + '/api/command' &&
        request.postDataJSON().kind === 'message.thumb'),
      row(preview).getByRole('button', { name: 'Accept' }).click(),
    ]);
    assert(await row(preview).isVisible(), 'A pending save must leave the row in place');
    gate.resolve();
    await row(preview).waitFor({ state: 'detached' });
    await waitCount(2);
    await overlay.getByText('Accepted', { exact: true }).waitFor();
    assert(await line(second).evaluate(el => el === document.activeElement));
    assert.equal(await heading.innerText(), 'For you 2');
    await line(ask).click();
    await row(arrival).getByRole('button', { name: 'Seen', exact: true }).click();
    await row(arrival).waitFor({ state: 'detached' });
    assert(await row(elsewhere).isVisible());
    assert.equal(requests.filter(name => name === 'attention').length, initialAttention);

    const answer = row(ask).getByRole('button', { name: 'Answer in your own words' });
    const writing = row(ask).getByRole('textbox', { name: 'Write a reply' });
    const dismiss = overlay.getByRole('button', { name: 'Close For you' });
    for (const closePending of [() => dismiss.click(), () => page.keyboard.press('Escape')]) {
      pendingSource = { started: Promise.withResolvers(), release: Promise.withResolvers(), finished: Promise.withResolvers() };
      await answer.click();
      await Promise.race([pendingSource.started.promise,
        page.waitForTimeout(3200).then(() => { throw Error('Source read did not start.'); })]);
      await closePending();
      await overlay.waitFor({ state: 'detached' });
      assert(await trigger.evaluate(node => node === document.activeElement));
      await trigger.click();
      await row(ask).waitFor();
      pendingSource.release.resolve();
      await pendingSource.finished.promise;
      pendingSource = null;
      assert.equal(await writing.count(), 0);
    }
    if (width === 1440) {
      changedAsk = true;
      await answer.click();
      await row(ask).getByText('This message changed. Your draft is kept.').waitFor();
      assert.equal(await writing.count(), 0);
      changedAsk = false;
    }
    await answer.click();
    await writing.waitFor();
    assert.equal(await writing.inputValue(), 'The soil survey also needs to finish.');
    await writing.fill('I’ll take the south wall after the survey.');
    const secondWriter = row(second).getByRole('textbox', { name: 'Write a reply' });
    await line(second).click();
    await row(second).getByRole('button', { name: 'Answer in your own words' }).click();
    await secondWriter.waitFor();
    assert.equal(await secondWriter.inputValue(), '');
    await secondWriter.fill('Leave this second reply unsent.');
    await line(ask).press('Enter');
    await answer.click();
    await writing.waitFor();
    assert.equal(await writing.inputValue(), 'I’ll take the south wall after the survey.');
    if (width === 1440) {
      const verifying = page.waitForRequest(origin + '/api/bootstrap');
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await verifying;
      assert(await overlay.isVisible());
      assert(await page.locator('#clew').isVisible());
      sessionGate.resolve();
      await writing.waitFor();
      assert.equal(await writing.inputValue(), 'I’ll take the south wall after the survey.');
      changedAsk = true;
      await writing.press('Meta+Enter');
      await row(ask).getByText(/read the new message before sending/).waitFor();
      assert.equal(sendAttempts.length, 0);
      changedAsk = false;
    }
    await dismiss.click();
    await overlay.waitFor({ state: 'detached' });
    await until(page, () => document.querySelector('#reply textarea')?.value === 'I’ll take the south wall after the survey.');
    const switchTopic = async id => {
      if (width === 390) await page.locator('#phone-nav [aria-controls=topic-panel]').click();
      await page.locator('#outline a[data-topic-id=' + id + ']').click();
    };
    await switchTopic('harbor');
    await page.locator('#clew[data-topic=harbor]').waitFor();
    await switchTopic('orchard');
    await page.locator('#clew[data-topic=orchard] #reply[data-journal=ready] textarea').waitFor();
    if (width === 390 && await page.locator('#reply [data-close]').isVisible()) {
      await page.locator('#reply [data-close]').click();
    }
    await trigger.click();
    await row(ask).getByRole('button', { name: 'Answer in your own words' }).click();
    await writing.waitFor();
    assert.equal(await writing.inputValue(), 'I’ll take the south wall after the survey.');
    await writing.press('Meta+Enter');
    await row(ask).waitFor({ state: 'detached' });
    await line(second).click();
    await row(second).getByRole('button', { name: 'Later', exact: true }).click();
    await page.getByRole('dialog', { name: 'Snooze until' }).getByRole('button', { name: /In 1 hour/ }).click();
    await row(second).waitFor({ state: 'detached' });
    await waitCount(0);
    assert(await dismiss.evaluate(el => el === document.activeElement));
    assert.equal(await heading.innerText(), 'For you');
    await overlay.getByText('Nothing waiting for you', { exact: true }).waitFor();
    assert.deepEqual(await overlay.locator('.for-you-done strong').allTextContents(), ['Answered', 'Later']);
    await overlay.locator('.for-you-upcoming').filter({ hasText: /next seed delivery/ }).waitFor();
    assert.deepEqual(errors, []);
    return { width, coldAssets: 0, forYouAssets: assets.length, countReads: initialAttention,
      confirmedPreview: true, seen: true, draft: true, answered: true, snoozed: true,
      plainExcerpts: true, focusTitle: true, outsideDismiss: width !== 390, exactCount: true,
      closeWhileLoading: true, escapeWhileLoading: true, navigationAfterClose: true };
  } catch (error) {
    console.error({ width, assets, requests, errors, dialog: (await page.locator('#for-you-dialog').allTextContents())[0] });
    throw error;
  } finally {
    gate.resolve();
    sessionGate.resolve();
    pendingSource?.release.resolve();
    await page.close();
  }
}

try {
  let first = true;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1280, 390]) {
        if (!first) host.stdin.write('fresh\n');
        first = false;
        const { done, value } = await lines.next();
        assert(!done, 'Disposable fixture did not start');
        const board = JSON.parse(value);
        if (width === 1440) {
          await checkReturn(browser, board, true);
          await checkReturn(browser, board, false);
        }
        console.log(JSON.stringify({ engine: engine.name(), version: browser.version(),
          ...await check(browser, width, board) }));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end();
  await exited;
}
