// Functional checks on a disposable loopback board. No timings or speed verdict.
import { expandPositions } from '../web/dossier-positions.mjs';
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

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const id = n => 'm-' + n.toString(16).padStart(32, '0');
const row = (page, n) => page.locator('.message-card[data-id="' + id(n) + '"]');
const line = (page, n) => row(page, n).locator('.message-words').evaluate(el => el.getBoundingClientRect().top);
const picture = async (page, name) => {
  if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
    page.context().browser().browserType().name() + '-' + name + '.png') });
};

// Shape only the opening and backward pages on this disposable origin.
// Keep the real last reply ID so the writer still opens against Core.
function records(feed, count, fresh, target) {
  const first = feed.items[0], start = new Date().setHours(9, 0, 0, 0);
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return { ...first, id: n === count ? target : id(n), seq: count === 100 ? n * 3 : n,
      stack_position: { ...first.stack_position, root_id: id(1), member_count: undefined },
      author_id: 'worker', author_kind: 'agent', reply_to: i ? id(1) : null,
      body: 'Field note ' + n + '.\n\nKeep this second paragraph.', sent_ms: start + n * 1000,
      unread: n > count - fresh, preview: false, reply_basis: null, question: null, acts: {} };
  });
}
function opening(feed, items, preview) {
  feed.items = preview ? [items[0], ...items.slice(-preview, -preview + 6), ...items.slice(-2)] : items;
  feed.dossiers = [{ root_id: id(1), reply_total: items.length - 1,
    message_cursor: preview ? items.at(-2).seq : null }];
  feed.newest_seq = items.at(-1).seq;
}
async function ready(page, origin) {
  await page.goto(origin + '/clew/?topic=orchard');
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

// Orchard omits three replies but normally supplies their count. Exercise
// both that gap and the transition from an unknown count to the same gap.
async function checkSpacing(browser, origin, width, delayed) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
  const started = Promise.withResolvers(), count = Promise.withResolvers();
  const gap = page.locator('.message-card:first-child + .history-gap');
  const reads = [];
  page.setDefaultTimeout(6000);
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (args.topic_id !== 'orchard') return route.continue();
      if (delayed && name === 'topic_opening') {
        const response = await route.fetch(), json = await response.json();
        const feed = json.feed = expandPositions(json.feed);
        const newest = feed.items.reduce((a, b) => a.seq > b.seq ? a : b);
        const root = newest.stack_position.root_id;
        delete feed.dossiers.find(row => row.root_id === root).reply_total;
        delete feed.items.find(row => row.id === root).stack_position.member_count;
        return route.fulfill({ response, json });
      }
      if (name === 'topic_messages' && args.exchange_layout) {
        reads.push(args.dossier_id);
        started.resolve();
        await count.promise;
      }
      await route.continue();
    });
    await ready(page, origin);
    if (delayed) {
      const fold = page.locator('.message-card:first-child + .stack-run');
      await fold.waitFor();
      assert.equal(await fold.locator('strong').innerText(), 'Earlier messages');
      await Promise.race([started.promise, once(AbortSignal.timeout(6000), 'abort')]);
      assert.deepEqual(reads, [await page.locator('.message-card:first-child').getAttribute('data-id')]);
    } else {
      await gap.waitFor();
      assert.equal(await gap.innerText(), 'Load more messages');
      assert.deepEqual(reads, []);
    }
    // Sample every paint, including the frame before ResizeObserver
    // could compensate for an incorrectly removed row.
    await page.evaluate(() => {
      const positions = [];
      function sample() {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        positions.push([box('.message-card').top, box('.message-words').top, box('#reply').top,
          box('.message-day').top - box('#thread-people').bottom, box('#reading-adjust').height]);
        requestAnimationFrame(sample);
      }
      window.positions = positions;
      sample();
    });
    count.resolve();
    await gap.waitFor();
    await frames(page);
    assert.equal(await gap.innerText(), 'Load more messages');
    assert.equal(reads.length, delayed ? 1 : 0);
    const [first, ...later] = await page.evaluate(() => window.positions);
    assert.deepEqual(first.slice(3), [22, 0]);
    assert(later.length >= 2);
    for (const position of later) assert.deepEqual(position, first);
    await picture(page, (delayed ? 'spacing-delayed-' : 'spacing-') + width);
    return { width, delayed, countReads: reads.length, frames: later.length + 1, spacing: first[3], shift: 0 };
  } finally {
    count.resolve();
    await page.close();
  }
}

