// Functional checks on a disposable loopback board. No timings or speed verdict.
import { checkTeamActivity, checkTeamButtons } from './check-team-activity.mjs';
import { beforePreload } from './check-cold.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(engine, browser, width, { agents, holdList } = {}) {
  const dir = await mkdtemp(join(scratch, 'team-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-team.py', import.meta.url)),
    fixture, checkout, dir, ...(agents === 20 ? ['--busy'] : [])], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const members = async () => {
    host.stdin.write('members\n');
    return JSON.parse((await lines.next()).value);
  };
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  await beforePreload(page);
  page.setDefaultTimeout(7500);
  const find = css => page.locator(css), sheet = find('#team-list');
  const entry = find('.open-team:visible');
  const press = el => phone ? el.tap() : el.click();
  const row = actor => sheet.locator('[data-actor="' + actor + '"]');
  const button = (name, parent = sheet) => parent.getByRole('button', { name, exact: true });
  const writer = find('#inline-writing-body');
  const ready = () => find('#clew[data-topic=orchard]:not([data-new-thread]) #reply[data-journal=ready]').waitFor({ state: 'attached' });
  const loaded = () => row('owner').locator('.team-ask').waitFor();
  const checkControls = async adding => {
    if (phone) return;
    const controls = await sheet.locator('.team-actions > *, [data-more]').evaluateAll(nodes =>
      nodes.filter(node => node.getClientRects().length).map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        const at = document.elementFromPoint(x + width / 2, y + height / 2);
        return [node.textContent, at === node || node.contains(at)];
      }));
    for (const label of ['List', 'Cards', adding ? 'Close' : 'Add', 'Message', 'More'])
      assert(controls.some(([name]) => name === label), label + ' missing');
    assert.deepEqual(controls.filter(([, hit]) => !hit), [], 'covered controls on Team');
    // Inert content can still paint above the page even when a press goes through.
    assert.equal(await find('#thread-more').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    assert.deepEqual(await find('#thread-line, #messages, #thread-head, #reply').evaluateAll(els =>
      els.filter(el => getComputedStyle(el).visibility !== 'hidden').map(el => el.id)), []);
  };
  const open = async () => { await press(entry); await loaded(); };
  const hidden = () => sheet.waitFor({ state: 'hidden' });
  const errors = [], requests = [], writes = [], assets = [];
  const capture = async name => {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    if (phone) await page.waitForTimeout(310); // wait out the browser's tap highlight
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, [engine.name(), width, name].join('-') + '.png') });
  };
  try {
    const { origin, instance, mid } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => {
      if (/\/team\.(mjs|css)$/.test(req.url())) assets.push(req.url());
      if (req.url() === origin + '/api/view') requests.push(req.postDataJSON());
      if (req.url() === origin + '/api/command' && req.postDataJSON().kind === 'participation.set')
        writes.push(req.postDataJSON());
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await ready();
    await find('#outline [data-topic-id=orchard]').waitFor({ state: 'attached' });
    assert.equal(assets.length, 0);
    assert.equal(requests.some(read => read.name === 'actors' || read.args.window_snapshot), false);
    assert.equal(await entry.count(), 1, 'Team entry must exist');
    if (holdList) {
      await checkTeamButtons(page, origin, press, capture);
      assert.deepEqual(errors, []);
      return;
    }
    if (agents) {
      await open();
      await checkTeamActivity(page, origin, instance, agents, press, capture);
      assert.deepEqual(errors, []);
      return;
    }
    const layout = () => find('.topic-tabs').evaluate(nav => [...nav.children].map(el => {
      const { x, y, height } = el.getBoundingClientRect();
      return [el.textContent, Math.round(x), Math.round(y), Math.round(height)];
    }));
    await page.evaluate(async () => {
      await document.fonts.ready;
      scrollTo(0, 0);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const feedLayout = await layout();
    assert.deepEqual(feedLayout.map(row => row[0]), ['Feed','Team','Knowledge','More','Pinned']);
    if (phone) {
      assert(feedLayout.every(row => row[2] === feedLayout[0][2] && row[3] >= 44), 'Keep all five controls in one row');
      assert(await find('.topic-tabs').evaluate(nav => [...nav.children].every(el => el.getBoundingClientRect().width >= 44)));
    }
    assert.equal(await find('.topic-tabs [aria-current]').textContent(), 'Feed');
    assert.equal(await find('.topic-tabs button[data-knowledge]').getAttribute('aria-controls'), 'knowledge');
    assert.equal(await find('.topic-tabs button[data-knowledge]').getAttribute('aria-expanded'), 'false');
    assert.equal(new URL(await find('.topic-tabs [data-more]').getAttribute('href'), origin).searchParams.get('topic'), 'orchard');
    await capture('feed');
    const prior = 'Keep the pear tree draft ' + width;
    await writer.fill(prior);
    await open();
    assert.equal(assets.length, 2);
    assert.equal(requests.some(read => read.name === 'actors'), false);
    assert.deepEqual(await sheet.locator('.team-row').evaluateAll(rows => rows.map(row => row.dataset.actor)),
      ['reader','owner','worker']);
    assert.equal(await sheet.locator('h2').textContent(), '2 people and 1 agent');
    assert.match(await row('worker').textContent(), /1 here today/);
    assert.doesNotMatch(await sheet.textContent(), /different topic/);
    assert.equal(await row('worker').locator('.team-line').textContent(), 'The pear trees are planted. We still have room by the wall.');
    assert.equal(await find('#messages').evaluate(el => el.inert), true);
    assert.equal(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    if (phone) assert.deepEqual(await sheet.locator('button:visible').evaluateAll(all =>
      all.filter(n => n.getBoundingClientRect().height < 44).map(n => n.textContent)), []);
    const forYou = find('#for-you');
    await forYou.waitFor();
    await capture('team');
    await checkControls(false);
    assert.deepEqual(await layout(), feedLayout);
    assert.equal(await find('.topic-tabs [aria-current]').textContent(), 'Team');
    if (!phone) {
      await page.waitForFunction(() => {
        const line = document.getElementById('topic-line');
        if (!line.getAttribute('d')) return false;
        const tip = line.getPointAtLength(line.getTotalLength());
        const title = document.getElementById('team-topic-title').getBoundingClientRect();
        return Math.abs(tip.x - title.x + 10) < 1 && Math.abs(tip.y - title.y - title.height / 2) < 1;
      });
    }
    if (!phone) {
      await button('Feed').focus();
      for (let i = 0; i < 16; ++i) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => !!document.activeElement.closest('[inert]')), false);
      }
      await button('Feed').focus();
      assert.equal(await page.evaluate(() => document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))), true);
    }
    await page.keyboard.press('Alt+d');
    assert.equal(await find('#clew[data-new-thread]').count(), 0);
    await press(forYou);
    const overlay = page.getByRole('dialog', { name: 'For you' });
    await press(button('Close For you', overlay));
    await overlay.waitFor({ state: 'hidden' });
    await loaded();
    await page.goBack();
    await hidden();
    assert.equal(await writer.inputValue(), prior);
    assert.equal(await find('#messages').evaluate(el => el.inert), false);
    await find(':is(#thread-more, #held-more):visible').first().waitFor();
    await page.goForward();
    await loaded();
    for (const actor of ['visitor','mate']) {
      await press(button('Add'));
      const choices = sheet.locator('.team-matches');
      await choices.locator('[data-id=' + actor + ']').waitFor();
      assert.deepEqual(await choices.locator('h3').allTextContents(), ['People','Agents']);
      assert.equal(await choices.locator('button .message-face').count(), 2);
      assert.equal(await choices.locator('button .team-name').count(), 2);
      assert.equal(await sheet.locator('input').evaluate(el => getComputedStyle(el).outlineStyle), 'none');
      if (actor === 'visitor') {
        await capture('add');
        await checkControls(true);
      }
      await sheet.locator('input').fill(actor.slice(0, 3));
      assert.equal(await choices.locator('button').count(), 1);
      await press(choices.locator('button'));
      const undo = button('Undo', row(actor));
      await undo.waitFor();
      assert((await members()).includes(actor));
      await press(undo);
      await row(actor).waitFor({ state: 'detached' });
      assert(!(await members()).includes(actor));
    }
    assert.deepEqual(writes.map(r => [r.args.actor_id, r.args.present]),
      [['visitor',true],['visitor',false],['mate',true],['mate',false]]);
    // The Team offer belongs to this New thread attempt. Two failed
    // opens must keep it, without changing the audience of a later draft.
    await page.evaluate(() => {
      const open = IDBFactory.prototype.open;
      window.refused = 0;
      IDBFactory.prototype.open = function (name, ...args) {
        if (name !== 'aim-next-pending' || window.refused >= 2) return open.call(this, name, ...args);
        window.refused++;
        const request = { error: new DOMException('Draft store unavailable', 'UnknownError') };
        setTimeout(() => request.onerror(), 0);
        return request;
      };
    });
    await press(button('Message', row('worker')));
    await hidden();
    const retry = find('#reply[data-journal=unavailable] [data-retry]:enabled');
    await press(retry);
    await page.waitForFunction(() => window.refused === 2);
    await press(retry);
    await find('#clew[data-new-thread] #reply[data-journal=ready]').waitFor();
    assert.equal(await find('#reply .reply-to strong').textContent(), 'worker');
    await writer.fill('Leave the north wall clear.');
    await press(find('#reply [data-close]'));
    await ready();
    await open();
    await press(button('Message', row('owner')));
    await find('#clew[data-new-thread] #reply[data-journal=ready]').waitFor();
    assert.equal(await writer.inputValue(), 'Leave the north wall clear.');
    assert.equal(await find('#reply .reply-to strong').textContent(), 'worker');
    await press(find('#reply [data-close]'));
    await ready();
    assert.equal(await writer.inputValue(), prior);
    await open();
    await press(row('worker').locator('.team-line'));
    await hidden();
    await ready();
    assert.equal(new URL(page.url()).searchParams.get('message'), mid);
    await find('#messages > [data-id="' + mid + '"]').waitFor();
    await page.goBack();
    await loaded();
    await press(button('Feed'));
    await hidden();
    assert.equal(await writer.inputValue(), prior);
    // Publishing on this disposable board must keep the existing recipient
    // even though the second Message button was on another person's row.
    await open();
    await press(button('Message', row('owner')));
    await find('#clew[data-new-thread] #reply[data-journal=ready]').waitFor();
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + '/api/command' && r.request().postDataJSON().kind === 'message.send'),
      press(find('#reply [data-send]')),
    ]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    const id = receipt.result.message_id;
    await page.waitForURL(url => url.searchParams.get('message') === id);
    await ready();
    host.stdin.write('sent ' + id + '\n');
    assert.deepEqual(JSON.parse((await lines.next()).value),
      { body: 'Leave the north wall clear.', addressees: ['worker'], intent: 'tell', whisper: false, reply_to: null });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: engine.name(), width, hitTest: !phone, lazy: true, addUndo: 2, back: true, drafts: 2, latest: true, publicTell: true, forYou: true }));
  } catch (error) {
    console.error({ errors, assets, reads: requests.map(r => r.name), writes: writes.map(r => r.args),
      team: (await sheet.allTextContents()).join('').slice(0, 500), status: await find('#reader-status').textContent() });
    await capture('failure');
    throw error;
  } finally {
    await page.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(dir), []);
    await rmdir(dir);
  }
}
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1440,1280,1200,390]) await exercise(engine, browser, width);
    for (const width of [1280, 390]) {
      for (const agents of [1, 20]) await exercise(engine, browser, width, { agents });
    }
    for (const width of [1440, 1280, 390]) await exercise(engine, browser, width, { holdList: true });
  } finally { await browser.close(); }
}
