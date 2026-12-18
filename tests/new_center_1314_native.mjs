import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['inline-composer.mjs', 'single-dossier.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
const failures = [];
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cases = ['occupied', 'empty', 'restored', 'destination', 'switched', 'elsewhere', 'typing', 'inline'];
  if (engine === 'chromium') cases.push('phone');
  for (const name of cases) {
    if (only && only !== name) continue;
    const phone = name === 'phone';
    const topic = 'center-' + name;
    const title = 'Shoreline ' + name;
    const [seed] = await control({ method: 'navigation_topics', topics: [
      { id: topic, title }, { id: topic + '-other', title: 'Uplands ' + name },
    ] });
    const first = seed.result.message_id;
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const list = page.locator('#messages[data-single-dossier-view]');
    const center = id => list.locator(`[data-center-dossier][data-dossier="${id}"]:visible`);
    const caught = list.getByRole('heading', { name: 'You’re all caught up' });
    const row = id => page.locator(`button[data-open-dossier="${id}"]:visible`).first();
    const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png'), animations: 'disabled' });
    const swipe = async id => {
      const card = center(id).locator('.message-preview:visible').first();
      if (phone) {
        const session = await page.context().newCDPSession(page);
        const box = await card.boundingBox();
        const send = (type, dx) => session.send('Input.dispatchTouchEvent', { type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + 12 + dx, y: box.y + box.height / 2 }] });
        await send('touchStart', 0);
        await send('touchMove', 40);
        await send('touchMove', 96);
        await send('touchEnd', 96);
      } else {
        await card.hover();
        await page.mouse.wheel(-91, 0);
      }
      await caught.waitFor();
      assert.equal(await center(id).count(), 0);
      if (!phone) await row(id).waitFor();
    };
    const release = Promise.withResolvers();
    try {
      await page.goto(origin + '/?topic=' + topic);
      await caught.waitFor();
      await verifyPencilBuild(page, build);
      if (!phone && name !== 'empty' && name !== 'switched') {
        await row(first).click();
        await center(first).waitFor();
        if (name === 'restored') {
          await swipe(first);
          await row(first).click();
          await center(first).waitFor();
        }
      }
      await shot('before');
      await page.locator('#new-message').click();
      const sheet = page.locator('#new-message-sheet[open]');
      await sheet.locator('#inline-kind-message').click();
      const field = sheet.locator('#inline-writing-body');
      const destination = phone || name === 'destination' || name === 'elsewhere';
      const body = 'The new field report is ready.';
      if (destination) {
        const target = name === 'elsewhere' ? 'Uplands ' + name : title;
        await field.fill('#' + target.split(' ')[0]);
        await sheet.getByRole('option').filter({ hasText: target }).click();
        await sheet.locator('#inline-post-destination').waitFor();
      }
      await field.fill(body);
      const kind = destination ? 'message.post' : 'message.send';
      const typing = name === 'typing' || name === 'inline';
      const hold = name === 'occupied' || name === 'switched' || typing;
      const draft = 'A new draft still in progress';
      const sending = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON().kind === kind;
      const caughtSend = hold && page.waitForRequest(sending);
      if (hold) caughtSend.catch(() => {});
      if (hold) await page.route(url => url.pathname === '/api/command', async route => {
        if (sending(route.request())) await release.promise;
        await route.continue();
      });
      const sent = page.waitForResponse(response => sending(response.request())).then(response => response.json());
      sent.catch(() => {});
      await sheet.locator('#inline-send').click();
      if (hold) {
        await sheet.waitFor({ state: 'hidden' });
        await caughtSend;
        if (name === 'switched') {
          await row(first).click();
          await center(first).waitFor();
        } else if (typing) {
          if (name === 'typing') await page.locator('#new-message').click();
          await page.locator('#inline-kind-message').click();
          await page.locator('#inline-writing-body').fill(draft);
        } else {
          await center(first).hover();
          await page.mouse.wheel(0, 24);
          await page.keyboard.press('Shift');
        }
        release.resolve();
      }
      const receipt = await sent;
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      const id = receipt.result.message_id;
      if (name === 'elsewhere') {
        const link = sheet.getByRole('link', { name: 'Open dossier', exact: true });
        await link.waitFor();
        assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('topic'), topic + '-other');
        await center(first).waitFor();
      } else if (name === 'switched') {
        await row(id).waitFor();
        await center(first).waitFor();
      } else if (typing) {
        await center(id).waitFor();
        await row(id).waitFor();
        assert.equal(await page.locator('#inline-kind-message').getAttribute('aria-selected'), 'true');
        const active = page.locator('#inline-writing-body');
        assert.equal(await active.inputValue(), draft);
        assert.ok(await active.evaluate(field => field === document.activeElement));
      } else {
        await center(id).waitFor();
        await sheet.waitFor({ state: 'hidden' });
        assert.equal(await list.locator('[data-center-dossier]:visible').count(), 1);
        await center(id).getByText(body, { exact: true }).first().waitFor();
        await page.locator('#inline-center-dossier-reply textarea:visible').waitFor();
        await shot('sent');
        await swipe(id);
        await shot('dock');
        if (name === 'destination') {
          // Follow the same-topic pick immediately with an ordinary Dossier.
          await page.locator('#new-message').click();
          await sheet.locator('#inline-kind-message').click();
          assert.equal(await field.inputValue(), '');
          assert.equal(await sheet.locator('#inline-post-destination').isVisible(), false);
          await field.fill('A second field report');
          const [again] = await Promise.all([
            page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
              r.request().postDataJSON().kind === 'message.send'),
            field.press('Meta+Enter'),
          ]);
          const second = (await again.json()).result.message_id;
          assert.notEqual(second, id);
          await center(second).waitFor();
          await swipe(second);
        }
      }
      assert.deepEqual(errors, []);
      console.log(name, 'passed', id);
    } catch (error) {
      await shot('failed');
      console.error(name, error.message, errors);
      failures.push(name);
    } finally {
      release.resolve();
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
assert.deepEqual(failures, []);