// Hold the automatic page through the first key. A browser can scroll
// the field back on the next key, so sample every frame in between.
async function delayedPage(page, first, release, writing) {
  const field = page.locator('#reply textarea');
  if (writing) {
    await field.click();
    assert.equal(await field.inputValue(), '');
    await page.keyboard.type('x');
    assert.equal(await field.inputValue(), 'x');
  } else {
    await row(page, first).evaluate(el => el.scrollIntoView({ block: 'start' }));
  }
  await frames(page);
  const subject = writing ? field : row(page, first).locator('.message-words');
  await subject.evaluate((node, writing) => {
    const samples = window.samples = [];
    function sample() {
      const { top, bottom } = node.getBoundingClientRect();
      samples.push({ top, visible: node.isConnected && bottom > 0 && top < innerHeight,
        focused: document.activeElement === node, value: writing && node.value });
      requestAnimationFrame(sample);
    }
    sample();
  }, writing);
  await page.waitForTimeout(500);
  assert.equal(await row(page, 93).count(), 0);
  release.resolve();
  await row(page, 93).waitFor();
  await frames(page);
  const samples = await page.evaluate(() => window.samples);
  const shift = Math.max(...samples.map(s => Math.abs(s.top - samples[0].top)));
  assert.equal(shift, 0, JSON.stringify([samples[0], samples.at(-1), shift]));
  assert(samples.every(s => s.visible && (!writing || (s.focused && s.value === 'x'))));
  if (writing) {
    await page.keyboard.type('y');
    await frames(page);
    assert.equal(await field.inputValue(), 'xy');
    assert.equal((await field.boundingBox()).y, samples[0].top);
  }
  return { writing, shift, frames: samples.length };
}

