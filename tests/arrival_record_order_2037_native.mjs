// Run with the served checkout as cwd. OUTPUT chromium|webkit [--before] [--smoke]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
assert.ok(['chromium', 'webkit'].includes(engine));
const before = flags.includes('--before');
const build = pencilBuild(['reply-stacks.mjs', 'stack-order.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of flags.includes('--smoke') ? [1280] : [390, 1280]) {
    for (const colorScheme of flags.includes('--smoke') ? ['light'] : ['light', 'dark']) {
      const key = width + '-' + colorScheme, topic_id = 'record-order-' + key;
      const report = { key, errors: [], steps: {}, writes: [] };
      cases.push(report);
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Saturday workshop' }] });
      const ids = [];
      let serial = 0;
      async function commit(fields) {
        const result = await control({ operation_id: key + '-' + ++serial, topic_id, ...fields });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      }
      async function post(body, tell = false, read = true) {
        const post_args = ids.length ? { reply_to: ids[0], reply_without_quote: 'Workshop plan.',
          ...(tell ? { addressees: [actor], intent: 'tell' } : {}) } : {};
        ids.push(await commit({ method: 'agent_message', whole_topic: true, sender: ids.length ? agent : 'person',
          join: ids.length === 1, body, read, post_args }));
      }
      await post('Saturday workshop plans');
      await post('1. Meet at the studio.');
      await post('2. The door code is on your ticket.');
      await post('3. Pick up a badge at the desk.', true);
      await post('4. Please bring the long table.', true);
      await post('5. Doors open at nine.');
      await post('6. The room is ready.');
      await commit({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: ids[2], args: { starred: true } });
      await commit({ method: 'stack_act', sender: actor, kind: 'message.fold', message_id: ids[3], args: { folded: true } });
      const phone = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 1200 }, colorScheme,
        reducedMotion: 'reduce', hasTouch: phone, isMobile: engine === 'chromium' && phone });
      page.setDefaultTimeout(12000);
      page.on('pageerror', e => report.errors.push(e.message));
      page.on('request', req => {
        if (req.method() !== 'POST' || req.url() !== origin + '/api/command') return;
        const kind = req.postDataJSON().kind;
        if (['message.star', 'message.fold', 'message.fold_through'].includes(kind)) report.writes.push(kind);
      });
      const stack = page.locator('#messages .reply-stack[data-stack="' + ids[0] + '"]');
      const toggle = stack.locator(':scope > .stack-record-toggle');
      const card = n => stack.locator('.message-card[data-id="' + ids[n] + '"]');
      const press = async target => {
        if (phone) return target.tap();
        await target.click();
        // A stationary pointer can hold the card that scrolls underneath
        // it during a later arrival. This case has no active reading hold.
        await page.mouse.move(1, 1);
      };
      const snapshot = async name => {
        const state = report.steps[name] = await stack.evaluate((section, ids) => {
          const button = section.querySelector(':scope > .stack-record-toggle');
          const cards = [...section.querySelectorAll('.message-card[data-id]')].filter(card => card.getClientRects().length);
          return { expanded: button.getAttribute('aria-expanded'), label: button.getAttribute('aria-label'),
            order: cards.map(card => ids.indexOf(card.dataset.id)),
            folded: cards.filter(card => card.dataset.folded === 'true').map(card => ids.indexOf(card.dataset.id)),
            tops: cards.map(card => card.getBoundingClientRect().top) };
        }, ids);
        await stack.screenshot({ path: join(out, key + '-' + name + '.png') });
        assert.ok(state.tops.every((top, i) => !i || top > state.tops[i - 1]), name + ' cards are in visual order');
        return state;
      };
      try {
        await page.addInitScript(look => localStorage.setItem('theseus-look', look), colorScheme === 'light' ? 'paper' : 'black');
        await page.goto(origin + '/?topic=' + topic_id);
        await page.locator('body[data-ready=true]').waitFor();
        report.served = await verifyPencilBuild(page, build);
        await stack.waitFor();
        if (await stack.getAttribute('data-fold') !== 'open') await press(stack.locator(':scope > .stack-toggle'));
        // Opening a dossier can show a recent window and the star alone.
        if (!await card(1).count()) await press(stack.locator('button.stack-run, button.stack-earlier').first());
        await card(1).waitFor({ state: 'attached' });
        await card(4).waitFor({ state: 'attached' });
        // Mark this delivery read so it replaces 6 as the author's most
        // recent read reply when 8 arrives, regardless of the viewport.
        await post('7. We have extra chairs.');
        await card(7).waitFor();
        await toggle.waitFor();
        const closed = await snapshot('closed');
        assert.deepEqual(closed.order, [0, 2, 4, 6, 7]);
        assert.equal(closed.label, '3 earlier messages');
        assert.equal(closed.expanded, 'false');
        assert.deepEqual(closed.folded, []);
        const check = async name => {
          await card(1).waitFor();
          const state = await snapshot(name);
          assert.equal(state.expanded, 'true');
          const first = name === 'opened';
          const oldOrder = first ? [0, 1, 3, 4, 5, 2, 6, 7] : [0, 1, 3, 4, 5, 6, 2, 7, 8];
          assert.deepEqual(state.order, before ? oldOrder : ids.map((_, i) => i));
          assert.deepEqual(state.folded, first ? [1, 3, 5] : [1, 3, 5, 6]);
          assert.equal(state.label, first ? '3 earlier messages' : '4 earlier messages');
        };
        await press(toggle);
        await check('opened');
        await post('8. The side gate is open.', false, false);
        await card(8).waitFor();
        await check('arrival');
        await press(toggle);
        await card(1).waitFor({ state: 'hidden' });
        const again = await snapshot('closed-again');
        assert.equal(again.expanded, 'false');
        assert.deepEqual(again.order, [0, 2, 4, 7, 8]);
        assert.deepEqual(again.folded, []);
        assert.equal(again.label, '4 earlier messages');
        await press(toggle);
        await check('reopened');
      } catch (error) {
        report.failure = error.message;
        await page.screenshot({ path: join(out, key + '-error.png'), fullPage: true }).catch(() => {});
        throw error;
      } finally { await page.close(); }
      assert.deepEqual(report.errors, []);
      assert.deepEqual(report.writes, []);
      console.log(key, 'passed');
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, before, cases, errors: errors(), fixtureExit }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
