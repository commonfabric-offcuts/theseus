// Run from the tested checkout with OUT chromium|webkit [--before].
// Native wheel and touch input, retimed before capture. A replayed 16 ms
// wheel tail keeps RIGHT + BACK continuous even on a busy test runner.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', flag] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-fold-swipe.mjs', 'stack-feed.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;

async function run({ origin, actor, agent, token, instance_id }, mode, input) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: input === 'touch' });
  const result = { mode, input, errors: [], commands: [], returns: [] };
  results.push(result);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => result.errors.push(error.message));
  const command = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON();
  page.on('request', request => {
    const cmd = command(request);
    if (/^message\.fold|^stack\.(aside|clear_new|trash)/.test(cmd?.kind))
      result.commands.push([cmd.kind, cmd.target.message_id]);
  });
  const act = async (kind, send) => {
    const [response] = await Promise.all([page.waitForResponse(r => command(r.request())?.kind === kind), send()]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const topic = 'return-' + mode + '-' + input;
  const shot = name => page.screenshot({ path: join(out, topic + '-' + name + '.png') });
  try {
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail reports', participants: [agent] }] });
    const root = created.result.message_id;
    const post = async (key, body) => {
      const receipt = await control({ method: 'agent_message', sender: agent, topic_id: topic, join: true, read: true,
        source: 'topic', operation_id: topic + '-' + key, reply_to: root, reply_without_quote: 'Field observation.',
        body, addressees: [actor] });
      assert.equal(receipt.status, 'committed');
      return receipt.result.message_id;
    };
    const id = await post('north', 'The north path is open. The gate by the old bridge is unlocked.');
    const star = await post('east', 'The east path is still closed. The crew will check it again tomorrow.');
    const starred = await control({ method: 'stack_act', sender: actor, topic_id: topic, message_id: star,
      kind: 'message.star', args: { starred: true }, operation_id: topic + '-star' });
    assert.equal(starred.status, 'committed');
    await control({ method: 'mark', operation_id: topic + '-new', message_ids: [id, star], marked: true });
    // Set the view before opening the page. Changing it in the middle of
    // the test can navigate while the first gesture is still in flight.
    const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
    const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
    const { steady_dossier_order: order } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
    const enabled = mode === 'one';
    if (order.enabled !== enabled) {
      const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
        v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'dossier_order.set', target: {}, args: { enabled },
        expected: { authority: { authority_id, authority_epoch }, order_revision: order.revision },
      }) })).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    }
    await context.addInitScript(() => {
      localStorage.setItem('theseus-fold-on-swipe', 'on');
      window.samples = [];
      let stamp = 0;
      for (const type of ['wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
        window.addEventListener(type, event => {
          const previous = stamp;
          stamp += window.nextGap ?? 16;
          window.nextGap = null;
          Object.defineProperty(event, 'timeStamp', { value: stamp });
          const sample = { type, gap: event.timeStamp - previous, trusted: event.isTrusted,
            target: event.target.closest('.message-card')?.dataset.id, x: event.deltaX };
          window.samples.push(sample);
        }, true);
        window.addEventListener(type, event => { window.samples.at(-1).prevented = event.defaultPrevented; });
      }
    });
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    const view = page.locator('#things button[data-view=' + mode + ']');
    await view.waitFor();
    assert.equal(await view.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('html').getAttribute('data-fold-on-swipe'), 'on');
    const dossier = page.locator('#messages .reply-stack[data-dossier="' + root + '"]:visible');
    if (mode === 'one') {
      await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'attached' });
      if (!await dossier.isVisible()) await page.locator('#things button[data-open-dossier="' + root + '"]:visible').click();
    }
    const toggle = dossier.locator(':scope > .stack-toggle');
    if (await toggle.getAttribute('data-state') !== 'open') await toggle.click();
    const card = key => dossier.locator('.message-card[data-id="' + key + '"]');
    const words = card(id).locator('.message-preview').first();
    const row = card(id).locator('.message-folded').first();
    const cdp = input === 'touch' ? await context.newCDPSession(page) : null;
    const swipe = async (locator, dx, gap = 430) => {
      await locator.hover();
      const index = await page.evaluate(dt => { window.nextGap = dt; return window.samples.length; }, gap);
      if (cdp) {
        const b = await locator.boundingBox();
        const x = b.x + b.width / 2, y = b.y + b.height / 2;
        for (const [type, move] of [['touchStart', 0], ['touchMove', dx / 2], ['touchMove', dx], ['touchEnd', dx]])
          await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + move, y }] });
      } else await page.mouse.wheel(-dx, 0);
      await page.waitForFunction(i => window.samples.length > i && ['touchend', 'wheel'].includes(window.samples.at(-1).type), index);
      const first = await page.evaluate(i => window.samples[i], index);
      assert.equal(first.trusted, true);
      assert.equal(first.gap, gap);
      return first;
    };
    const saved = async () => {
      const { acts } = await control({ method: 'acts_as', reader: actor, topic_id: topic });
      return acts.items.find(entry => entry.message_id === id).acts.folded;
    };
    await words.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-fold-on-swipe'), 'on');
    await shot('open');
    for (const gap of [150, 300, 399, 400, 430]) {
      const start = result.commands.length;
      assert.equal((await act('message.fold', () => swipe(words, 100))).message_id, id);
      await row.waitFor();
      if (input === 'wheel') await row.evaluate(node => {
        for (const deltaX of [-18, -10, -5, -2, -1, ...Array(8).fill(30)]) {
          const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX, deltaY: 0 });
          if (node.dispatchEvent(e)) throw Error('continuous wheel tail escaped');
        }
      });
      if (gap === 150) await shot('folded');
      assert.equal(await saved(), true);
      const blocked = flag === '--before' && (mode === 'one' || gap < 400);
      let sample;
      const reverse = async () => { sample = await swipe(row, -100, gap); };
      if (blocked) await reverse();
      else assert.equal((await act('message.fold', reverse)).message_id, id);
      assert.equal(sample.target, id);
      if (blocked) await page.waitForTimeout(200);
      else await words.waitFor();
      const after = await saved();
      result.returns.push({ gap: sample.gap, folded: after, commands: result.commands.length - start });
      assert.equal(after, blocked);
      assert.deepEqual(result.commands.slice(start), Array(blocked ? 1 : 2).fill(['message.fold', id]));
      if (gap === 150) await shot('returned');
      if (blocked) await act('message.fold', () => row.click());
      await words.waitFor();
    }
    if (mode === 'one') {
      const count = result.commands.length;
      await swipe(words, -100);
      await swipe(card(star).locator('.message-preview').first(), 100);
      await page.waitForTimeout(200);
      assert.equal(result.commands.length, count);
      await words.waitFor();
      await shot('starred');
    }
    assert.deepEqual(result.errors, []);
    await cdp?.detach();
  } catch (error) {
    result.failure = error.stack;
    console.error(topic, error.message);
    await shot('failed').catch(() => {});
  } finally {
    result.samples = await page.evaluate(() => window.samples).catch(() => []);
    await context.close();
  }
}

try {
  const ready = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const input of engine === 'chromium' ? ['wheel', 'touch'] : ['wheel'])
    for (const mode of ['feed', 'one']) await run(ready, mode, input);
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  const teardown = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results, teardown }, null, 2));
  assert.deepEqual(teardown, { code: 0, signal: null });
}
assert.ok(results.length && results.every(r => !r.failure), 'inspect report.json');
