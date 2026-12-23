// Run from the checkout under test. Pass OUT, chromium|webkit,
// src|control|undo (undo exercises the Pinned strip on src), and optional WIDTH-LOOK.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, variant = 'src', only] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const source = execFileSync('git', ['log', '-1', '--format=%H %T'], { encoding: 'utf8' }).trim();
const baseline = variant === 'control';
const results = [];
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = width + '-' + look, phone = width === 390;
    if (only && only !== label) continue;
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 930 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const sample = { label, errors: [], changes: [] };
    results.push(sample);
    page.on('pageerror', error => sample.errors.push(error.message));
    const press = target => phone ? target.tap() : target.click();
    const snap = suffix => page.screenshot({ path: join(out, label + '-' + suffix + '.png'), animations: 'disabled' });
    let gate = Promise.withResolvers();
    try {
      const { actor, agent, origin, token, instance_id } = await control({ method: 'ready' });
      const { authority } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
      const { authority_id, authority_epoch } = authority;
      const topic_id = 'field-notes';
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes', participants: [agent] }] });
      let seq = 0;
      const op = () => 'dock-pins-' + ++seq;
      async function command(kind, target, args, expected = {}) {
        const reply = await page.request.post(origin + '/api/command', {
          headers: { Authorization: 'Bearer ' + token, Origin: origin },
          data: { v: 1, operation_id: op(), instance_id, kind, target, args,
            expected: { authority: { authority_id, authority_epoch }, ...expected } },
        });
        const result = await reply.json();
        assert.equal(result.status, 'committed', JSON.stringify(result));
      }
      async function post(body, options = {}) {
        const result = await control({ method: 'agent_message', operation_id: op(), topic_id,
          sender: 'person', body, source: 'topic', read: true, ...options });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      }
      const closed = await post('Camp checklist');
      const kept = await post('Lake photographs');
      const nested = await post('Bridge inspection');
      const child = await post('The footbridge reopens on Monday.', { reply_to: nested });
      const fresh = await post('Trail conditions', { sender: agent, divergence_reason: 'A separate update about the trail.' });
      const waiting = await post('Weekend departure and arrangements for the return trip over the mountain pass');
      const target = await post('Route map');
      const cover = await control({ method: 'stack_act', operation_id: op(), sender: actor, message_id: waiting,
        kind: 'stack.cover', args: { nature: 'Decision', waiting: [{ text: 'Choose a time to leave', default: 'Nine' }] } });
      assert.equal(cover.status, 'committed', JSON.stringify(cover));
      const dock = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers', args: { topic_id } });
      for (const message_id of [kept, closed]) {
        const place = dock.items.find(item => item.root_id === message_id).placement;
        await command('stack.aside', { message_id }, { through: place.observed_through, keep: true },
          { aside_revision: place.aside_revision });
      }
      await control({ method: 'mark', message_ids: [fresh], marked: true, operation_id: op() });
      for (const [message_id, kind] of [[target, 'dossier'], [fresh, 'cover'], [waiting, 'dossier'], [kept, 'cover'], [child, 'message']])
        await command('topic_pin.set', { topic_id, message_id }, { kind, pinned: true });
      const ids = { target, waiting, fresh, kept, nested, closed };
      const rail = '#things .things-sec[data-key=dossiers]', popup = '#open-dossiers-popup';
      const button = id => 'button[data-open-dossier="' + id + '"]';
      await page.addInitScript(({ look, rail, popup }) => {
        localStorage.setItem('theseus-look', look);
        window.dockFirst = {};
        new MutationObserver(() => {
          for (const selector of [rail, popup]) for (const row of document.querySelectorAll(selector + ' button[data-open-dossier]')) {
            const mark = row.querySelector('.open-dossier-mark [data-glyph]');
            if (mark) window.dockFirst[selector + row.dataset.openDossier] ??= mark.dataset.glyph;
          }
        }).observe(document, { childList: true, subtree: true });
      }, { look, rail, popup });
      // Check the page snapshot without letting a late Pins read repair it.
      await page.route('**/api/view*', async route => {
        const request = route.request().postDataJSON();
        if (request?.name === 'topic_pins' && gate) await gate.promise;
        await route.continue().catch(() => {});
      });
      const release = () => { gate.resolve(); gate = null; };
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const openRail = async () => {
        if (phone) await press(page.locator('#things-open'));
        const section = page.locator(rail);
        await section.waitFor();
        if (!await section.evaluate(el => el.open)) await press(section.locator('.things-disclosure'));
        await section.locator(button(target)).waitFor();
      };
      const openPopup = async () => {
        await press(page.locator('#open-dossiers-count:visible, .pinned-dock-button:visible').first());
        await page.locator(popup + ' ' + button(target)).waitFor();
      };
      async function inspect(selector) {
        const rows = await page.evaluate(({ selector, ids }) => Object.fromEntries(Object.entries(ids).map(([name, id]) => {
          const row = document.querySelector(selector + ' button[data-open-dossier="' + id + '"]');
          const mark = row.querySelector('.open-dossier-mark');
          const icon = mark.firstElementChild;
          const title = row.querySelector('.open-dossier-title');
          const bounds = title.getBoundingClientRect(), box = icon.getBoundingClientRect();
          const action = row.parentElement.querySelector('.open-dossier-unread-action:not([hidden])');
          const hit = action?.getBoundingClientRect();
          return [name, { glyph: icon.dataset.glyph, first: window.dockFirst[selector + id],
            selected: row.getAttribute('aria-current'), muted: getComputedStyle(row.querySelector('.open-dossier-detail')).color,
            titleX: bounds.x, gap: bounds.x - box.right, offset: bounds.y + bounds.height / 2 - box.y - box.height / 2,
            clipped: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
            actionGap: hit && hit.left - bounds.right, actionX: hit?.x,
            clickable: hit && action.contains(document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2)),
            text: row.getAttribute('aria-label'), state: mark.dataset.state, color: getComputedStyle(mark).color,
            stroke: getComputedStyle(icon.querySelector('path')).stroke, size: icon.getBoundingClientRect().width }];
        })), { selector, ids });
        const desktopRail = !phone && selector === rail;
        for (const [name, entry] of Object.entries(rows)) {
          const pinned = !baseline && !['closed', 'nested'].includes(name);
          const icon = pinned ? 'pin' : ['closed', 'kept'].includes(name) ? 'dossier-closed' : 'dossier-open';
          assert.equal(entry.first, icon, name + ' first paint');
          assert.equal(entry.glyph, icon, name);
          assert.equal(entry.text.split(', ').includes('pinned'), pinned, name);
          assert.equal(entry.state, name === 'waiting' ? 'waiting' : name === 'fresh' ? 'new' : 'read', name);
          if (pinned) assert.ok(entry.text.startsWith('pinned, '));
          // Desktop intentionally hides ordinary folders to leave room for titles.
          assert.equal(entry.size, desktopRail && !pinned ? 0 : 14, name);
          if (desktopRail && pinned) {
            assert.equal(entry.color, entry.muted);
            assert.equal(entry.gap, 4);
            assert.ok(Math.abs(entry.offset) <= 1, name + ' alignment');
          }
          assert.equal(entry.stroke, entry.color);
        }
        if (desktopRail) {
          assert.equal(rows.fresh.selected, 'true');
          assert.equal(rows.waiting.clipped, true);
          assert.ok(rows.waiting.actionGap >= 0);
          assert.ok(rows.waiting.clickable && rows.fresh.clickable);
          assert.equal(rows.target.titleX - rows.nested.titleX, baseline ? 0 : 18);
          if (!baseline) {
            const selected = page.locator(rail + ' ' + button(fresh));
            await selected.hover();
            const pin = selected.locator('.open-dossier-mark');
            assert.equal(await pin.evaluate(el => getComputedStyle(el).color), rows.fresh.muted);
          }
        } else {
          assert.notEqual(rows.waiting.color, rows.kept.color);
          assert.notEqual(rows.fresh.color, rows.nested.color);
        }
        return rows;
      }
      await openRail();
      sample.rail = await inspect(rail);
      await snap('rail');
      if (phone) await press(page.locator('#things-close'));
      await openPopup();
      sample.popup = await inspect(popup);
      await snap('popup');
      await page.keyboard.press('Escape');
      await page.locator(popup).waitFor({ state: 'hidden' });
      release();
      const strip = page.locator('#topic-pins');
      const item = strip.locator('.topic-pin').filter({ hasText: 'Route map' });
      await item.waitFor();
      const check = async (on, act, action) => {
        gate = Promise.withResolvers();
        const [response] = await Promise.all([
          page.waitForResponse(res => new URL(res.url()).pathname === '/api/command' &&
            res.request().postDataJSON()?.kind === 'topic_pin.set'),
          act(),
        ]);
        assert.equal((await response.json()).status, 'committed');
        const data = response.request().postDataJSON();
        assert.equal(data.target.message_id, target);
        assert.deepEqual(data.args, { kind: 'dossier', pinned: on });
        const icon = on && !baseline ? 'pin' : 'dossier-open';
        for (const selector of [rail, popup]) {
          const row = page.locator(selector + ' ' + button(target));
          await row.locator('.open-dossier-mark [data-glyph="' + icon + '"]').waitFor({ state: 'attached' });
          assert.equal((await row.getAttribute('aria-label')).split(', ').includes('pinned'), on && !baseline);
          if (!phone && selector === rail) {
            const width = await row.locator('.open-dossier-mark .glyph').evaluate(el => el.getBoundingClientRect().width);
            assert.equal(width, on && !baseline ? 14 : 0);
          }
        }
        sample.changes.push({ action, icon });
        release();
        await item.waitFor({ state: on ? 'visible' : 'detached' });
      };
      for (let n = 0; n < 2; n++) {
        if (!phone) await item.hover();
        await check(false, () => press(item.locator('.topic-pin-remove')), 'unpin');
        if (variant === 'undo') {
          await check(true, () => press(page.getByRole('button', { name: 'Undo', exact: true }).last()), 'undo');
        } else {
          const stack = page.locator('#messages .reply-stack[data-dossier="' + target + '"]');
          if (phone) {
            const card = stack.locator('.message-card:visible').last();
            if (!await card.evaluate(el => el.classList.contains('lit'))) await card.locator('.message-author').tap();
            await page.locator('.message-bar:visible [data-act=pin]').tap();
          } else {
            const more = stack.getByRole('button', { name: 'More for this dossier', exact: true });
            await more.focus();
            await more.click();
          }
          const whole = page.getByRole('menu', { name: phone ? 'Pin to top' : 'This dossier', exact: true })
            .getByRole('menuitem', { name: 'Whole dossier', exact: true });
          await check(true, () => press(whole), 'pin');
        }
      }
      assert.deepEqual(sample.errors, []);
      console.log(engine, variant, label, 'passed');
    } catch (error) {
      sample.failure = error.stack;
      console.error(label, error.message.slice(0, 550));
      await snap('error').catch(() => {});
    } finally {
      gate?.resolve();
      await context.close();
      fixture.stdin.end();
      sample.exit = await exit;
      sample.stderr = errors();
    }
  }
} finally {
  const version = browser.version();
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify({ source, engine, variant, version, results }, null, 2));
}
assert.ok(results.length && results.every(r => !r.failure && r.exit.code === 0 && !r.stderr), 'inspect report.json');
