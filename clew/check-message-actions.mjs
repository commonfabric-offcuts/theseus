// Functional checks on a disposable loopback board. No timings or speed verdict.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rmdir } from 'node:fs/promises';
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


const csv = Buffer.from('Station,Time\nNorth,8:15\n');
const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function media(id, name, content_type, bytes) {
  return { id, name, content_type, size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}
const table = media('media-table', 'Morning trains.csv', 'text/csv', csv);
const picture = { ...media('media-dot', 'dot.png', 'image/png', dot), inline: true, width: 1, height: 1 };

const old = { ...table, id: 'media-old', name: 'Winter timetable.csv', removal: { kind: 'removed' } };
const missing = { ...table, id: 'media-missing', name: 'Alternate-' + 'northbound-'.repeat(9) + 'schedule.csv' };
const wait = (item, topic = item.topic_id) => ({ topic_id: topic, topic_title: 'Saturday trip', workspace_id: 'w',
  wait: { kind: 'ask', message_id: item.id, ask_id: item.id, author_id: 'maple',
    sent_ms: item.sent_ms, text: item.body, revision: item.revision, can_choose: true, options: ['Yes', 'No'] } });

async function exercise(page, origin, instance, width, engine, { message, mine, words, body, struck, target, tail }, expansion) {
  const truncated = width !== 1440;
  const zip = media('media-zip', 'Tickets.zip', 'application/zip', Buffer.alloc(256));
  const archive = removed => removed ? { ...zip, removal: { kind: 'removed' } } : zip;
  const [pdf] = message.attachments;
  const secondPdf = { ...pdf, id: 'another', name: pdf.name.replace('Saturday', 'Sunday') };
  const phone = width === 390;
  const press = target => phone ? target.tap() : target.click();
  const capture = async (name, surface = page) => {
    if (process.env.CLEW_CAPTURE_DIR) await surface.screenshot({
      path: join(process.env.CLEW_CAPTURE_DIR, engine + '-' + width + '-' + name + '.png'),
    });
  };
  let source, panel = false, concealed = false, fourTopics = false;
  let updates, answered = false, stars = 0;
  let withdrawn = false, refreshGate, pageReads = 0;
  const batches = [], mediaReads = [], pdfReads = [];
  const context = page.context();
  const viewer = await page.evaluate(() => navigator.pdfViewerEnabled);
  const downloads = [];
  context.on('page', tab => tab.on('download', download => downloads.push(download.suggestedFilename())));
  await context.route(origin + '/api/media/read', route => {
    const id = route.request().postDataJSON().media_id;
    mediaReads.push(id);
    const file = id === picture.id ? picture : table;
    return route.fulfill({ body: file === picture ? dot : csv, contentType: file.content_type,
      headers: { 'X-AIM-Media': JSON.stringify({ ...file, instance_id: instance, media_id: file.id }) } });
  });
  const serve = async route => {
    const { name, args } = route.request().postDataJSON();
    const reply = data => route.fulfill({ json: { instance_id: instance, ...data } });
    const changing = route.request().frame().page() === updates;
    if (changing && answered && name === 'changes' &&
        (args.windows ?? [args]).some(window => window.scope.kind === 'topic')) {
      // Ask and star receipts trigger the normal background opening path.
      // Report a changed topic on this synthetic visit only.
      const response = await route.fetch(), json = await response.json();
      for (const window of json.windows ?? [json]) {
        if (window.scope.kind === 'topic' && window.covered_versions) window.covered_versions.topic++;
      }
      return route.fulfill({ response, json });
    }
    if (name === 'topic_opening' && args.topic_id === 'orchard') {
      const response = await route.fetch(), json = await response.json();
      json.feed = expandPositions(json.feed);
      const [first, second] = json.feed.items.sort((a, b) => a.seq - b.seq);
      first.id = message.id;
      source = { ...first, body, revision: 2, edited_ms: first.sent_ms + 6000, struck, author_id: 'maple',
        author_kind: 'agent', reply_to: null, reply_basis: null, preview: false,
        stack_position: { ...first.stack_position, root_id: first.id, name: null },
        attachments: [pdf, table, old, missing, secondPdf, ...(width === 1440 ? [picture] : [])], unavailable_file_ids: [missing.id],
        question: { state: 'waiting', waiting_on: ['reader'], can_answer_by_reply: true,
          choice_rows: [{ actor_id: 'reader', ask_id: first.id, revision: 2, text: body, can_choose: true, options: ['Yes', 'No'] }] } };
      Object.assign(second, { reply_to: first.id, body: 'See you there.', stack_position: source.stack_position });
      json.feed.items = [source, second];
      if (changing) {
        json.commit_seq += Number(answered) + stars;
        const hidden = stars % 2 === 1;
        if (answered) source.question = { state: 'answered', waiting_on: [] };
        source.attachments = [archive(hidden)];
        Object.assign(second, { id: mine, author_id: 'reader', author_kind: 'human', writer_id: null,
          revision: 1, preview: truncated, body: truncated ? words.slice(0, 57) : words, attachments: [archive(hidden)],
          acts: { ...second.acts, starred: hidden, star_revision: stars } });
      }
      const timeline = !changing && route.request().frame().page() !== page;
      if (timeline) {
        const before = { ...second, id: first.id, reply_to: null, seq: first.seq - 1, body: 'Have you checked the weekend timetable?',
          author_id: 'owner', sent_ms: first.sent_ms - 120000 };
        const middle = { ...source, ...target, id: 'm-timeline', reply_to: first.id, attachments: [], question: null };
        const follow = { ...middle, ...tail, id: 'm-follow', seq: first.seq + 1, sent_ms: first.sent_ms + 5000 };
        const mine = { ...middle, id: 'm-mine', author_id: 'reader', author_kind: 'human', writer_id: null,
          body: 'I’ll bring the tickets.', seq: first.seq + 2, sent_ms: first.sent_ms + 60000, struck: null };
        second.sent_ms = first.sent_ms + 120000;
        second.seq = first.seq + 3;
        json.feed.items = [before, middle, follow, mine, second];
      }
      json.feed.dossiers = [{ root_id: first.id, message_cursor: null, reply_total: timeline ? 4 : 1 }];
      json.feed.newest_seq = second.seq;
      return route.fulfill({ response, json });
    }
    if (changing && name === 'source' && args.id === mine) {
      const attachments = [archive(stars % 2)];
      const response = await route.fetch(), json = await response.json();
      assert.equal(json.body, words);
      await expansion?.promise;
      return route.fulfill({ response, json: { ...json, attachments } });
    }
    if (name === 'topic_pins') return reply({ topic_id: 'orchard', pins: source ?
      [{ id: source.id, root_id: source.id, title: 'Saturday trip', kind: 'message',
         sent_ms: source.sent_ms, edited_ms: source.edited_ms },
       { kind: 'file', id: source.id, root_id: source.id, title: pdf.name, attachment_id: pdf.id, attachment: pdf,
         source_ref: { kind: 'message', id: source.id } }] : [] });
    if (name === 'for_you' && panel) return reply(fourTopics ? { count: 0, items: [] } :
      { count: 1, items: [wait(source)] });
    if (name === 'deliveries' && panel) {
      // Several visible messages can still share a detail read with the
      // single expanded waiting card. Only older deliveries need a press.
      const note = (id, topic, seq, revision = 2) => ({
        id: 'delivery-' + id, state: 'pending', recipient_id: 'reader', reasons: ['addressed'],
        topic: { id: topic, title: 'Saturday trip' },
        message: { id, topic_id: topic, author_id: 'maple', sent_ms: source.sent_ms, seq, revision, body: 'Timetable' },
      });
      if (fourTopics) return reply({ items: [1, 2, 3, 4].map(n => note('file-' + n, 'trip-' + n, 5 - n, 1)) });
      if (args.cursor) {
        pageReads++;
        if (pageReads === 1) return reply({ error: { code: 'STALE_CURSOR' } });
        if (args.cursor === 'more') return reply({ items: [note('penultimate', 'next', 2)], next_cursor: 'last' });
        return reply({ items: width === 1280 ? [] : [note('last', 'next', 1)] });
      }
      if (refreshGate) await refreshGate;
      return reply({ items: [note('other', 'next', 5), note('changed', 'next', 4), note('refused', 'blocked', 3)],
        next_cursor: 'more' });
    }
    if (name === 'topic_messages' && args.message_ids) {
      batches.push(args);
      if (args.topic_id.startsWith('trip-')) return reply({ topic_id: args.topic_id,
        items: args.message_ids.map(id => ({ id, topic_id: args.topic_id, revision: 1, attachments: [table] })) });
      if (args.topic_id === 'blocked') return reply({ error: { code: 'FORBIDDEN' } });
      return reply({ topic_id: args.topic_id, items: args.message_ids.map(id => ({
        ...source, id, topic_id: args.topic_id,
        attachments: id !== 'other' ? source.attachments : withdrawn ? [] : concealed ? [archive(true)] : [zip],
        revision: id === 'changed' ? 3 : 2 })) });
    }
    return route.continue();
  };
  // Replay only attention changes on the real live listener, keeping the
  // browser version stamps steady. The panel uses the normal fetch client.
  await page.addInitScript(() => {
    // A real frame between two simulated arrivals can have an older
    // sequence or count. Never reuse it for the next simulated arrival.
    let sequence = 0, addressed = 0;
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          const frame = JSON.parse(event.data);
          if (frame.seq == null || !event.isTrusted) return;
          sequence = Math.max(sequence, frame.seq);
          addressed = Math.max(addressed, frame.attention?.addressed ?? 0);
          window.changeCount = () => this.dispatchEvent(new MessageEvent('message', {
            data: JSON.stringify({ ...frame, seq: ++sequence,
              attention: { ...frame.attention, addressed: ++addressed } }),
          }));
        });
      }
    };
  });
  await page.route(origin + '/api/view', serve);
  await page.goto(origin + '/clew/?topic=orchard');
  const card = page.locator('#messages > .message-card').first();
  await card.waitFor();
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await card.locator('.message-file').count(), 5);
  if (await card.getAttribute('data-fold-lines')) await press(card.locator('.message-words > [data-start]').first());
  if (width === 1440) await card.locator('.message-picture img').waitFor();
  assert(!mediaReads.some(id => id !== picture.id), 'Files fetched on paint');
  assert.equal(batches.length, 0, 'extra message reads at thread opening');
  const print = async target => {
    const before = page.url(), count = context.pages().length;
    downloads.length = 0;
    const writer = page.locator('#reply textarea').first();
    const draft = await writer.inputValue();
    const [tab, response] = await Promise.all([
      context.waitForEvent('page'),
      context.waitForEvent('response', { predicate: res => res.url() === origin + '/api/media/pdf-preview' }),
      press(target),
    ]);
    try {
      assert.equal(response.status(), 200);
      assert.equal(response.headers()['content-type'], 'application/pdf');
      assert.match(response.headers()['content-disposition'], /^inline;/);
      const data = new URLSearchParams(response.request().postData());
      pdfReads.push([data.get('message_id'), data.get('media_id')]);
      assert.deepEqual(pdfReads.at(-1), [source.id, pdf.id]);
      assert.equal(context.pages().length, count + 1);
      assert.equal(page.url(), before);
      assert.equal(await writer.inputValue(), draft);
      if (engine === 'chromium') await tab.waitForURL(origin + '/api/media/pdf-preview', { timeout: 4000 });
      // Playwright WebKit can route inline PDFs to its download delegate,
      // including on Today's identical form POST. Record that distinction.
      if (downloads.includes(pdf.name)) {
        console.log(engine, width, 'inline PDF sent to the browser download handler, viewer enabled:', viewer);
        assert.equal(engine, 'webkit', 'Chromium did not open its PDF viewer');
      }
    } finally { await tab.close(); }
  };
  const verify = async (root, label) => {
    const files = root.locator('.message-file');
    assert.equal(await files.count(), 5);
    assert(await files.evaluateAll(list => list.every(el => getComputedStyle(el).display === 'grid' &&
      el.scrollWidth <= el.clientWidth + 1 && el.querySelector('small').getBoundingClientRect().left >=
        el.querySelector('span').getBoundingClientRect().left - 1)), 'File name and metadata need distinct cells');
    assert((await files.first().innerText()).includes(pdf.name));
    assert.match(await files.first().innerText(), /PDF, [0-9.]+ (KB|bytes|B)/);
    assert((await files.last().innerText()).includes(secondPdf.name));
    assert.match(await files.nth(2).innerText(), /Removed/);
    assert(await files.nth(2).evaluate(el => getComputedStyle(el).color === getComputedStyle(el.querySelector('small')).color));
    assert.equal(await files.first().evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px');
    assert.match(await files.nth(3).innerText(), /Unavailable/);
    assert.equal(await files.nth(3).evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await root.locator('del,ins').count(), 0);
    if (phone) for (const target of await root.locator('.message-edited, .message-file').all()) {
      assert((await target.boundingBox())?.height >= 44, await target.evaluate(el => el.outerHTML));
    }
    // Thread edits show their local edit time. Reader and For you omit it.
    const labelText = label === 'pin' ? await root.locator('.message-edited').textContent()
      : label === 'thread' ? await page.evaluate(({ sent, edited }) => {
        const day = new Date(sent), at = new Date(edited);
        const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        const stamp = day.toDateString() === at.toDateString() ? '' : at.toLocaleDateString('en-US', {
          month: 'short', day: 'numeric', year: day.getFullYear() === at.getFullYear() ? undefined : 'numeric',
        }) + ', ';
        return 'Edited ' + stamp + time;
      }, { sent: source.sent_ms, edited: source.edited_ms }) : 'Edited';
    assert.equal(await root.locator('.message-edited').textContent(), labelText);
    const toggle = root.getByRole('button', { name: labelText + ', show changes', exact: true });
    assert.equal(await toggle.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline');
    if (label === 'pin') {
      assert.match(labelText, /^Edited, first sent .*\d+:\d{2} [AP]M$/);
      assert.equal(await toggle.evaluate(el => getComputedStyle(el).fontSize), '13px');
      assert.equal(await root.locator(':scope > time').count(), 0);
    }
    if (label === 'thread') await toggle.evaluate(el => {
      el.scrollIntoView({ block: 'start' });
      scrollBy(0, -70);
    });
    else await toggle.scrollIntoViewIfNeeded();
    await frames(page);
    await capture(label);
    if (label === 'thread' || label === 'reader') {
      await files.last().evaluate(el => el.scrollIntoView({ block: 'center' }));
      await frames(page);
      await capture(label + '-files');
    }
    await print(files.first());
    await press(toggle);
    const changes = label === 'for-you' ? root.locator('.for-you-changes') : root;
    const verifyMarks = async () => {
      assert.deepEqual(await changes.locator('del').allTextContents(), ['removed: 9:30', 'removed: guide']);
      assert.deepEqual(await changes.locator('ins').allTextContents(), ['added: 8:15', 'added: map']);
      const route = changes.locator('a[href*="a75c6279"]');
      assert.equal(await route.textContent(), 'route');
      const map = changes.locator('a[href="https://example.org/new"]');
      assert.equal(await map.locator('ins').count(), 1);
      assert.equal(await map.evaluate(link => link.previousSibling.textContent), ' ');
      const labels = changes.locator('del .sr-only, ins .sr-only');
      assert.equal(await labels.count(), 4);
      assert(await labels.evaluateAll(nodes => nodes.every(el =>
        getComputedStyle(el).position === 'absolute' && el.getBoundingClientRect().width <= 1)));
    };
    await verifyMarks();
    await frames(page);
    if (label === 'for-you') assert(await root.locator('.for-you-changes').evaluate(el =>
      el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom >= 11.5));
    await capture(label + '-changes');
    await press(root.getByRole('button', { name: labelText + ', hide changes', exact: true }));
    assert.equal(await root.locator('del,ins').count(), 0);
    await press(toggle);
    await verifyMarks();
    await press(root.getByRole('button', { name: labelText + ', hide changes', exact: true }));
    assert.equal(await root.locator('del,ins').count(), 0);
  };
  const draft = page.locator('#reply textarea').first();
  await draft.fill('I have the tickets.');
  await verify(card, 'thread');
  await page.evaluate(() => { window.realOpen = window.open; window.open = () => null; });
  await press(card.locator('.message-file').first());
  assert.match(await card.locator('.message-file').first().innerText(), /Allow pop-ups to open the PDF[.]/);
  await page.evaluate(() => { window.open = window.realOpen; });
  await draft.fill('');
  await draft.press('Escape');
  const downloadFile = async target => {
    const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 6000 }), press(target)]);
    try {
      const [download] = await Promise.all([tab.waitForEvent('download'), press(tab.getByText('Download', { exact: true }))]);
      assert.equal(download.suggestedFilename(), table.name);
      assert.deepEqual(await readFile(await download.path()), csv);
    } finally { await tab.close(); }
    assert.equal(await card.getAttribute('data-fold-lines'), null);
    assert.equal(await page.locator('dialog.room[open]').count(), 0);
  };
  assert.deepEqual(pdfReads, [[source.id, pdf.id]]);
  await downloadFile(card.locator('.message-file').nth(1));
  const top = async () => {
    await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
    await frames(page);
  };
  await top();
  panel = true;
  await press(page.locator('#for-you'));
  const overlay = page.locator('#for-you-dialog');
  const row = id => overlay.locator('[data-message="' + id + '"]');
  await row(source.id).locator('.message-file').first().waitFor();
  await verify(row(source.id), 'for-you');
  await row('other').scrollIntoViewIfNeeded();
  await row('other').locator('button.message-file').waitFor();
  await row('refused').scrollIntoViewIfNeeded();
  await frames(page);
  assert.equal(await row('refused').locator('.message-file').count(), 0);
  assert.equal(await row('changed').locator('.message-file').count(), 0);
  assert(!batches.some(args => args.topic_id === 'orchard'), 'Repeated a loaded row');
  // Same item, same revision and same snippet, different permission.
  concealed = true;
  const refresh = async () => {
    const received = page.waitForResponse(response => response.url() === origin + '/api/view' &&
      response.request().postDataJSON().name === 'deliveries');
    await page.evaluate(() => window.changeCount());
    await received;
    await overlay.locator('.for-you-content:not([aria-busy])').waitFor();
  };
  await refresh();
  await row('other').scrollIntoViewIfNeeded();
  await row('other').locator('span.message-file').filter({ hasText: 'Removed' }).waitFor();
  assert.equal(await row('other').locator('button.message-file').count(), 0);
  // Retrying from fresh cursors must not allow a second press to
  // interrupt the replacement read and strand a withdrawn file.
  const more = overlay.getByRole('button', { name: 'Show older messages', exact: true });
  await press(more);
  const retry = overlay.getByRole('button', { name: 'Couldn’t load older messages. Retry', exact: true });
  await retry.waitFor();
  withdrawn = true;
  let release;
  refreshGate = new Promise(resolve => { release = resolve; });
  try {
    const started = page.waitForRequest(request => request.url() === origin + '/api/view' &&
      request.postDataJSON().name === 'deliveries' && !request.postDataJSON().args.cursor);
    await Promise.all([started, press(retry)]);
    const busy = overlay.getByRole('button', { name: 'Loading…', exact: true });
    await busy.evaluate(button => button.click());
    assert(await busy.isDisabled(), 'Pagination can interrupt the replacement read');
  } finally {
    release();
  }
  await row('other').scrollIntoViewIfNeeded();
  await row('other').locator('.message-file').first().waitFor({ state: 'detached' });
  await row('penultimate').waitFor({ state: 'attached' });
  assert.equal(pageReads, 2);
  await more.focus();
  if (phone) {
    // The reader moves elsewhere before the response arrives.
    await more.evaluate(button => {
      button.click();
      button.closest('dialog').querySelector('#for-you-title').focus();
    });
  } else await page.keyboard.press('Enter');
  await overlay.locator('.for-you-content:not([aria-busy])').waitFor();
  assert(await more.isHidden());
  assert.equal(pageReads, 3);
  const landing = phone ? overlay.locator('#for-you-title') :
    width === 1280 ? overlay.locator('.for-you-close') : row('last').locator('a[href]').first();
  assert(await landing.evaluate(node => document.activeElement === node), 'No focus after the last page');
  await press(overlay.locator('.for-you-close'));
  if (width === 1440) {
    fourTopics = true;
    await press(page.locator('#for-you'));
    const entries = overlay.locator('.for-you-new-row');
    await entries.nth(3).locator('.message-file').waitFor();
    await frames(page);
    await entries.evaluateAll(nodes => {
      window.tripRows = nodes.map(node => ({ node, file: node.querySelector('.message-file'), top: node.getBoundingClientRect().top }));
      window.moved = 0;
      window.keepChecking = true;
      function check() {
        for (const { node, file, top } of window.tripRows) {
          if (!file?.isConnected || Math.abs(node.getBoundingClientRect().top - top) > 1) window.moved++;
        }
        if (window.keepChecking) requestAnimationFrame(check);
      }
      check();
    });
    for (let i = 0; i < 5; i++) {
      await refresh();
      await frames(page);
      assert.equal(await entries.locator('.message-file').count(), 4);
    }
    assert.equal(await page.evaluate(() => { window.keepChecking = false; return window.moved; }), 0);
    const remote = batches.filter(batch => batch.topic_id.startsWith('trip-'));
    assert.equal(new Set(remote.map(batch => batch.topic_id)).size, 4);
    assert(remote.length <= 12);
    console.log(engine, 'five refreshes, four topics, no replacements or movement, reads', remote.length);
    await press(overlay.locator('.for-you-close'));
    fourTopics = false;
  }
  await card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
  await page.keyboard.press('Shift+F10');
  await page.locator('[role=menu] [data-command=reader]').click();
  const room = page.locator('dialog.room[open]');
  await room.locator('.room-side textarea').waitFor();
  await verify(room.locator('.room-message'), 'reader');
  await press(room.locator('.room-back'));
  await top();
  await press(page.locator('[data-pins=large]:visible').first());
  const gallery = page.locator('section.pins-gallery:visible');
  const pinned = gallery.locator('.pin-words');
  await pinned.waitFor();
  await verify(pinned, 'pin');
  await print(gallery.locator('.pins-card').nth(1).locator('.message-file'));
  await press(gallery.locator('.open-feed'));
  await gallery.waitFor({ state: 'hidden' });
  assert.equal(pdfReads.length, 5);
  if (width === 1440) {
    await card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    await page.keyboard.press('x');
    assert(await card.getAttribute('data-fold-lines'));
    assert.equal(await card.locator('.message-file:visible').count(), 0);
    await card.locator('.message-edited').focus();
    await page.keyboard.press('Tab');
    assert(!await page.evaluate(() => document.activeElement.closest('.message-file') != null));
    await card.focus();
    await page.keyboard.press('x');
    await card.locator('.message-file').first().waitFor();
  }
  const preview = await context.newPage();
  const errors = [];
  preview.on('pageerror', error => errors.push(error.message));
  await preview.route(origin + '/api/view', serve);
  await preview.goto(origin + '/clew/?topic=orchard');
  const rows = preview.locator('#messages > .message-card');
  await rows.nth(4).waitFor();
  await preview.evaluate(() => document.fonts.ready);
  await rows.nth(2).scrollIntoViewIfNeeded();
  await frames(preview);
  await capture('timeline', preview);
  assert.deepEqual(errors, []);
  assert.equal(await rows.nth(1).locator('.message-edited').count(), 1, JSON.stringify(await rows.allTextContents()));
  const times = await rows.locator('.message-link').evaluateAll(items => items.map(el => el.getBoundingClientRect().right));
  assert.equal(times.length, 5);
  for (const selector of ['.continued', '.own']) {
    const row = preview.locator('#messages > .message-card' + selector)
      .filter({ has: preview.locator('.message-edited') });
    assert.equal(await row.count(), 1);
    assert(await row.evaluate(el => {
      const middle = sel => { const box = el.querySelector(sel).getBoundingClientRect(); return box.top + box.height / 2; };
      return Math.abs(middle('.message-link') - middle('.message-edited')) < 3;
    }));
  }
  if (!phone) assert(Math.max(...times) - Math.min(...times) < 1, JSON.stringify(times));
  for (const index of [1, 2]) {
    const row = rows.nth(index), edited = row.locator('button.message-edited');
    await press(edited);
    assert.equal(await row.locator('.message-words a.words-link').textContent(), 'station');
    assert.deepEqual(await row.locator('del, ins').allTextContents(), index === 1 ? [] : ['removed: today']);
    await press(edited);
    assert.equal(await row.locator('del, ins').count(), 0);
  }
  // Answer an Ask, then lose and regain access without changing either
  // message revision. Keep the receipt and the unsent Reader reply intact.
  updates = await context.newPage();
  updates.setDefaultTimeout(8000);
  updates.on('pageerror', error => errors.push(error.message));
  await updates.route(origin + '/api/view', serve);
  await updates.route(origin + '/api/command', route => {
    const { kind, operation_id, target, args } = route.request().postDataJSON();
    const confirm = result => route.fulfill({ json: { instance_id: instance, kind, operation_id,
      status: 'committed', recorded: true, result: { message_id: target.message_id, ...result } } });
    if (kind === 'message.choose') {
      answered = true;
      return confirm({ choice: { ordinal: args.ordinal, option: 'Yes', reply_id: 'choice' } });
    }
    if (kind === 'message.star') {
      return confirm({ topic_id: 'orchard', starred: args.starred, star_revision: ++stars });
    }
    return route.continue();
  });
  await updates.goto(origin + '/clew/?topic=orchard');
  await updates.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  const changed = updates.locator('#messages > .message-card');
  const file = changed.first().locator('.message-file');
  const receipt = changed.first().locator('.clew-ask-result');
  const opening = () => updates.waitForResponse(response => response.url() === origin + '/api/view' &&
    response.request().postDataJSON().name === 'topic_opening');
  const reload = opening();
  await press(updates.locator('#thread-asks .clew-ask-choice').first());
  await (await reload).finished();
  await receipt.waitFor({ state: 'attached' });
  await frames(updates);
  assert.equal(await file.evaluate(el => el.tagName), 'BUTTON');
  await changed.nth(1).evaluate(el => { el.tabIndex = -1; el.focus(); });
  await updates.keyboard.press('Shift+F10');
  await updates.locator('[role=menu] [data-command=reader]').click();
  const reader = updates.locator('dialog.room[open]');
  const field = reader.locator('.room-side textarea');
  const readerFile = reader.locator('.room-words .message-file');
  const edit = reader.getByRole('button', { name: 'Edit', exact: true });
  const editor = reader.getByRole('textbox', { name: 'Your message' });
  const writing = 'Keep this reply at ' + width;
  await field.fill(writing);
  if (expansion) await reader.getByText('Loading the complete message…').waitFor();
  else await readerFile.waitFor();
  assert.equal(await changed.nth(1).locator('.message-more').count(), Number(truncated));
  await field.evaluate(el => { window.originalField = el; });
  await receipt.evaluate(el => { window.originalReceipt = el; });
  for (const editing of [false, true]) for (const hidden of [true, false]) {
    if (editing && hidden) {
      await press(edit);
      await editor.waitFor();
      assert.equal(await editor.inputValue(), words);
      await editor.evaluate(el => { window.originalEdit = el; });
    }
    const next = opening();
    await press(reader.locator('.room-star'));
    await (await next).finished();
    const kind = hidden ? 'span' : 'button';
    await changed.nth(1).locator(kind + '.message-file').waitFor({ state: 'attached' });
    await frames(updates);
    if (expansion && stars === 1) {
      expansion.resolve();
      await readerFile.waitFor();
    }
    const verifyFiles = async () => {
      for (const row of [file, readerFile]) {
        assert.equal(await row.evaluate(el => el.localName), kind);
        assert.match(await row.textContent(), /Tickets.zip/);
        if (hidden) assert.match(await row.textContent(), /Removed/);
      }
      assert.equal(await receipt.textContent(), 'You chose Yes');
      assert(await receipt.evaluate(el => window.originalReceipt === el));
      assert(await field.evaluate(el => window.originalField === el));
      assert.equal(await field.inputValue(), writing);
    };
    await verifyFiles();
    if (editing && hidden) {
      assert(await editor.evaluate(el => window.originalEdit === el));
      assert.equal(await editor.inputValue(), words);
      await editor.press('Escape');
      await edit.waitFor();
      await verifyFiles();
    }
    assert.match(await reader.locator('.room-words').textContent(), /Bring a warm coat/);
  }
  await field.fill('');
  await press(reader.locator('.room-back'));
  await reader.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(engine, width, 'four same-revision refreshes kept the receipt and Reader draft');
  console.log(engine, width, 'thread, For you, Reader and files', JSON.stringify(batches));
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'details-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-message-actions.py', import.meta.url)), fixture, directory, checkout],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance, ...sample } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const [width,height] of [[1440,900],[1280,800],[390,844]]) {
      const context = await browser.newContext({viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390});
      const page = await context.newPage();
      // On the phone, deliver the old full-text response after the first removal.
      const expansion = width === 390 ? Promise.withResolvers() : null;
      try {
        const errors = [];
        page.setDefaultTimeout(10000);
        page.on('pageerror', error => errors.push(error.message));
        await exercise(page, origin, instance, width, engine.name(), sample, expansion);
        assert.deepEqual(errors, []);
      } finally {
        // The timeline and Reader tabs can still be fetching a refresh.
        expansion?.resolve();
        await Promise.all(context.pages().map(tab => tab.unrouteAll({ behavior: 'wait' })));
        await context.unrouteAll({ behavior: 'wait' });
        await context.close();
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
