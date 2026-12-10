import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const timings = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) {
    const phone = width === 390, topic_id = `dossier-press-${width}`;
    const page = await browser.newPage({ viewport: { width, height: 860 },
      hasTouch: phone, isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      window.flights = [];
      Element.prototype.animate = function (frames, options) {
        if (this.classList.contains('shelf-ghost')) window.flights.push(options.duration);
        return animate.call(this, frames, options);
      };
    });
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes', participants: [agent] }] });
    let counter = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${topic_id}-${++counter}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, extra = {}) => commit({ method: 'agent_message', topic_id, sender: 'person', source: 'topic',
      body, read: true, divergence_reason: 'A separate field record.', ...extra });
    const target = await post('Creek crossing');
    const second = await post('Survey notes');
    // A long final dossier makes the first title offscreen without unloading it.
    for (let dossier = 0; dossier < 6; dossier++)
      await post(`Field report ${dossier + 1}\n\n` + 'Keep the field observations in view. '.repeat(180));
    const id = target.message_id;
    const act = (kind, args) => commit({ method: 'stack_act', sender: actor, message_id: id, kind, args });
    if (phone) await act('stack.aside', { through: target.seq, keep: true });
    const placement = async () => {
      const answer = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers', args: { topic_id } });
      return answer.items.find(row => row.root_id === id);
    };
    const popup = page.locator('#open-dossiers-popup');
    const rail = page.locator('#things [data-key="dossiers"]');
    const row = (surface, root = id) => surface.locator(`button[data-open-dossier="${root}"]`);
    const section = root => page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
    const head = root => section(root).locator('.stack-head').first();
    const toast = page.locator('.kept-dossier-toast');
    const press = locator => phone ? locator.tap() : locator.click();
    const showPopup = () => press(page.locator('#open-dossiers-count'));
    const landed = root => page.waitForFunction(root => document.activeElement?.closest('.reply-stack')?.dataset.dossier === root, root);
    const requests = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/command' || path === '/api/view') requests.push({ path, ...request.postDataJSON() });
    });
    let gate;
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (gate && request.kind === 'stack.aside' && request.target.message_id === id) {
        const active = gate;
        gate = null;
        active.arrived.resolve(request);
        await active.release.promise;
        if (active.refuse) {
          return route.fulfill({ json: { status: 'rejected', recorded: true, operation_id: request.operation_id,
            error: { code: 'REVISION_CONFLICT', message: 'This changed since it was read; nothing was changed' } } });
        }
      }
      await route.continue();
    });
    const pause = (refuse = false) => (gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers(), refuse });
    const arrived = trial => Promise.race([trial.arrived.promise,
      delay(8500, null, { ref: false }).then(() => { throw Error('The dossier placement command did not arrive.'); })]);
    const writes = (since = 0) => requests.slice(since).filter(request =>
      request.path === '/api/command' && request.kind !== 'performance.record');
    const placementReads = (since = 0) => requests.slice(since).filter(request =>
      request.path === '/api/view' && ['topic_messages', 'stack_positions', 'dossier_members', 'dossier_oldest_unread'].includes(request.name));
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) {
      await showPopup();
      await press(row(popup, second.message_id));
      await landed(second.message_id);
      assert.equal(await popup.isVisible(), false);
      assert.deepEqual(writes(), []);
      await showPopup();
    } else {
      const disclosure = rail.locator('summary');
      if (await rail.getAttribute('open') === null) await press(disclosure);
      await row(rail).waitFor();
      await head(id).evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(id => {
        const box = document.querySelector(`[data-dossier="${id}"] .stack-head`).getBoundingClientRect();
        return box.bottom < 0 || box.top > innerHeight;
      }, id);
      const started = requests.length;
      await row(rail).press('Enter');
      await landed(id);
      assert.deepEqual(writes(started), []);
      assert.deepEqual(placementReads(started), []);

      await row(rail).evaluate(button => button.addEventListener('click', () => {
        const before = performance.now();
        requestAnimationFrame(() => { window.firstQuietFrame = { ms: performance.now() - before,
          kept: button.hasAttribute('data-kept'), card: Boolean(document.querySelector(`#messages [data-dossier="${button.dataset.openDossier}"]`)?.getClientRects().length) }; });
      }, { capture: true, once: true }));
      const quiet = pause(), offset = requests.length;
      await press(row(rail));
      const request = await arrived(quiet);
      await page.waitForFunction(() => window.firstQuietFrame);
      const frame = await page.evaluate(() => window.firstQuietFrame);
      timings.push({ width, quietFirstFrameMs: frame.ms });
      assert.equal(frame.kept, true);
      assert.equal(frame.card, false);
      assert.ok(frame.ms < 50, `The first quiet frame was ${frame.ms} ms`);
      assert.equal(await row(rail).evaluate(button => document.activeElement === button), true);
      assert.equal((await placement()).kept, undefined);
      assert.deepEqual(request.args, { through: target.seq, keep: true });
      assert.equal(request.expected.aside_revision, 0);
      assert.deepEqual(writes(offset).map(write => write.kind), ["stack.aside"]);
      assert.deepEqual(placementReads(offset).map(read => read.name), []);
      quiet.release.resolve();
      await toast.getByText('Quieted “Creek crossing”').waitFor();
      assert.equal(await toast.getByRole('button', { name: 'Undo ⌘Z' }).count(), 1);
      assert.ok((await page.evaluate(() => window.flights)).includes(440));
      await page.waitForFunction(() => document.querySelectorAll('.shelf-ghost').length === 0);
    }

    const surface = phone ? popup : rail;
    const left = async (button) => {
      const box = await button.boundingBox();
      const x = box.x + Math.min(150, box.width - 12), y = box.y + box.height / 2;
      if (phone) {
        const touch = await page.context().newCDPSession(page);
        for (const [type, dx] of [['touchStart', 0], ['touchMove', -32], ['touchMove', -67], ['touchMove', -108], ['touchEnd', 0]])
          await touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
        await touch.detach();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.wheel(106, 0);
      }
    };
    const returnKey = (await placement()).placement.order_key;
    const returned = pause(), offset = requests.length;
    await left(row(surface));
    const request = await arrived(returned);
    await landed(id);
    assert.equal(await popup.isVisible(), false);
    assert.equal((await placement()).kept, true);
    assert.deepEqual(request.args, { through: null, key: returnKey });
    assert.equal(request.expected.aside_revision, 1);
    assert.deepEqual(writes(offset).map(write => write.kind), ["stack.aside"]);
    if (!phone) assert.deepEqual(placementReads(offset).map(read => read.name), []);
    returned.release.resolve();
    await toast.getByText('Brought back “Creek crossing”').waitFor();
    assert.equal((await placement()).kept, undefined);
    assert.deepEqual(await page.evaluate(() => window.flights), phone ? [] : [440, 300]);
    const undoResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'stack.aside');
    await press(toast.getByRole('button', { name: 'Undo ⌘Z' }));
    assert.equal((await (await undoResponse).json()).status, 'committed');
    if (phone) await showPopup();
    await page.waitForFunction(id => [...document.querySelectorAll(`[data-open-dossier="${id}"][data-kept]`)]
      .some(row => row.getClientRects().length), id);

    const failure = pause(true);
    await press(row(surface));
    await arrived(failure);
    await landed(id);
    failure.release.resolve();
    await toast.getByText(/changed on another tab or device/).waitFor();
    await section(id).waitFor({ state: 'hidden' });
    assert.equal((await placement()).kept, true);
    assert.equal(await toast.getByRole('button').count(), 0);
    await row(surface).and(surface.locator('[data-kept]')).waitFor();

    if (!phone) {
      // Return it a second time by keyboard, then test a left swipe on a feed row.
      await row(rail).press('Enter');
      await landed(id);
      await toast.getByText('Brought back “Creek crossing”').waitFor();
      await page.waitForFunction(() => document.querySelectorAll('.shelf-ghost').length === 0);
      const before = requests.length;
      await left(row(rail));
      await row(rail).locator('..').and(rail.locator('[data-swipe-band]')).waitFor();
      await row(rail).locator('..').and(rail.locator('[data-swipe-band]')).waitFor({ state: 'detached' });
      assert.deepEqual(writes(before), []);
      assert.equal((await placement()).kept, undefined);
      // The feed hears a reply before the Open dossiers list reload lands.
      const heldRoster = Promise.withResolvers();
      await page.route('**/api/view', async route => {
        if (route.request().postDataJSON().name === 'topic_open_dossiers') await heldRoster.promise;
        await route.continue();
      });
      const reply = await post('The creek path is clear.', { sender: agent, reply_to: id,
        addressees: [actor], reply_without_quote: 'A current observation about the crossing.' });
      await page.locator(`[data-id="${reply.message_id}"]`).first().waitFor({ state: 'attached' });
      await head(id).evaluate(element => element.scrollIntoView({ block: 'center' }));
      const quietFailure = pause(true);
      await row(rail).press('Enter');
      assert.equal((await arrived(quietFailure)).args.through, reply.seq);
      await section(id).waitFor({ state: 'hidden' });
      await row(rail).and(rail.locator('[data-kept]')).waitFor();
      quietFailure.release.resolve();
      heldRoster.resolve();
      await section(id).waitFor();
      await row(rail).and(rail.locator(':not([data-kept])')).waitFor();
      assert.equal(await row(rail).evaluate(button => document.activeElement === button), true);
      await toast.getByText(/Quieting “Creek crossing” was not saved/).waitFor();
      assert.equal(await page.getByText(/Quieting “Creek crossing” was not saved/).count(), 1);
      assert.equal(await toast.getByRole('button').count(), 0);
      assert.equal((await placement()).kept, undefined);
    }
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(out, `${width}-returned-refusal.png`), animations: 'disabled' });
    await page.close();
    console.log(`${width}: direct press, one revision-fenced write, left swipe and refusal rollback passed.`);
  }
  await writeFile(join(out, 'first-frame.json'), JSON.stringify(timings, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