async function checkPreview(browser, origin, fresh, mode, arrive, width = 390) {
  const refuse = mode === 'refuse';
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
  page.setDefaultTimeout(6000);
  const release = Promise.withResolvers(), started = Promise.withResolvers(), errors = [], reads = [];
  const gaps = page.locator('.history-gap:visible'), fold = page.locator('.stack-run strong');
  const first = 101 - fresh;
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window[Symbol.for('theseus.dossierMilestone')] = (topic, name) => {
      if (topic === 'orchard' && name === 'first_card') window.sawFirst = true;
    };
  });
  const divider = page.locator('#messages .new-line span');
  let items, meta, target, updated = false;
  async function finishHeld() {
    const late = page.waitForResponse(r => r.url() === origin + '/api/view' &&
      r.request().postDataJSON().args.cursor === 297);
    release.resolve();
    await (await late).finished();
    await frames(page);
  }
  async function checkStopped() {
    const before = reads.length;
    updated = true;
    await arrive();
    await row(page, first).filter({ hasText: 'Updated note' }).waitFor({ state: 'attached' });
    await frames(page);
    await frames(page);
    assert.equal(reads.length, before);
  }
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (args.topic_id !== 'orchard') return route.continue();
      if (name === 'topic_opening') {
        const response = await route.fetch(), json = await response.json();
        const feed = json.feed = expandPositions(json.feed);
        const newest = feed.items.reduce((a, b) => a.seq > b.seq ? a : b);
        target ??= newest.id;
        items = records(feed, 100, fresh, target);
        const arrived = updated && mode === 'arrival';
        if (arrived) items.push({ ...items.at(-1), id: newest.id, seq: 303, body: 'Arrival' });
        if (updated && (refuse || mode === 'supersede')) {
          Object.assign(items[first - 1], { body: 'Updated note', revision: 2 });
        }
        opening(feed, items, arrived ? fresh + 1 : fresh);
        // Even when every visible flag clears, six omitted replies are new.
        if (updated && mode === 'receipt') for (const item of feed.items) item.unread = false;
        if (mode === 'total') feed.dossiers[0].unread = fresh;
        meta = { instance_id: feed.instance_id, membership_revision: feed.membership_revision,
          relevant_versions: feed.relevant_versions, commit_seq: json.commit_seq };
        return route.fulfill({ response, json });
      }
      if (name !== 'topic_messages') return route.continue();
      if (args.message_ids) return route.fulfill({ json: { ...meta, next_cursor: null,
        items: items.filter(item => args.message_ids.includes(item.id)) } });
      if (!args.dossier_id) return route.continue();
      const older = items.slice(1).filter(item => item.seq < args.cursor), batch = older.slice(-args.limit);
      const json = { ...meta, items: batch, next_cursor: older.length > batch.length ? batch[0].seq : null };
      reads.push([args.dossier_id, args.cursor, args.limit, await page.evaluate(() => window.sawFirst)]);
      // A draft save can restart the fill. Gate its replacement too.
      if (reads.length === 1 || mode === 'typing') {
        started.resolve();
        await release.promise;
        if (refuse) return route.fulfill({ status: 400, json: {
          error: { code: 'VIEW_TOO_LARGE', message: 'This page did not fit.' } } });
      }
      return route.fulfill({ json });
    });
    await ready(page, origin);
    await Promise.race([started.promise, once(AbortSignal.timeout(6000), 'abort')]);
    assert.deepEqual(reads, [[id(1), 297, 40, true]]);
    assert.equal(await gaps.count(), 0);
    assert.equal(await fold.textContent(), 'Earlier messages');
    if (mode === 'typing' || mode === 'reading') {
      const result = await delayedPage(page, first, release, mode === 'typing');
      assert.deepEqual(errors, []);
      assert(reads.every(([, cursor]) => cursor === 297));
      return { width, reads: reads.length, ...result };
    }
    if (mode === 'arrival' || mode === 'receipt') {
      // A real board event replaces the opening. The new read must
      // complete before we release the old response, even at the same cursor.
      updated = true;
      await arrive();
      const arrival = mode === 'arrival';
      await row(page, 93).waitFor({ state: 'attached' });
      assert.deepEqual(reads[1], [id(1), arrival ? 300 : 297, 40, true]);
      await finishHeld();
      assert.equal(await gaps.count(), 0);
      assert.equal(await row(page, 59).count(), arrival ? 0 : 1);
      // Receipts keep the original 14. A later reply adds to that count
      // without moving the divider.
      assert.equal(await divider.textContent(), arrival ? '15 new' : '14 new');
      assert.equal(items.filter(item => item.unread).length, arrival ? 15 : 6);
      assert.equal(await page.locator('.message-card.unread').count(), arrival ? 15 : 14);
      assert.equal(reads.length, 2);
      assert.deepEqual(errors, []);
      return { mode, cursors: reads.map(row => row[1]), gaps: 0, label: await divider.textContent() };
    }
    assert.equal(await divider.textContent(), mode === 'total' ? '60 new' : '8+ new');
    if (mode === 'supersede') {
      // The foreground request must finish while the optional read is
      // still held. Its later response cannot insert cards in this view.
      await fold.click();
      await row(page, 47).waitFor({ state: 'attached' });
      assert.deepEqual(reads[1], [id(1), 261, 40, true]);
      await finishHeld();
      assert.equal(await row(page, 93).count(), 0);
      assert.equal(await gaps.count(), 7);
      assert.equal(reads.length, 2);
      await checkStopped();
      assert.deepEqual(errors, []);
      return { fresh, superseded: true, reads: reads.length, staleCards: 0 };
    }
    await row(page, first).evaluate(el => el.scrollIntoView({ block: 'start' }));
    await frames(page);
    const before = await line(page, first);
    release.resolve();
    if (refuse) {
      await gaps.nth(5).waitFor();
      assert.equal(await gaps.count(), 6);
      assert.equal(await fold.textContent(), 'Earlier messages');
      await picture(page, 'refused');
      await checkStopped();
      await gaps.last().click();
    }
    await row(page, 59).waitFor({ state: 'attached' });
    await frames(page);
    assert.equal(reads.length, refuse ? 2 : 1);
    if (!refuse) assert.equal(await line(page, first), before);
    const count = await gaps.count();
    assert.equal(count, fresh === 60 ? 1 : 0);
    if (fresh === 60) {
      assert.equal(await divider.textContent(), mode === 'total' ? '60 new' : '48+ new');
      assert.equal(await fold.textContent(), 'Earlier messages');
      assert.equal(await gaps.first().getAttribute('data-after'), id(46));
      await picture(page, mode === 'total' ? '60-total' : '60-new');
      await gaps.first().click();
      await row(page, 47).waitFor();
      await frames(page);
      assert.equal(reads.length, 2);
      assert.equal(await gaps.count(), 0);
    }
    assert.equal(await page.locator('.message-card.unread:visible').count(), fresh);
    assert.equal(await divider.textContent(), fresh + ' new');
    const exposed = await page.locator('.message-card:visible:not(.unread)').count();
    assert(exposed >= 3);
    assert.equal(await fold.textContent(), (100 - fresh - exposed) + ' earlier messages');
    if (fresh === 14 && !refuse) await picture(page, '14-new');
    assert.deepEqual(errors, []);
    return { fresh, mode, reads: reads.length, remainingAfterFill: count, shift: refuse ? undefined : 0 };
  } finally {
    release.resolve();
    await page.close();
  }
}

