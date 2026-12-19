import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['one-dossier-workflow.mjs', 'single-dossier.mjs']);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  const away = 'other-topic';
  const [other] = await control({ method: 'navigation_topics', topics: [{ id: away, title: 'Equipment' }] });
  assert.equal(other.status, 'committed');
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const name = width + '-' + look, phone = width === 390;
    if (only && name !== only) continue;
    const page = await browser.newPage({ viewport: { width, height: 890 }, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const errors = [];
    // WebKit can surface a cancelled view on full-document departure.
    // Accept it only while navigating and with a matching network cancellation.
    let departure;
    page.on('pageerror', error => {
      if (departure && engine === 'webkit' &&
          error.stack?.startsWith('Fetch API cannot load ' + origin + '/api/view due to access control checks.'))
        departure.errors++;
      else errors.push(error.message);
    });
    page.on('requestfailed', request => {
      if (departure && request.url() === origin + '/api/view' && request.failure()?.errorText === 'cancelled')
        departure.cancelled++;
    });
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    const press = button => phone ? button.tap() : button.click();
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    const outline = async () => {
      if (phone) await press(page.locator('#rail-open'));
      const toggle = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure').first();
      if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
    };
    const visit = async id => {
      await outline();
      await press(page.locator('#outline a[data-topic-id="' + id + '"]:visible').first());
      await page.waitForURL(url => url.searchParams.get('topic') === id);
      await ready();
    };
    const centers = page.locator('#messages [data-center-dossier]:visible');
    const center = id => page.locator('#messages [data-center-dossier][data-dossier="' + id + '"]:visible');
    const caught = page.locator('#messages .one-dossier-caught-up:visible');
    const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png'), animations: 'disabled' });
    const check = async (id, body) => {
      await center(id).getByText(body, { exact: true }).first().waitFor();
      assert.equal(await centers.count(), 1);
      assert.equal(await caught.count(), 0);
    };
    const post = async body => {
      if (!phone) await press(page.locator('#new-message'));
      const sheet = page.locator('#inline-composer');
      await press(sheet.locator('#inline-kind-message'));
      await sheet.locator('#inline-writing-body').fill(body);
      const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON().kind === 'message.send');
      sent.catch(() => {});
      await press(sheet.locator('#inline-send'));
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      if (!phone) await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await check(receipt.result.message_id, body);
      return receipt.result.message_id;
    };
    let phase = 'create topic';
    try {
      await page.goto(origin + '/?topic=' + away);
      await ready();
      await verifyPencilBuild(page, build);
      await outline();
      await press(page.locator('#ol-pencil-w1'));
      const box = page.locator('#ol-new-topic-w1');
      await box.fill('Trail plans ' + name);
      await box.press('Enter');
      await page.waitForURL(url => url.searchParams.has('topic') && url.searchParams.get('topic') !== away);
      await ready();
      const topic = new URL(page.url()).searchParams.get('topic');
      await press(page.getByRole('tab', { name: 'Feed', exact: true }));
      phase = 'create dossier';
      const body = 'We will meet at the trailhead at nine.';
      const first = await post(body);
      await shot('posted');
      for (const turn of [1, 2]) {
        phase = 'return ' + turn;
        await visit(away);
        await caught.waitFor();
        await page.evaluate(() => {
          window.caughtDuringReturn = false;
          window.watchReturn = new MutationObserver(records => {
            if (records.some(record => [...record.addedNodes].some(node => node.matches?.('.one-dossier-caught-up'))))
              window.caughtDuringReturn = true;
          });
          window.watchReturn.observe(document, { childList: true, subtree: true });
        });
        await visit(topic);
        await check(first, body);
        assert.equal(await page.evaluate(() => {
          window.watchReturn.disconnect();
          return window.caughtDuringReturn;
        }), false, 'Caught up appeared while restoring');
        await page.locator('#inline-center-dossier-reply textarea:visible').first().waitFor();
        await shot('return-' + turn);
      }
      const viewRead = url => url.pathname === '/api/view';
      const listRead = r => new URL(r.url()).pathname === '/api/view' &&
        r.postDataJSON().name === 'topic_open_dossiers' && r.postDataJSON().args.topic_id === topic;
      // A resident root can paint before the list. Move this one beyond
      // the eight opening dossiers so recovery actually needs the list.
      phase = 'move saved dossier beyond the opening';
      await visit(away);
      await caught.waitFor();
      for (let n = 1; n <= 8; n++) {
        const newer = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
          topic_id: topic, sender: 'person', body: 'Trail update ' + n, whole_topic: true, read: true });
        assert.equal(newer.status, 'committed');
      }
      if (!phone && look === 'black') {
        phase = 'retry failed list';
        const failList = route => listRead(route.request()) ?
          route.fulfill({ status: 500, json: { error: { code: 'UNAVAILABLE', message: 'List unavailable.' } } }) :
          route.continue();
        await page.route(viewRead, failList);
        await visit(topic);
        const retry = page.locator('.open-dossiers-more:visible').filter({ hasText: 'Try again' }).first();
        await retry.waitFor();
        assert.equal(await centers.count(), 0);
        await page.locator('#messages .one-dossier-loading:visible').waitFor();
        assert.equal(await caught.count(), 0);
        await page.unroute(viewRead, failList);
        // The list can recover while the member page is still unavailable.
        phase = 'retry failed dossier contents';
        const failMembers = route => {
          const { name, args } = route.request().postDataJSON();
          if (name !== 'topic_messages' || args.dossier_id !== first) return route.continue();
          return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
        };
        await page.route(viewRead, failMembers);
        await press(retry);
        const notice = page.locator('.read-notice').filter({ hasText: 'Couldn’t refresh the feed.' });
        await notice.waitFor();
        assert.equal(await caught.count(), 0);
        await page.unroute(viewRead, failMembers);
        await press(notice.getByRole('button', { name: 'Try again' }));
        await check(first, body);
        await notice.waitFor({ state: 'hidden' });

        // Also fail just the member read. A successful first Dock page
        // must still publish while the saved selection waits on Try again.
        phase = 'choose another dossier during member retry';
        await visit(away);
        await caught.waitFor();
        await page.route(viewRead, failMembers);
        await visit(topic);
        await notice.waitFor();
        const rows = page.locator('#things button[data-open-dossier]');
        await rows.nth(8).waitFor({ state: 'attached' });
        const otherRoot = await rows.first().getAttribute('data-open-dossier');
        assert.notEqual(otherRoot, first);
        await press(rows.first());
        await center(otherRoot).waitFor();
        await page.unroute(viewRead, failMembers);
        await press(notice.getByRole('button', { name: 'Try again' }));
        await notice.waitFor({ state: 'hidden' });
        assert.ok(await center(otherRoot).isVisible());
        await press(page.locator('#things button[data-open-dossier="' + first + '"]'));
        await check(first, body);
      }
      const reselect = !phone && look === 'paper';
      phase = reselect ? 'reselect current topic during return' : 'switch tabs during return';
      if (!phone && look === 'black') {
        await visit(away);
        await caught.waitFor();
      }
      const gate = Promise.withResolvers();
      const held = [];
      const holdList = route => {
        if (!listRead(route.request())) return route.continue();
        const release = gate.promise.then(() => route.continue());
        held.push(release);
        return release;
      };
      await page.route(viewRead, holdList);
      const tab = look === 'black' ? 'Agents' : 'Knowledge';
      try {
        const reading = page.waitForRequest(listRead);
        reading.catch(() => {});
        await visit(topic);
        await reading;
        await page.locator('#messages .one-dossier-loading:visible').waitFor();
        assert.equal(await centers.count(), 0);
        assert.equal(await caught.count(), 0);
        if (reselect) await visit(topic);
        else {
          await press(page.getByRole('tab', { name: tab, exact: true }));
          await page.locator('body[data-topic-' + tab.toLowerCase() + ']').waitFor();
        }
        assert.ok(held.length, 'the returning list must still be pending');
      } finally {
        gate.resolve();
        await Promise.all(held);
        await page.unroute(viewRead, holdList);
      }
      if (!reselect) await press(page.getByRole('tab', { name: 'Feed', exact: true }));
      await check(first, body);
      phase = 'explicit link';
      const second = await post('Pack a spare water bottle.');
      assert.notEqual(second, first);
      await visit(away);
      await caught.waitFor();
      departure = { errors: 0, cancelled: 0 };
      await page.goto(origin + '/?topic=' + topic + '&message=' + first + '&land=dossier');
      assert.ok(!departure.errors || departure.cancelled > 0);
      departure = null;
      await ready();
      await check(first, body);
      phase = 'return after link';
      await visit(away);
      await caught.waitFor();
      await visit(topic);
      await check(first, body);
      phase = 'put away';
      await press(center(first).locator('[data-center-put-away]:visible').first());
      await caught.waitFor();
      await visit(away);
      await caught.waitFor();
      await visit(topic);
      await caught.waitFor();
      assert.equal(await centers.count(), 0);
      await shot('put-away');
      assert.deepEqual(errors, []);
      console.log(engine, name, 'passed', topic, first, second);
    } catch (error) {
      await shot('failed');
      console.error(engine, name, phase, errors);
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
