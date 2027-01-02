// Functional checks on a disposable loopback board. No timings or speed verdict.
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

async function exercise(engine, browser, width) {
  const dir = await mkdtemp(join(scratch, 'live-pins-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-live-pins.py', import.meta.url)),
    fixture, checkout, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(7000);
  const find = css => page.locator(css), gallery = find('#pins-gallery');
  const rows = find('#pins-list .pin-row'), cards = gallery.locator('.pins-card');
  const pick = el => phone ? el.tap() : el.click();
  const label = n => 'Water for row ' + n;
  const ready = el => el.waitFor({ state: 'attached' });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const capture = async name => {
    if (!process.env.CLEW_PICTURES || phone) return;
    await frame();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, engine.name() + '-' + name + '.png') });
  };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const edit = async (action = 'edit') => {
    host.stdin.write(action + '\n');
    return JSON.parse((await lines.next()).value);
  };
  const metrics = () => page.evaluate(() => window.probe);
  try {
    const { origin, instance, mid } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    await page.addInitScript(() => {
      const send = window.fetch;
      const probe = window.probe = { reads: 0, bodies: [], windows: 0, hits: 0, together: 0, openings: 0 };
      window.fetch = async function(url, init) {
        if (!String(url).endsWith('/api/view')) return send.call(this, url, init);
        const { name, args } = JSON.parse(init.body);
        if (name === 'topic_pins') {
          probe.reads++;
          if (window.rejectFirst && args.topic_id === 'trail') {
            window.rejectFirst = false;
            await new Promise(resolve => { window.rejectOld = resolve; });
            return Response.json({ recorded: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
          }
          if (window.failSummary) {
            const status = window.failSummary;
            window.failSummary = false;
            const code = status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE';
            return Response.json({ recorded: false, error: { code } }, { status });
          }
          if (window.holdSummary) await new Promise(resolve => { window.resumeSummary = resolve; });
        }
        if (name === 'topic_opening') probe.openings++;
        if (name === 'topic_messages' && args.window_snapshot && args.message_ids)
          probe.bodies.push(...args.message_ids);
        if (name === 'changes' && window.changeGate) await window.changeGate;
        const response = await send.call(this, url, init);
        const selected = args?.message_ids?.includes(window.fileMessage);
        if (name === 'topic_messages' && args.window_snapshot && (selected || args.dossier_id)) {
          if (selected && window.holdBody) {
            window.holdBody = false;
            await new Promise(resolve => { window.resumeBody = resolve; });
          }
          // A file can be removed without editing its message. Project the
          // two PDF states on the disposable board's real message response.
          if (window.removed != null) {
            const data = await response.json();
            const target = args.dossier_id ? data.items.find(item => item.body === 'We have a new bridge') : data.items[0];
            if (target) target.attachments = [1, 2].map(n => ({
              id: 'map-' + n, name: 'Map ' + n + '.pdf', content_type: 'application/pdf', size_bytes: 1536,
              ...(n <= window.removed && { removal: { at_ms: 1234, by: 'owner' } }),
            }));
            return Response.json(data);
          }
        }
        if (name === 'changes' && (args.windows || [args]).some(w => w.pin_topic === 'orchard' || w.pin_topic === 'trail')) {
          probe.windows++;
          const data = await response.clone().json();
          const items = (data.windows || [data]).flatMap(w => w.items || []);
          if (items.some(item => item.pin_hit)) {
            probe.hits++;
            if (items.some(item => item.resource_kind === 'topic')) probe.together++;
          }
        }
        return response;
      };
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await ready(find('#reply[data-journal=ready]'));
    await ready(rows.nth(4));
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(id => window[Symbol.for('theseus.topicWorkingSet')]().loaded.includes(id), mid), false);
    const railEdit = async () => {
      await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#pins-list .pin-row')];
        rows[1].focus({ preventScroll: true });
        window.rail = { rows, stamps: rows.map(row => row.lastChild), scroll: rows[1].parentNode.scrollTop };
      });
      await capture('side-before');
      const version = await edit();
      await ready(rows.nth(2).filter({ hasText: label(version) }));
      await capture('side-after');
      assert(await page.evaluate(() => {
        const { rows, stamps, scroll } = window.rail;
        return document.activeElement === rows[1] && rows[1].parentNode.scrollTop === scroll &&
          rows.every((row, i) => row.isConnected && (i === 2 || row.lastChild === stamps[i])) &&
          rows[2].lastChild.dateTime !== stamps[2].dateTime;
      }));
      assert((await metrics()).hits > 0);
    };
    if (!phone) await railEdit();
    const open = () => pick(find('#open-pins'));
    const third = cards.nth(2);
    const checkCard = async (version, card = third) => {
      await ready(card.locator('.pins-piece-name').filter({ hasText: label(version) }));
      await ready(card.getByRole('cell', { name: String(version * 10), exact: true }));
    };
    await open();
    await cards.nth(4).waitFor({ state: 'attached' });
    await checkCard(phone ? 1 : 2);
    const add = gallery.getByRole('button', { name: 'Add', exact: true });
    await pick(add);
    await gallery.locator('.pins-picker button:focus').waitFor();
    await page.keyboard.press('Tab');
    await cards.nth(1).locator('button.pins-piece-name').focus();
    await gallery.evaluate(el => { el.scrollTop = Math.max(45, el.querySelector('.pins-card').offsetTop - 305); });
    await frame();
    await page.evaluate(() => {
      const host = document.querySelector('#pins-gallery');
      const cards = [...host.querySelectorAll('.pins-card')];
      const picker = host.querySelector('.pins-picker');
      picker.scrollTop = 40;
      window.before = { host, top: host.scrollTop, cards, names: cards.map(c => c.querySelector('button')),
        bodies: cards.map(c => c.querySelector('.pins-details').firstChild), choice: picker.firstChild, y: picker.scrollTop };
    });
    const stable = async () => {
      await frame();
      assert(await page.evaluate(() => {
        const { host, cards, top, names, bodies, choice, y } = window.before;
        return top > 0 && top === host.scrollTop && names[1] === document.activeElement &&
          cards.every((c, i) => c.isConnected && c.querySelector('button') === names[i] &&
            (i === 2 || !bodies[i] || bodies[i].isConnected)) &&
          choice.isConnected && !choice.parentNode.hidden && choice.parentNode.scrollTop === y;
      }));
    };
    await stable();
    await capture('page-before');
    const before = await metrics();
    const version = await edit();
    await checkCard(version);
    await stable();
    await capture('page-after');
    const after = await metrics();
    assert.equal(after.reads, before.reads + 1);
    assert.deepEqual(after.bodies.slice(before.bodies.length), [mid]);
    assert(after.hits > before.hits);
    const grouped = async action => {
      const start = await metrics();
      await page.evaluate(() => { window.changeGate = new Promise(resolve => { window.releaseChanges = resolve; }); });
      const changed = await edit(action);
      await page.evaluate(() => { window.changeGate = null; window.releaseChanges(); });
      await checkCard(changed);
      await frame();
      const end = await metrics();
      assert.equal(end.reads, start.reads + 1);
      if (action === 'reload') {
        assert(end.openings > start.openings);
        assert(end.together > start.together);
      }
      await stable();
      return changed;
    };
    await grouped('reload');
    const confirmed = await grouped('burst');
    const beforeFailure = await metrics();
    // A temporary failure preserves the last good body, picker and focus.
    await page.evaluate(() => { window.failSummary = 500; });
    await edit();
    await page.waitForFunction(n => window.probe.reads > n, beforeFailure.reads);
    await stable();
    await checkCard(confirmed);
    await pick(gallery.locator('.open-feed'));
    await gallery.waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.holdSummary = true; });
    await open();
    await page.waitForFunction(() => window.resumeSummary != null);
    assert.equal(await gallery.getByText('Opening…').count(), 0);
    await checkCard(confirmed);
    await page.evaluate(() => { window.holdSummary = false; window.resumeSummary(); });
    await checkCard(confirmed + 1);
    // Pin four is being read. A table just above it gains five rows,
    // then shrinks again. The pixels on screen matter more than scrollTop.
    await cards.nth(4).scrollIntoViewIfNeeded();
    await ready(cards.nth(4).filter({ hasText: 'More fence supplies' }));
    const fourth = cards.nth(3).locator('.pins-piece-name');
    await fourth.focus();
    await frame();
    await fourth.evaluate(button => {
      const host = button.closest('#pins-gallery');
      host.scrollTop += button.getBoundingClientRect().top - 165;
    });
    await frame();
    const position = () => fourth.evaluate(button => {
      if (button !== document.activeElement) throw Error('Lost focus on the fourth pin.');
      return button.getBoundingClientRect().top;
    });
    const y = await position();
    await capture('height-before');
    for (const action of ['grow', 'edit']) {
      await checkCard(await edit(action));
      await frame();
      assert(Math.abs(await position() - y) < 1, 'A table edit moved the next visible pin.');
      if (action === 'grow') await capture('height-after');
    }
    // Collapse between the confirmed summary and the delayed body.
    const heading = third.locator('.pins-piece-name');
    await heading.scrollIntoViewIfNeeded();
    await page.evaluate(id => { window.fileMessage = id; window.holdBody = true; }, mid);
    const delayed = await edit();
    await page.waitForFunction(() => window.resumeBody != null);
    await checkCard(delayed - 1);
    await pick(heading);
    assert.equal(await heading.getAttribute('aria-expanded'), 'false');
    assert.equal(await heading.textContent(), label(delayed));
    const stamp = locator => locator.locator('time').first().getAttribute('datetime');
    assert.equal(await stamp(third), await stamp(rows.nth(2)));
    await page.evaluate(() => { window.resumeBody(); window.removed = 0; });
    await pick(heading);
    await checkCard(delayed);
    const file = n => third.locator('.message-file').filter({ hasText: 'Map ' + n });
    await ready(file(2));
    const original = await file(2).elementHandle();
    const beforeReload = await metrics();
    await edit('arrival');
    await page.waitForFunction(n => window.probe.bodies.length > n, beforeReload.bodies.length);
    await frame();
    assert(await original.evaluate(node => node.isConnected));
    assert.deepEqual((await metrics()).bodies.slice(beforeReload.bodies.length), [mid]);
    await page.evaluate(() => { window.removed = 1; });
    await edit('arrival');
    await ready(file(1).filter({ hasText: 'Removed' }));
    assert.equal(await third.locator('button.message-file').count(), 1);
    await pick(gallery.locator('.open-feed'));
    await gallery.waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.removed = 2; });
    await open();
    await ready(file(2).filter({ hasText: 'Removed' }));
    assert.equal(await third.locator('button.message-file').count(), 0);
    await checkCard(delayed);
    await pick(cards.first().getByText('Unpin', { exact: true }));
    await ready(find('#open-pins').filter({ hasText: 'Pinned 4' }));
    assert.equal(await cards.count(), 4);
    assert.equal(await rows.count(), 4);
    if (!phone) {
      await pick(cards.nth(1).getByText('Keep beside the chat'));
      const side = find('.pins-beside .pins-card');
      await side.locator('table').waitFor();
      await side.locator('.pins-piece-name').focus();
      await checkCard(await edit(), side);
      assert(await side.locator('.pins-piece-name').evaluate(node => document.activeElement === node));
      await pick(find('.pins-switches').getByText('Seed orders'));
      await side.locator('.pin-words').waitFor();
    }
    await edit('retract');
    await ready(rows.first().filter({ hasText: 'Retracted message' }));
    assert.equal(await find('.pins-card').filter({ hasText: 'Seed orders' }).count(), 0);
    if (!phone) assert(await find('.pins-beside').isHidden());
    const result = await metrics();
    // The cover and the dossier share a root. Their bodies change without
    // the summary title changing. Notebook edits also keep their titles.
    await page.evaluate(() => { window.removed = 0; });
    await edit('prepare');
    await page.evaluate(() => { window.rejectFirst = true; });
    if (phone) await pick(find('.clew-phone-nav:visible [aria-controls=topic-panel]'));
    await pick(find('#outline a[data-topic-id=trail]'));
    await page.waitForFunction(() => window.rejectOld != null);
    assert(await find('#open-pins').isHidden());
    // The first count is still unknown. A newer answer opens the entry,
    // and a subsequent error from the older read must leave it open.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('clew:pins', { detail: 'trail' })));
    await open();
    await ready(cards.nth(5));
    await page.evaluate(() => window.rejectOld());
    await frame();
    assert(await gallery.isVisible());
    for (const [index, action, old, updated] of [
      [0, 'cover', 'Waiting for materials', 'Materials have arrived'],
      [1, 'reply', 'Trail repairs', 'We have a new bridge'],
      [2, 'topic', 'Original topic route', 'Revised topic route'],
      [3, 'workspace', 'Original workspace route', 'Revised workspace route'],
      [4, 'wiki', 'No facts yet.', 'Send the map'],
    ]) {
      const card = cards.nth(index);
      await card.scrollIntoViewIfNeeded();
      await ready(card.locator('.pins-details').filter({ hasText: old }));
      const button = await card.locator('.pins-piece-name').elementHandle();
      await edit(action);
      await ready(card.locator('.pins-details').filter({ hasText: updated }));
      assert(await button.evaluate(node => node.isConnected));
    }
    // The same no-event reopen must check files on a reply inside a
    // pinned thread, without waiting for a change to the root message.
    const thread = cards.nth(1);
    await ready(thread.locator('button.message-file').filter({ hasText: 'Map 2' }));
    await pick(gallery.locator('.open-feed'));
    await gallery.waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.removed = 2; });
    await open();
    await ready(thread.locator('.message-file').filter({ hasText: 'Map 2' }).filter({ hasText: 'Removed' }));
    assert.equal(await thread.locator('button.message-file').count(), 0);
    const lone = cards.nth(5);
    await lone.scrollIntoViewIfNeeded();
    await ready(lone.locator('.pins-details').filter({ hasText: 'Original sign' }));
    await edit('retire');
    await ready(lone.locator('.pins-details').filter({ hasText: 'no longer readable' }));
    assert.equal(await cards.filter({ hasText: 'Original sign' }).count(), 0);
    await edit('delete');
    await cards.nth(5).waitFor({ state: 'detached' });
    assert.equal(await cards.filter({ hasText: 'Revised topic route' }).count(), 0);
    await edit('restore');
    await ready(cards.nth(5));
    await cards.nth(2).scrollIntoViewIfNeeded();
    await ready(cards.nth(2).filter({ hasText: 'Revised topic route' }));
    // A current refusal must instead retire the cached gallery, rail and
    // marks together. Only another good answer can bring the cards back.
    await page.evaluate(() => {
      window.failSummary = 403;
      window.dispatchEvent(new CustomEvent('clew:pins', { detail: 'trail' }));
    });
    await cards.first().waitFor({ state: 'detached' });
    assert.equal(await rows.count(), 0);
    assert.equal(await find('.thread-pin').count(), 0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('clew:pins', { detail: 'trail' })));
    await ready(cards.nth(5));
    assert.equal(await rows.count(), 6);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: engine.name(), width, version: browser.version(), ...result, more: await metrics() }));
  } catch (error) {
    console.error({ errors, probe: await metrics(), status: await find('#reader-status').textContent() });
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
    for (const width of [1280, 390]) await exercise(engine, browser, width);
  } finally { await browser.close(); }
}
