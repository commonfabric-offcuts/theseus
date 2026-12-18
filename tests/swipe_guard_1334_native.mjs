// Start with a trusted wheel over a real message. Replay the tail through
// the browser with exact event timestamps, independent of fixture latency.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', input = 'wheel'] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const mode of ['feed', 'one']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference', hasTouch: input === 'touch' });
    await context.addInitScript(() => localStorage.setItem('theseus-fold-on-swipe', 'on'));
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const result = { mode, commands: [], errors: [] };
    results.push(result);
    const shot = name => page.screenshot({ path: join(out, mode + '-' + name + '.png') });
    const command = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON();
    page.on('pageerror', e => result.errors.push(e.message));
    page.on('request', request => {
      const cmd = command(request);
      if (['message.fold', 'stack.aside', 'stack.clear_new', 'stack.trash'].includes(cmd?.kind))
        result.commands.push([cmd.kind, cmd.target.message_id]);
    });
    const act = async (kind, run) => {
      const [response] = await Promise.all([page.waitForResponse(r => command(r.request())?.kind === kind), run()]);
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    try {
      const topic = 'guard-' + mode;
      const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes', participants: [agent] }] });
      const root = created.result.message_id;
      const checkFolder = mode === 'feed' && engine === 'chromium';
      let kept;
      if (checkFolder) {
        const created = await control({ method: 'agent_message', sender: actor, topic_id: topic, source: 'topic',
          read: true, join: true, body: 'Creek crossing', divergence_reason: 'A separate kept dossier.', operation_id: topic + '-creek' });
        assert.equal(created.status, 'committed');
        kept = created.result.message_id;
        const aside = await control({ method: 'stack_act', sender: actor, topic_id: topic, message_id: kept,
          kind: 'stack.aside', args: { keep: true, through: created.result.seq }, operation_id: topic + '-keep' });
        assert.equal(aside.status, 'committed');
      }
      const post = async (key, body) => {
        const receipt = await control({ method: 'agent_message', sender: agent, topic_id: topic, join: true, read: true,
          source: 'topic', operation_id: topic + '-' + key, reply_to: root, reply_without_quote: 'Another observation.',
          body, addressees: [actor] });
        assert.equal(receipt.status, 'committed');
        return receipt.result.message_id;
      };
      const first = await post('north', 'The north path is open. The gate by the old bridge is unlocked.');
      const next = await post('east', 'The east path is still closed. The crew will check it again tomorrow.');
      await control({ method: 'mark', operation_id: topic + '-new', message_ids: [first, next], marked: true });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-fold-on-swipe'), 'on');
      const view = page.locator('#things button[data-view=' + mode + ']');
      await view.waitFor();
      if (await view.getAttribute('aria-pressed') !== 'true') await act('dossier_order.set', () => view.click());
      const dossier = page.locator('#messages .reply-stack[data-dossier="' + root + '"]:visible');
      const dock = page.locator('#things button[data-open-dossier="' + root + '"]:visible');
      await dock.waitFor();
      if (mode === 'one') {
        await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'attached' });
        if (!await dossier.isVisible()) await dock.click();
      }
      const toggle = dossier.locator(':scope > .stack-toggle');
      if (await toggle.getAttribute('data-state') !== 'open') await toggle.click();
      const words = id => dossier.locator('.message-card[data-id="' + id + '"] .message-preview').first();
      await words(first).waitFor();
      await words(next).waitFor();
      await words(first).hover({ position: { x: 22, y: 9 } });
      await page.evaluate(input => {
        document.addEventListener(input === 'touch' ? 'touchend' : 'wheel', e => {
          if (e.isTrusted) window.trustedStamp = e.timeStamp;
        }, true);
      }, input);
      const swipe = async () => {
        if (input === 'wheel') return page.mouse.wheel(-95, 0);
        const cdp = await context.newCDPSession(page);
        const { x, y } = await words(first).boundingBox();
        for (const [type, dx] of [['touchStart', 0], ['touchMove', 50], ['touchMove', 95], ['touchEnd', 95]])
          await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] :
            [{ x: x + 22 + dx, y: y + 9 }] });
        await cdp.detach();
      };
      await shot('before');
      assert.equal((await act('message.fold', swipe)).message_id, first);
      const replay = async phase => dossier.evaluate((section, { phase, next }) => {
        const head = section.querySelector('.stack-head');
        const row = document.querySelector('#things button[data-open-dossier="' + section.dataset.dossier + '"]');
        const replies = section.querySelector('.stack-replies');
        const wheel = (target, dt, deltaX = -95, deltaY = 0, keys = {}) => {
          const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX, deltaY, ...keys });
          window.stamp += dt;
          Object.defineProperty(e, 'timeStamp', { value: window.stamp });
          target.dispatchEvent(e);
          return e.defaultPrevented;
        };
        if (phase === 'tail') {
          window.stamp = Math.ceil(window.trustedStamp);
          const tail = [wheel(head, 250), wheel(row, 200, -90, 0, { ctrlKey: true }),
            wheel(row, 399), wheel(head, 399, -95, 0, { metaKey: true }), wheel(head, 399)];
          const slot = document.createElement('div');
          slot.className = 'record-fold-space';
          slot.inert = true;
          replies.prepend(slot);
          tail.push(wheel(slot, 399));
          slot.remove();
          return { prevented: tail, duration: window.stamp - window.trustedStamp,
            band: !!row.parentElement.querySelector('.dossier-swipe-band') };
        }
        if (phase === 'gaps') {
          // Recreate short-lived inert slots even with animations disabled.
          for (const name of ['record-fold-space', 'stack-earlier', 'stack-record-toggle', 'stack-replies']) {
            const node = name === 'stack-replies' ? replies : document.createElement('div');
            if (node !== replies) {
              node.className = name;
              node.inert = true;
              replies.prepend(node);
            }
            wheel(node, 400, -45);
            wheel(head, 20);
            if (node !== replies) node.remove();
          }
          // Inert head slots land directly on the section. Use the actual
          // hit-test result as well as the synthetic descendant cases.
          const slot = document.createElement('div');
          slot.className = 'record-fold-space';
          slot.inert = true;
          slot.style.height = '48px';
          section.insertBefore(slot, replies);
          const rect = slot.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          if (hit !== section) throw Error('Unexpected fold-slot hit: ' + hit?.className);
          wheel(hit, 400);
          slot.remove();
          const card = replies.querySelector('.message-card[data-id="' + next + '"] .message-preview');
          wheel(card, 400, -40);
          const scroll = wheel(card, 10, 0, 9);
          wheel(head, 15);
          return scroll;
        }
        if (phase === 'fold') wheel(replies.querySelector('.message-card[data-id="' + next + '"] .message-preview'), 400);
        else wheel(head, 400);
      }, { phase, next });
      // Chrome sends both pointer and touch events for this finger. Keep
      // real capture and hit testing, but use the replay clock for the gap.
      const drift = async gap => {
        const folder = page.locator('#things button[data-open-dossier="' + kept + '"] .open-dossier-folder');
        await folder.waitFor();
        const point = await folder.evaluate((el, gap) => {
          const row = el.closest('button');
          if (row.getAttribute('aria-selected') === 'true') throw Error('Expected an unselected folder');
          const rect = el.getBoundingClientRect();
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          if (!el.contains(document.elementFromPoint(x, y))) throw Error('Folder is not exposed');
          const types = ['pointerdown', 'touchstart', 'pointermove', 'touchmove', 'pointerup', 'touchend'];
          const retime = event => {
            window.stamp += event.type === 'pointerdown' ? gap : 5;
            Object.defineProperty(event, 'timeStamp', { value: window.stamp });
            if (event.type === 'touchend') for (const type of types) window.removeEventListener(type, retime, true);
          };
          for (const type of types) window.addEventListener(type, retime, true);
          return { x, y };
        }, gap);
        const cdp = await context.newCDPSession(page);
        const send = (type, dx, dy) => cdp.send('Input.dispatchTouchEvent', { type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: point.x + dx, y: point.y + dy }] });
        await send('touchStart', 0, 0);
        await send('touchMove', 0, 10);
        await send('touchMove', -96, 10);
        await send('touchEnd');
        await cdp.detach();
      };
      result.tail = await replay('tail');
      if (checkFolder) await drift(100);
      await page.waitForTimeout(700); // include the Dock's deferred release
      assert.deepEqual(result.commands, [['message.fold', first]]);
      assert.ok(result.tail.duration > 600 && result.tail.prevented.every(Boolean));
      assert.equal(result.tail.band, false);
      assert.equal(await replay('gaps'), false);
      await page.waitForTimeout(400);
      assert.deepEqual(result.commands, [['message.fold', first]]);
      await words(next).waitFor();
      await shot('guarded');
      assert.equal((await act('message.fold', () => replay('fold'))).message_id, next);
      const move = mode === 'one' ? 'stack.clear_new' : 'stack.aside';
      assert.equal((await act(move, () => replay('second'))).message_id, root);
      await page.waitForTimeout(550);
      assert.deepEqual(result.commands, [['message.fold', first], ['message.fold', next], [move, root]]);
      assert.deepEqual(result.errors, []);
      await shot('second');
      if (checkFolder) {
        const restored = await act('stack.aside', () => drift(400));
        assert.equal(restored.message_id, kept);
        assert.equal(restored.through, null);
        await page.waitForFunction(id => {
          const row = document.querySelector('#messages .reply-stack[data-dossier="' + id + '"]');
          return row?.getClientRects().length && getComputedStyle(row).opacity === '1';
        }, kept);
        assert.equal(result.commands.length, 4);
        assert.deepEqual(result.errors, []);
        await shot('restored');
      }
    } catch (error) {
      result.failure = error.stack;
      console.error(mode, error.message);
      await shot('failed');
    } finally { await context.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, input, results }, null, 2));
}
assert.ok(results.length === 2 && results.every(r => !r.failure), 'inspect report.json');
