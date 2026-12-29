// Exercise the real phone drawer, Pencil, modal Reader and Bookends rail.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode] = process.argv.slice(2);
const before = mode === '--control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild([...before ? [] : ['connection-panel.mjs'], 'release-toasts.mjs', 'read-notices.mjs',
  'outline-dossiers.mjs', 'aim.css', 'reader-dense.css']);
const report = { engine, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  const first = await control({ method: 'agent_message', sender: actor, topic_id: 't1', whole_topic: true,
    operation_id: 'connection-reader', body: 'Check Reader controls' });
  assert.equal(first.status, 'committed');
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) {
    const phone = width === 390;
    const record = { width, look, hits: [], refused: [], retries: [] };
    report.cases.push(record);
    const openPage = async () => {
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
        hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
      await page.addInitScript(({ look, scope }) => {
        localStorage.setItem('theseus-look', look);
        sessionStorage.setItem('aim-next.outline-open.' + scope, JSON.stringify({ w1: true }));
        sessionStorage.setItem('aim-next.topic-fold.' + scope + ':w1', 'open');
      }, { look, scope: JSON.stringify([instance_id, actor]) });
      page.setDefaultTimeout(8000);
      page.on('pageerror', e => report.errors.push(e.message));
    };
    await openPage();
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = key => page.screenshot({ path: join(output, look + '-' + width + '-' + key + '.png') });
    const panel = page.locator('.connection-panel');
    const inspect = async (parent, key) => {
      const dot = page.locator(parent + ' .connection-dot');
      await dot.waitFor();
      assert.equal(await page.locator('button.connection-dot').count(), 1);
      const box = await dot.boundingBox();
      assert.deepEqual([box.width, box.height], Array(2).fill(phone ? 44 : 24));
      assert.deepEqual(await dot.evaluate(button => {
        const rect = button.getBoundingClientRect();
        return [...button.closest('.reader-header, .connection-brand').querySelectorAll('button, a, h2')]
          .filter(other => {
            if (button === other) return false;
            const r = other.getBoundingClientRect();
            return r.width && r.height && rect.left < r.right && rect.right > r.left && rect.top < r.bottom && rect.bottom > r.top;
          }).map(node => node.id || node.className);
      }), []);
      record.hits.push({ key, box });
      const url = page.url();
      await shot(key);
      for (let i = 0; i < 2; i++) {
        await press(dot);
        await panel.waitFor();
        await press(panel.locator('.connection-close'));
        await panel.waitFor({ state: 'detached' });
        assert.equal(page.url(), url);
      }
    };
    if (!before) {
      await page.goto(origin + '/?topic=t1&message=' + first.result.message_id);
      await page.locator('body[data-ready=true]').waitFor();
      record.served = await verifyPencilBuild(page, build);
      await inspect('#reader:modal .reader-title-row', 'reader');
      await page.keyboard.press('Escape');
      await page.locator('#rail .connection-dot').waitFor({ state: 'attached' });
      if (phone) {
        await press(page.locator('#things-open'));
        await press(page.locator('html[data-things-open] #things #new-message'));
        await page.locator('#new-message-sheet[open]').waitFor();
        assert.equal(await page.locator('#new-message-sheet .connection-dot').count(), 0);
        await shot('pencil');
        await press(page.locator('#inline-kind-note-card'));
        assert.equal(await page.locator('#inline-kind-note-card').getAttribute('aria-selected'), 'true');
        await page.keyboard.press('Escape');
        await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
        await press(page.locator('#rail-open'));
      }
      await inspect('#rail', 'rail');
      await press(page.locator('.wordmark'));
      await inspect('#main > .brand', 'main');

      await page.close();
      await openPage();
    }

    // Lose the first batch. After contact, answered failures should use the
    // shared backoff again, then offer exactly one list-level retry.
    const notices = page.locator('.connection-panel');
    const line = page.locator('#outline .ol-topics > .ol-star-retry');
    await page.clock.install();
    let phase = 'lost';
    // Abort one batch. Hold any automatic contact retry until we have
    // recorded the warning, then let the real reader see an error reply.
    const online = Promise.withResolvers();
    await page.route('**/api/view*', async route => {
      const req = route.request().postDataJSON();
      if (req.name === 'outline_star_pages') {
        if (phase === 'lost' && !record.refused.length) {
          record.refused.push(req.args.topic_ids);
          return route.abort('failed');
        }
        if (phase === 'lost') await online.promise;
        record.retries.push({ phase, ids: req.args.topic_ids, lane: route.request().headers()['x-aim-read-class'] });
        if (phase === 'answered') return route.fulfill({
          json: { instance_id, error: { code: 'RESOURCE_NOT_CURRENT' } } });
      }
      await route.continue().catch(() => {});
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    record.served = await verifyPencilBuild(page, build);
    if (phone) await press(page.locator('#rail-open'));
    await page.locator('#outline .ol-dossiers[data-loaded]').first().waitFor({ state: 'attached' });
    assert.ok(record.refused.length);
    assert.equal(await line.count(), 0);
    if (!before) {
      const warning = page.locator('#rail .connection-dot[data-state=warn]');
      await warning.waitFor();
      await shot('bookends');
      await press(warning);
      const retry = notices.getByRole('button', { name: /^Retry starred/ });
      await retry.first().waitFor();
      assert.doesNotMatch(await page.locator('#rail').innerText(), /Starred .* could not be read|Retry starred/);
      const labels = await retry.allTextContents();
      assert.equal(new Set(labels).size, labels.length);
      await shot('starred');
      await press(retry.first());
    } else await shot('starred');
    phase = 'answered';
    online.resolve();
    if (!before) {
      await notices.getByText('No warnings.').waitFor();
      await press(notices.locator('.connection-close'));
      assert.equal(await page.locator('#rail .connection-dot').getAttribute('data-state'), 'good');
    }
    const settled = async () => {
      await page.locator('#outline .ol-dossiers[aria-busy=true]').first().waitFor({ state: 'detached' });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    };
    await settled();
    assert.ok(record.retries.some(r => r.phase === 'answered'));
    // A topic may enter view after the first batch. Advance through the
    // backoff without assuming all projections started on the same frame.
    for (let step = 0; step < 8 && !await line.count(); step++) {
      await page.clock.fastForward(10000);
      await settled();
    }
    assert.ok(record.retries.length >= 4);
    await line.waitFor();
    assert.equal(await line.count(), 1);
    assert.equal(await line.textContent(), "Starred items didn't load · Retry");
    await line.scrollIntoViewIfNeeded();
    await shot('exhausted');
    phase = 'ready';
    await press(line.locator('button'));
    await line.waitFor({ state: 'detached' });
    await settled();
    assert.ok(record.retries.some(r => r.phase === 'ready' && r.lane === 'foreground'));
    // More rows may have entered the viewport since the first miss.
    const retried = new Set(record.retries.filter(r => r.phase === 'ready').flatMap(r => r.ids));
    for (const id of record.refused.flat()) assert.ok(retried.has(id));
    assert.deepEqual(retried, new Set(record.retries.filter(r => r.phase === 'answered').flatMap(r => r.ids)));
    if (phone) await press(page.locator('#rail-close'));
    // A local draft save refused by a busy server must stay by the writing.
    await page.route('**/api/command', route => {
      if (route.request().postDataJSON().kind !== 'draft.save') return route.continue();
      record.saveRefused = true;
      return route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY', message: 'Busy' } } });
    });
    await page.keyboard.press('Alt+d');
    const field = page.locator('#inline-writing-body');
    const words = 'Keep these notes on this device until the server is available.';
    await field.fill(words);
    const save = page.locator('#inline-save-state[data-save="device"]');
    await save.waitFor();
    assert.ok(record.saveRefused);
    assert.match(await save.textContent(), /Saved on this device/);
    assert.equal(await field.inputValue(), words);
    await shot('save');
    await page.close();
    console.log(width, look, 'passed');
  }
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
