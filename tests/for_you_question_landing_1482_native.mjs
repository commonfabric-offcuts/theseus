// Run the same browser script from each checkout against its own isolated origin.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', filter = '', gestures] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const report = { head, engine, checks: [], errors: [], failures: [] };
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const committed = receipt => {
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const mode = async (enabled, order_revision) => committed(await api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'dossier_order.set', target: {}, args: { enabled },
    expected: { order_revision, authority: { authority_id, authority_epoch } },
  }));
  await mode(true, 0);
  async function workshop(topic, title, count, groups) {
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title, participants: [agent] }] });
    const root = committed(created).message_id;
    const reply = async (body, fields) => committed(await control({
      method: 'agent_message', operation_id: crypto.randomUUID(), topic_id: topic, sender: agent, body,
      whole_topic: true, read: true, post_args: { reply_to: root,
        reply_without_quote: 'This applies to the whole workshop.', ...fields },
    })).message_id;
    const text = 'Which room should we reserve for the ' + title.toLowerCase() + '?';
    const ask = await reply(text, { ...(groups && { exchange: 'Room booking' }), intent: 'ask', addressees: [actor],
      ask_wait: { root_id: root, cover_revision: 0, questions: [
        { actor_id: actor, text, options: ['Garden', 'Studio'], default: 'Garden', reason: null },
      ] } });
    let tail;
    for (let i = 1; i <= count; i++)
      tail = await reply('Workshop update ' + i + '. ' + 'Each facilitator has a copy of the program. '.repeat(6),
        groups ? { exchange: 'Session ' + i } : {});
    return { topic, root, ask, tail };
  }
  // A fully grouped dossier can read all exchanges at once. Keep the
  // paged question outside the first slice by using ordinary replies.
  const busy = await workshop('t-morning', 'Morning workshop', 36, false);
  const folded = await workshop('t-afternoon', 'Afternoon workshop', 22, true);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const [scenario, data] of [['cover', folded], ['older', busy], ['exchange', folded],
    ['record', folded], ['coverRecord', folded]]) {
    const { topic, root, ask, tail } = data;
    const away = data === busy ? folded.topic : busy.topic;
    const onCover = scenario.startsWith('cover');
    if (scenario === 'record') {
      await mode(false, 1);
      committed(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
        kind: 'stack.level', target: { message_id: root }, args: { level: 'folded' },
        expected: { level_revision: 0, authority: { authority_id, authority_epoch } } }));
    }
    for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const from of ['same', 'cross']) {
      const label = [scenario, width, look, from].join('-');
      if (!new RegExp(filter).test(label)) continue;
      const phone = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone,
        colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => report.errors.push([label, error.message]));
      const reads = [];
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        const { name, args } = request.postDataJSON();
        if (name === 'topic_messages' && args.topic_id === topic) reads.push(args);
      });
      const key = JSON.stringify(['theseus.topicPlace', instance_id, actor, topic]);
      await page.addInitScript(({ look, key, root, tail, hide }) => {
        localStorage.setItem('theseus-look', look);
        sessionStorage.setItem(key, JSON.stringify({ single: true, root, id: tail, offset: -930, cardTop: 120 }));
        // Model a question with no visible answer row, retaining the actual
        // collapsed exchange, Record, card, paging, and For you link.
        if (hide) document.addEventListener('DOMContentLoaded', () => {
          const style = document.createElement('style');
          style.textContent = '#messages [data-question-source] {display:none!important}';
          document.head.append(style);
        });
      }, { look, key, root, tail, hide: !onCover });
      const section = page.locator('#messages .reply-stack[data-dossier="' + root + '"]');
      const open = async () => {
        if (phone) {
          await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
          if (from === 'cross') await page.locator('#for-you-sheet')
            .getByRole('button', { name: /more in this outcome|Show this outcome/ }).tap();
        } else {
          const title = page.locator('.for-you-window .floating-window-title');
          await title.waitFor();
          if (await title.getAttribute('aria-expanded') !== 'true') await title.click();
        }
        const link = page.locator((phone ? '#for-you-sheet' : '.for-you-window') +
          ' [data-dossier="' + root + '"] a.for-you-dossier');
        const href = new URL(await link.getAttribute('href'), origin);
        assert.equal(href.searchParams.get('message'), ask);
        assert.equal(href.searchParams.get('land'), 'question');
        if (phone) await link.tap(); else await link.click();
      };
      const snapshot = () => page.evaluate(({ ask, root }) => {
        const section = document.querySelector('#messages .reply-stack[data-dossier="' + root + '"]');
        const row = section?.querySelector('[data-question-source="' + ask + '"]');
        const card = section?.querySelector('.message-card[data-id="' + ask + '"]');
        const active = document.activeElement, box = active.getBoundingClientRect();
        return { y: scrollY, top: box.top, bottom: box.bottom, height: box.height, viewport: innerHeight,
          focused: active === row ? 'cover' : active === card ? 'card' : active.className,
          lit: active.classList.contains('waiting-landing'), cardVisible: Boolean(card?.getClientRects().length),
          record: section?.querySelector('.stack-record-toggle')?.getAttribute('aria-expanded'),
          folded: section?.querySelectorAll('.stack-exchange-toggle[aria-expanded=false]').length,
          booked: [...(section?.querySelectorAll('.stack-exchange-toggle') ?? [])]
            .find(node => node.textContent.includes('Room booking'))?.getAttribute('aria-expanded') };
      }, { ask, root });
      try {
        await page.goto(origin + '/?topic=' + (from === 'same' ? topic : away));
        await page.locator('body[data-ready=true]').waitFor();
        if (from === 'same') await section.waitFor();
        if (from === 'same' && (scenario === 'cover' || scenario === 'exchange')) {
          const group = section.locator('.stack-exchange-toggle').filter({ hasText: 'Room booking' });
          await group.waitFor();
          if (await group.getAttribute('aria-expanded') === 'true') {
            if (phone) await group.tap(); else await group.click();
          }
          assert.equal(await group.getAttribute('aria-expanded'), 'false');
        }
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
        const before = await snapshot();
        const start = reads.length;
        await open();
        await section.waitFor();
        await page.waitForFunction(() => document.querySelector('#messages .waiting-landing:focus'), null,
          { timeout: 2500 }).catch(() => {});
        const first = await snapshot();
        await page.waitForTimeout(450);
        const final = await snapshot();
        await page.screenshot({ path: join(out, label + '.png') });
        const requests = reads.slice(start);
        report.checks.push({ label, before, first, final, requests });
        const check = (ok, reason) => { if (!ok) report.failures.push(label + ' ' + reason); };
        check(first.lit, 'no highlight on focus');
        for (const state of [first, final]) {
          check(state.focused === (onCover ? 'cover' : 'card'), 'wrong focus');
          check(state.height > 0 && state.top >= -1 && state.bottom <= state.viewport + 1, 'off screen');
        }
        if (scenario === 'cover' && from === 'same') check(final.booked === 'false', 'opened the exchange behind the cover');
        if (scenario === 'coverRecord') check(final.record === 'false', 'opened Record behind the cover');
        if (scenario === 'older') {
          check(requests.some(args => args.dossier_id === root && args.exchange_layout), 'missing dossier page');
          check(requests.some(args => args.message_ids?.includes(ask)), 'missing named question');
          check(!requests.some(args => args.audience === 'all' && args.direction === 'before'), 'raw topic history');
        }
        if (scenario === 'exchange') check(final.booked === 'true', 'exchange still closed');
        if (scenario === 'record') check(final.record === 'true', 'Record still closed');
        if (gestures === '--scroll' && scenario === 'exchange' && from === 'same' && (!phone || engine === 'chromium')) {
          // Scroll away while the question retains focus. A later layout
          // change below it must not pull it back into view.
          if (phone) {
            const client = await page.context().newCDPSession(page);
            const touch = (type, y) => client.send('Input.dispatchTouchEvent', {
              type, touchPoints: y ? [{ x: 175, y }] : [],
            });
            await touch('touchStart', 180);
            for (const y of [215, 265, 315, 365, 415, 465]) await touch('touchMove', y);
            await page.waitForTimeout(150);
            await touch('touchEnd');
            await client.detach();
          } else {
            await page.mouse.move(560, 350);
            await page.mouse.wheel(0, -300);
          }
          await page.waitForFunction(y => scrollY < y - 120, final.y);
          await page.waitForTimeout(300);
          const moved = await snapshot();
          await section.evaluate(el => { el.style.paddingBottom = '140px'; });
          await page.waitForTimeout(300);
          const settled = await snapshot();
          report.checks.at(-1).scroll = { moved, settled };
          check(moved.bottom > moved.viewport + 80 && settled.bottom > settled.viewport + 80,
            'resize took over the reader’s scroll');
          check(settled.focused === 'card', 'scroll unexpectedly changed focus');
        }
        console.log(label, JSON.stringify({ before, first, final, requests }));
      } catch (error) {
        report.failures.push(label + ' ' + error.message);
        await page.screenshot({ path: join(out, label + '-failure.png') });
        console.error(label, error.message);
      } finally { await page.close(); }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.exit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(report.exit.code, 0, errors());
}
assert.ok(report.checks.length);
assert.deepEqual(report.errors, []);
assert.deepEqual(report.failures, []);