// A send goes through the real editor and command endpoint. For the read
// transition, use a board event to deliver a new opening with eight flags
// cleared, independently of the forthcoming read-tracking component.
async function checkUpdate(browser, origin, arrive, send) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1800 } });
  page.setDefaultTimeout(7000);
  const errors = [], size = send ? 6 : 10;
  page.on('pageerror', error => errors.push(error.message));
  let changed = false, target;
  const note = 'The green post is ready.';
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
      const response = await route.fetch(), json = await response.json();
      const feed = json.feed = expandPositions(json.feed);
      const newest = feed.items.reduce((a, b) => a.seq > b.seq ? a : b);
      target ??= newest.id;
      const items = records(feed, size, !send && !changed ? 8 : 0, target);
      // Two hidden lines justify an automatic fold after scrolling away.
      if (!send) items[7].body += '\nKeep this third line too.';
      if (send && newest.id !== target && newest.body === note) {
        items.push({ ...newest, seq: 7, reply_to: target, sent_ms: items.at(-1).sent_ms + 1000,
          stack_position: { ...newest.stack_position, root_id: id(1) } });
      }
      if (!send && changed) items[0].body = 'Read receipt confirmed.';
      opening(feed, items);
      return route.fulfill({ response, json });
    });
    await ready(page, origin);
    assert.equal(await page.locator('.message-card:visible').count(), size);
    assert.equal(await page.locator('.message-card.unread').count(), send ? 0 : 8);
    const top = await line(page, 1);
    if (send) {
      const sent = page.waitForResponse(response => response.url() === origin + '/api/command' &&
        response.request().postDataJSON().kind === 'message.send');
      await page.locator('#reply textarea').fill(note);
      await page.locator('[data-send]').click();
      assert.equal((await (await sent).json()).status, 'committed');
      await page.locator('.message-card.own').filter({ hasText: note }).waitFor();
      await page.locator('#reply textarea').press('Escape');
    } else {
      changed = true;
      await arrive();
      await row(page, 1).filter({ hasText: 'Read receipt confirmed.' }).waitFor();
      // A read now updates the rail immediately but keeps New stable until the next visit.
      assert.equal(await page.locator('#messages .new-line span').innerText(), '8 new');
    }
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(350);
    assert.equal(await page.locator('.message-card:visible').count(), send ? 7 : 10);
    assert.equal(await line(page, 1), top);
    if (!send) assert.equal(await row(page, 8).getAttribute('data-fold-lines'), null);
    await picture(page, send ? 'sent-seventh' : 'read-eight');
    await page.setViewportSize({ width: 1440, height: 195 });
    const last = page.locator('.message-card').last();
    await last.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await frames(page);
    const bottom = await last.locator('.message-words').evaluate(node => node.getBoundingClientRect().top);
    assert(await row(page, 1).isVisible());
    await page.locator('button.stack-run').waitFor();
    await frames(page);
    assert.equal(await page.locator('.stack-run strong').textContent(), (send ? 4 : 7) + ' earlier messages');
    assert.equal(await last.locator('.message-words').evaluate(node => node.getBoundingClientRect().top), bottom);
    if (!send) assert.equal(await row(page, 8).getAttribute('data-fold-lines'), 'intro');
    assert.deepEqual(errors, []);
    return { send, inView: send ? 7 : 10, foldedAfterScroll: send ? 4 : 7, shift: 0 };
  } catch (error) {
    console.error({ send, errors }, (await page.locator('body').innerText()).slice(-360));
    throw error;
  } finally {
    await page.close();
  }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'unread-'));
  const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const arrive = async () => {
      host.stdin.write('orchard\n');
      return JSON.parse((await lines.next()).value);
    };
    for (const width of [1440, 1280, 390]) {
      for (const delayed of [false, true]) {
        console.log(engine.name(), JSON.stringify(await checkSpacing(browser, origin, width, delayed)));
      }
    }
    for (const send of [false, true]) {
      console.log(engine.name(), JSON.stringify(await checkUpdate(browser, origin, arrive, send)));
    }
    for (const [fresh, mode] of [[14, 'arrival'], [14, 'receipt'], [14], [60], [60, 'total'], [14, 'refuse'], [14, 'supersede']]) {
      console.log(engine.name(), JSON.stringify(await checkPreview(browser, origin, fresh, mode, arrive)));
    }
    for (const width of [1440, 390]) {
      // Give each width a fresh reply target. Drafts survive a page close.
      await arrive();
      for (const mode of ['reading', 'typing']) {
        console.log(engine.name(), JSON.stringify(await checkPreview(browser, origin, 60, mode, arrive, width)));
      }
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
