// A disposable Core records the runs and schedule. Only the draft and
// identity checks substitute projected data. No commands use that data.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(browser, engine, width) {
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('check-cover-actions.py', import.meta.url)),
    fixture, scratch, checkout], { stdio: ['pipe', 'pipe', 'inherit'] });
  const stopped = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const cover = () => { host.stdin.write('cover\n'); return read(); };
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
  page.setDefaultTimeout(7000);
  const press = node => phone ? node.tap() : node.click();
  const visits = watchPage(page), requests = [];
  const panel = page.locator('#thread-cover');
  const row = id => panel.locator('[data-cover-action="' + id + '"]');
  const run = id => row(id).getByRole('button', { name: /^Run · / });
  const schedule = id => row(id).getByRole('button', { name: /^Schedule / });
  async function picture(name) {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + name + '.png') });
  }
  try {
    const { origin, instance, root, done, failed, cover_revision } = await read();
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    const url = origin + '/clew/?topic=orchard&message=' + root;
    let lose = 'before';
    await page.route(origin + '/api/command', async route => {
      const req = route.request().postDataJSON();
      if (!['action.run', 'action.schedule'].includes(req.kind)) return route.continue();
      requests.push(req);
      if (req.kind === 'action.run' && lose) {
        // Drop one before Core gets it and one after Core has committed it.
        const committed = lose === 'after';
        lose = null;
        if (committed) {
          assert.equal((await (await route.fetch()).json()).status, 'committed');
          return route.abort('connectionreset');
        }
        return route.fulfill({ json: { ...req, status: 'rejected', recorded: false,
          error: { code: 'REQUEST_UNCONFIRMED', retryable: true } } });
      }
      return route.continue();
    });
    let documentStart;
    async function open(visit = url) {
      await visits.goto(visit);
      documentStart = await page.evaluate(() => performance.timeOrigin);
      await ready();
    }
    async function backFromResult() {
      assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart, 'Result reloaded Clew');
      await page.goBack();
      await page.waitForURL(u => u.searchParams.get('message') === root);
      await ready();
    }
    async function ready() {
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await run('send').waitFor();
      await page.evaluate(() => document.fonts.ready);
    }
    // Simulate a People session, a missed activity poll and a new refresh
    // request on one revision. Real fixture posts trigger each repaint.
    let poll = 0, gate;
    await page.addInitScript(() => {
      if (!location.search.includes('no-marker')) return;
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'theseus-people-session-change') throw Error('Storage unavailable');
        return read.call(this, key);
      };
    });
    const identity = async route => {
      const response = await route.fetch();
      if (gate) await gate.promise;
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, person: true, actor: gate ? 'other-reader' : data.actor } });
    };
    const projection = async route => {
      const { name } = route.request().postDataJSON();
      if (!['topic_opening', 'topic_messages', 'topic_dossiers'].includes(name)) return route.continue();
      const response = await route.fetch(), json = await response.json();
      if (json.header) json.header.topic.title = 'Orchard visit ' + poll;
      const feed = expandPositions(json.feed ?? json);
      for (const item of feed.items) {
        for (const facts of [item.acts, item.stack_position]) {
          if (facts?.cover?.actions?.[0]?.id !== 'count') continue;
          const [count, check] = facts.cover.actions;
          check.text = 'Check the irrigation plan for the trees on the far side of the orchard and write a watering report';
          check.owner = 'orchard-maintenance-and-irrigation-coordinator';
          count.schedule = { kind: 'after_activity', tz: 'UTC', min_gap_hours: poll >= 3 ? 4 : 2,
            next_ms: null, next_due_ms: 1800000000000 + (poll === 2 ? 1 : poll) * 60000 };
          if (poll >= 2) {
            facts.cover.refresh_revision = facts.cover_refresh_revision = 99;
            facts.cover.refresh = facts.cover_refresh = { state: 'pending', operation_id: 'changed' };
          }
        }
      }
      await route.fulfill({ response, json: json.feed ? { ...json, feed } : feed });
    };
    await page.route(origin + '/api/bootstrap', identity);
    await page.route(origin + '/api/view', projection);
    async function change() {
      poll++;
      host.stdin.write('update\n');
      assert.equal((await read()).updated, true);
      await page.waitForFunction(n => document.querySelector('#held .held-topic').textContent === 'Orchard visit ' + n, poll);
    }
    await open(url + '&no-marker');
    await row('check').getByText(/irrigation plan/).waitFor();
    await panel.scrollIntoViewIfNeeded();
    await picture('long');
    await press(run('send'));
    await press(schedule('count'));
    const edit = page.getByRole('dialog', { name: /Schedule Count/ });
    const gap = edit.getByRole('spinbutton');
    await gap.fill('6');
    for (const reason of ['activity poll', 'refresh request']) {
      await change();
      assert(await edit.isVisible(), 'Lost the schedule draft on ' + reason);
      assert.equal(await gap.inputValue(), '6');
      assert(await row('send').locator('.cover-warning').isVisible(), 'Lost the warning on ' + reason);
    }
    await change();
    await edit.waitFor({ state: 'detached' });
    await press(schedule('count'));
    assert.equal(await gap.inputValue(), '4');
    await press(edit.getByRole('button', { name: 'Cancel' }));
    const chip = schedule('count'), result = row('count').getByRole('link', { name: 'Result' });
    for (const control of [chip, result]) {
      await control.focus();
      await change();
      assert(await control.evaluate(el => el === document.activeElement),
        'Activity poll dropped focus from ' + await control.innerText());
    }
    async function pressAcrossPoll(control) {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      try { await change(); }
      finally { await page.mouse.up(); }
    }
    await pressAcrossPoll(chip);
    await edit.waitFor();
    await press(edit.getByRole('button', { name: 'Cancel' }));
    await pressAcrossPoll(result);
    await page.waitForURL(u => u.searchParams.get('message') === done);
    await page.locator('#messages [data-id="' + done + '"]').first().waitFor();
    await backFromResult();
    await press(chip);
    await edit.waitFor();
    gate = Promise.withResolvers();
    try {
      const held = page.waitForRequest(origin + '/api/bootstrap');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await held;
      assert(await page.locator('#clew').isHidden());
      assert.equal(await page.locator('dialog.cover-schedule-picker').count(), 0, 'Picker survived reader concealment');
    } finally {
      gate.resolve();
    }
    await page.locator('#load-error').waitFor();
    assert(await page.locator('#clew').isHidden());
    assert.equal(await page.locator('dialog.cover-schedule-picker').count(), 0);
    assert.equal(requests.length, 0);
    await page.unroute(origin + '/api/view', projection);
    await page.unroute(origin + '/api/bootstrap', identity);

    await open();
    assert.equal(await panel.locator('[data-cover-action]').count(), 4);
    await row('list').getByText('No result yet', { exact: false }).first().waitFor();
    assert.match(await row('check').innerText(), /Failed/);
    for (const id of ['count', 'check', 'list', 'send']) {
      assert.match(await row(id).innerText(), /worker/i);
      if (phone) assert((await run(id).boundingBox()).height >= 44);
    }
    await panel.scrollIntoViewIfNeeded();
    await picture('actions');
    for (const [key, label, message, text] of [
      ['count', 'Result', done, 'We planted eighteen new trees.'],
      ['check', 'Show why', failed, 'The pump needs a replacement valve.'],
    ]) {
      const link = row(key).getByRole('link', { name: label });
      assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('message'), message);
      await press(link);
      await page.waitForURL(u => u.searchParams.get('message') === message);
      await page.locator('#messages [data-id="' + message + '"]').filter({ hasText: text }).first().waitFor();
      await backFromResult();
    }

    await press(schedule('send'));
    const risky = page.getByRole('dialog', { name: /Schedule Send/ });
    assert(await risky.getByRole('checkbox', { name: 'Ask me before it runs' }).isChecked());
    await press(risky.getByRole('button', { name: 'Cancel' }));
    const confirm = row('send').getByRole('button', { name: /^Run now/ });
    const labelOffset = () => row('send').evaluate(node => {
      const firstLine = node.ownerDocument.createRange();
      firstLine.selectNodeContents(node.firstElementChild);
      return firstLine.getBoundingClientRect().top - node.getBoundingClientRect().top;
    });
    const initial = await labelOffset();
    const focused = () => row('send').evaluate(node => node.contains(node.ownerDocument.activeElement));
    await press(run('send'));
    await row('send').getByText('This emails the whole team.').waitFor();
    assert.equal(await confirm.getAttribute('aria-describedby'), await row('send').locator('.cover-warning').getAttribute('id'));
    assert.equal(await labelOffset(), initial, 'Run to warning moved the label');
    await picture('warning');
    await press(row('send').getByRole('button', { name: 'Cancel' }));
    await run('send').waitFor();
    assert.equal(requests.length, 0);
    await press(run('send'));
    await press(confirm);
    await row('send').getByText(/unconfirmed/i).waitFor();
    await picture('unconfirmed');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].expected.cover_revision, cover_revision);
    assert.equal(requests[0].target.message_id, root);
    // The run receipt can beat the next cover. Never open a picker on
    // the obsolete revision and then close it under the user's fingers.
    const refresh = Promise.withResolvers();
    const hold = async route => { await refresh.promise; await route.continue(); };
    await page.route(origin + '/api/view', hold);
    try {
      await run('send').press('Enter');
      await confirm.press('Enter');
      await row('send').getByText(/Running/).first().waitFor();
      assert(await focused(), 'Keyboard Run lost focus while refreshing');
      assert(await schedule('count').isDisabled(), 'Schedule must wait for the fresh cover');
      assert(await run('check').isDisabled(), 'Run must wait for the fresh cover');
    } finally {
      refresh.resolve();
      await page.unroute(origin + '/api/view', hold);
    }
    await row('count').locator('.cover-action-schedule:enabled').waitFor();
    assert(await focused(), 'Keyboard Run lost focus on the new revision');
    assert.equal(await labelOffset(), initial, 'Run to Running moved the label');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    const first = await cover();
    assert.equal(first.revision, cover_revision + 1);
    assert(first.actions.find(a => a.id === 'send').open.run_message_id);
    await picture('running');

    await press(schedule('count'));
    const picker = page.getByRole('dialog', { name: /Schedule Count/ });
    await picker.waitFor();
    const cadence = picker.locator('select').first();
    if (phone) assert((await cadence.boundingBox()).height >= 44);
    for (const kind of ['morning', 'nightly', 'weekdays', 'custom', 'weekly', 'once', 'after_activity', 'every_hours']) {
      await cadence.selectOption(kind);
      assert.equal(await cadence.inputValue(), kind);
      if (kind === 'custom') {
        const monday = picker.getByRole('button', { name: 'Monday' });
        assert.equal(await monday.getAttribute('aria-pressed'), 'true');
        await press(monday);
        assert.equal(await monday.getAttribute('aria-pressed'), 'false');
        await picture('custom');
      }
    }
    await picture('schedule');
    await press(picker.getByRole('button', { name: 'Schedule', exact: true }));
    await picker.waitFor({ state: 'detached' });
    assert.equal(requests.length, 3);
    assert.equal(requests[2].kind, 'action.schedule');
    assert.equal((await cover()).actions.find(a => a.id === 'count').schedule.every_hours, 4);
    await row('count').locator('.has-schedule').waitFor();
    if (phone) {
      const words = await row('count').getByText('Count the new trees', { exact: true }).boundingBox();
      const wrapped = await chip.boundingBox();
      const resultBox = await result.boundingBox();
      assert(wrapped.y >= resultBox.y + resultBox.height && Math.abs(wrapped.x - words.x) < 1,
        'Wrapped Schedule must start at the text edge');
    }
    await picture('saved');
    await press(schedule('count'));
    await picker.waitFor();
    assert.equal(await picker.getByRole('spinbutton').inputValue(), '4');
    await picture('edit');
    await press(picker.getByRole('button', { name: 'Cancel' }));
    assert.equal(requests.length, 3);
    lose = 'after';
    await press(run('count'));
    await row('count').getByText(/Running/).first().waitFor();
    const after = await cover();
    assert.equal(after.revision, cover_revision + 2);
    assert(after.actions.find(a => a.id === 'count').open.run_message_id);
    assert.equal(new Set(requests.filter(r => r.kind === 'action.run').map(r => r.operation_id)).size, 2);
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ engine, width, cover_revision, final: after.revision, sends: requests.length }));
  } catch (error) {
    console.error(engine, width, await panel.innerText({ timeout: 500 }).catch(() => ''), visits.failures(), requests.map(r => r.kind));
    throw error;
  } finally {
    await page.close();
    host.stdin.end();
    assert.equal((await stopped)[0], 0);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try { for (const width of [1280, 390]) await exercise(browser, engine.name(), width); }
  finally { await browser.close(); }
}
