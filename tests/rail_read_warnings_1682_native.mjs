// Run from the served checkout. The control uses this same probe against
// its own built modules and expects the old rail banner.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode] = process.argv.slice(2);
const before = mode === '--control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['api.mjs', 'lines.mjs', 'release-toasts.mjs', 'connection-panel.mjs', 'read-notices.mjs', 'wiki-completion.mjs']);
const report = { engine, before, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-completion-fixture']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) {
    const phone = width === 390;
    const record = { width, look, checks: [], held: [] };
    report.cases.push(record);
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(origin + '/?topic=t1');
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    await page.waitForLoadState('networkidle');
    record.served = await verifyPencilBuild(page, build);
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = key => page.screenshot({ path: join(output, look + '-' + width + '-' + key + '.png') });
    // Opening the phone rail can itself start reads. Hold unrelated
    // responses so only the deliberate success below can clear a warning.
    const resume = Promise.withResolvers();
    await page.route('**/api/view*', async route => {
      record.held.push(route.request().postDataJSON().name);
      await resume.promise;
      await route.continue().catch(() => {});
    });
    page.once('close', resume.resolve);
    if (phone) await press(page.locator('#rail-open'));
    const dot = page.locator('#rail .connection-dot');
    const panel = page.locator('.connection-panel');
    const banners = page.locator('#page-notices > :visible');
    await dot.waitFor();
    // Use the running page's actual registrations and built exports. Only
    // the response to this extra Api instance is controlled by the probe.
    await page.evaluate(async () => {
      const entry = document.querySelector('script[type=module][src$="/app.mjs"]').src;
      const { Api } = await import(new URL('api.mjs', entry));
      const { showLine } = await import(new URL('lines.mjs', entry));
      window.probe = async ({ id, name, status, code, action }) => {
        const line = document.getElementById(id);
        if (!status) return showLine(line, '');
        const body = code ? { error: { code, message: 'Refusal detail' } } : {};
        const api = new Api('fixture', () => new Response(JSON.stringify(body), { status }), async () => {});
        try {
          if (name) await api.view(name, {}, { readClass: id === 'app-status' ? 'background' : 'foreground' });
          else await api.command({ kind: 'draft.save' });
        } catch (error) {
          if (error.details?.error?.code !== code) throw error;
          const button = document.createElement('button');
          button.textContent = 'Try saving';
          showLine(line, action ? [error, button] : error);
          return;
        }
        if (code) throw Error('Expected a failed request');
      };
    });
    const probe = data => page.evaluate(data => window.probe(data), data);
    await page.waitForFunction(async () => {
      const entry = document.querySelector('script[type=module][src$="/app.mjs"]').src;
      return (await import(new URL('api.mjs', entry))).contact.live;
    });
    for (const [id, name, status, code, subject] of [
      ['app-status', 'pipeline', 500, 'REQUEST_UNCONFIRMED', 'the pipeline'],
      ['topic-navigation-status', 'topic', 500, 'REQUEST_UNCONFIRMED', 'this topic'],
      ['app-status', 'person_shared', 500, 'REQUEST_UNCONFIRMED', 'shared items'],
      ['topic-navigation-status', 'person_shared', 503, 'SERVER_BUSY', 'shared items'],
      ['app-status', 'people', 503, 'DATABASE_BUSY', 'People'],
      ['topic-navigation-status', 'topic_pins', 503, 'UNAVAILABLE', 'pinned messages'],
    ]) {
      for (let repeat = 0; repeat < 2; repeat++) await probe({ id, name, status, code });
      const state = await dot.getAttribute('data-state');
      const lines = await banners.allInnerTexts();
      record.checks.push({ id, name, status, code, state, lines });
      if (before) {
        assert.equal(await page.locator('#' + id).isVisible(), true);
        if (name === 'pipeline') await shot('banner');
        if (name === 'topic' || name === 'person_shared' && status === 500) {
          assert.match(lines.join(' '), name === 'topic' ? /Couldn’t refresh this topic/ : /Couldn’t refresh this view/);
          await shot(name + '-banner');
        }
      } else {
        assert.deepEqual(lines, []);
        assert.equal(state, 'warn');
        if (name === 'pipeline') await shot('dot');
        await press(dot);
        const warning = panel.getByText('Couldn’t refresh ' + subject + '.', { exact: true });
        await warning.waitFor();
        assert.equal(await warning.count(), 1);
        assert.match(await panel.innerText(), /A refresh didn’t finish/);
        assert.match(await panel.innerText(), /Live updates are on/);
        assert.doesNotMatch(await panel.innerText(), /this view|Refusal detail|reconnecting|paused/i);
        assert.match(await dot.getAttribute('aria-label'), /refresh failed/);
        if (status === 500) await shot(name);
      }
      if (!before && name === 'topic_pins') {
        await press(panel.getByRole('button', { name: 'Try now', exact: true }));
      } else await probe({ id, name: 'workspace', status: 200 });
      if (before) {
        assert.equal(await dot.getAttribute('data-state'), 'good');
        assert.equal(await page.locator('#' + id).isVisible(), true, 'stale banner after successful read');
        await probe({ id });
      } else {
        await panel.getByText('No warnings.').waitFor();
        assert.equal(await dot.getAttribute('data-state'), 'good');
        if (name === 'pipeline') await shot('recovered');
        if (name === 'topic_pins') await shot('try-now');
        await press(panel.locator('.connection-close'));
      }
    }
    const id = 'app-status';
    await probe({ id, status: 503, code: 'REQUEST_UNCONFIRMED' });
    const app = page.locator('#app-status');
    assert.ok(await app.isVisible());
    assert.match(await app.innerText(), /couldn’t confirm the request/);
    await shot('write');
    await probe({ id, name: 'people', status: 403, code: 'FORBIDDEN', action: true });
    const retry = app.getByRole('button', { name: 'Try saving' });
    assert.ok(await retry.isVisible());
    if (!before) {
      await probe({ id, name: 'people', status: 500, code: 'REQUEST_UNCONFIRMED' });
      assert.equal(await dot.getAttribute('data-state'), 'warn');
      assert.ok(await retry.isVisible());
      await probe({ id, name: 'people', status: 200 });
      assert.ok(await retry.isVisible());
    }
    assert.match(await app.innerText(), /Refusal detail/);
    await shot('refusal');
    resume.resolve();
    await page.close();
    console.log(width, look, 'passed');
  }
  // Exercise the actual follow-up after a committed choice. Converting
  // its read error to a string here used to bypass the registered line.
  const { ask } = await control({ method: 'wiki_completion_setup', proposed: true, before: false });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
  await page.waitForLoadState('networkidle');
  await verifyPencilBuild(page, build);
  const card = page.locator('#messages .message-card[data-id="' + ask + '"]');
  await card.waitFor();
  if (!await card.locator(':scope > .message-preview').isVisible()) await card.locator('.stack-head .stack-who').click();
  const earlier = [], resume = Promise.withResolvers();
  page.once('close', resume.resolve);
  await page.route('**/api/view*', async route => {
    if (!report.failedWiki && route.request().postDataJSON().name === 'knowledge_wiki') {
      report.failedWiki = true;
      // A choice also refreshes the feed. Finish those earlier reads
      // before failing the follow-up, then hold later ones for the frame.
      await Promise.all(earlier.map(async request => (await request.response())?.finished()));
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'Fixture' } } });
    }
    if (report.failedWiki) await resume.promise;
    else earlier.push(route.request());
    await route.continue().catch(() => {});
  });
  const choice = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === 'message.choose');
  await card.locator('.message-ask-choices button[data-option="Review proposals"]').first().click();
  const receipt = await (await choice).json();
  assert.equal(receipt.status, 'committed');
  assert.equal(receipt.result.message_id, ask);
  const notice = page.locator('#topic-navigation-status');
  if (before) {
    await notice.waitFor();
    assert.match(await notice.textContent(), /Couldn’t refresh Knowledge/);
  } else {
    await page.locator('#rail .connection-dot[data-state=warn]').click();
    await page.locator('.connection-panel').getByText('Couldn’t refresh Knowledge.', { exact: true }).waitFor();
    assert.equal(await notice.isVisible(), false);
  }
  assert.equal(report.failedWiki, true);
  await page.screenshot({ path: join(output, 'wiki-choice.png') });
  resume.resolve();
  await page.close();
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}
