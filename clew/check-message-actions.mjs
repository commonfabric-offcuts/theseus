// Functional checks on a disposable loopback board. No timings or speed verdict.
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
const body = 'The first train leaves at 8:15. Shall we meet at the station?';
const struck = { cuts: [{ at: body.indexOf('8:15'), words: '9:30' }],
  added: [{ start: body.indexOf('8:15'), end: body.indexOf('8:15') + 4 }], revision: 1 };
const wait = (item, topic = item.topic_id) => ({ topic_id: topic, topic_title: 'Saturday trip', workspace_id: 'orchards',
  wait: { kind: 'ask', message_id: item.id, ask_id: item.id, author_id: 'maple',
    sent_ms: item.sent_ms, text: body, revision: item.revision, can_choose: true, options: ['Yes', 'No'] } });

async function exercise(page, origin, instance, width, engine, message) {
  const [pdf] = message.attachments;
  const secondPdf = { ...pdf, id: 'another', name: pdf.name.replace('Saturday', 'Sunday') };
  const phone = width === 390;
  const press = target => phone ? target.tap() : target.click();
  const capture = async (name, surface = page) => {
    if (process.env.CLEW_CAPTURE_DIR) await surface.screenshot({
      path: join(process.env.CLEW_CAPTURE_DIR, engine + '-' + width + '-' + name + '.png'),
    });
  };
  let source, destination, panel = false, concealed = false, fourTopics = false;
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
  await context.route(origin + '/?topic=orchard*', route => route.fulfill({ contentType: 'text/plain', body: 'Full page' }));
  const serve = async route => {
    const { name, args } = route.request().postDataJSON();
    const reply = data => route.fulfill({ json: { instance_id: instance, ...data } });
    if (name === 'topic_opening' && args.topic_id === 'orchard') {
      const response = await route.fetch(), json = await response.json();
      const [first, second] = json.feed.items.sort((a, b) => a.seq - b.seq);
      destination = second.id;
      first.id = message.id;
      source = { ...first, body, revision: 2, edited_ms: first.sent_ms + 6000, struck, author_id: 'maple',
        author_kind: 'agent', reply_to: null, reply_basis: null, preview: false,
        stack_position: { ...first.stack_position, root_id: first.id, name: null },
        attachments: [pdf, table, old, missing, secondPdf, ...(width === 1440 ? [picture] : [])], unavailable_file_ids: [missing.id],
        answered_in: [{ author: 'Rowan', dossier: 'Train times', topic_id: 'orchard', message_id: destination,
          sent_ms: first.sent_ms + 30000 }, { withheld: true, author: 'Secret', dossier: 'Hidden', topic_id: 'unseen', message_id: 'concealed' }],
        wiki_done: { name: 'Trip notes', topic_id: 'orchard', wiki_id: 'wiki-weekend' },
        subjects: [{ kind: 'fact', page: 'Stations', field: 'Departure', ref: 'k-time' },
          { kind: 'file', title: 'Route map', ref: 'media-plan' }],
        question: { state: 'waiting', waiting_on: ['reader'], can_answer_by_reply: true,
          choice_rows: [{ actor_id: 'reader', ask_id: first.id, revision: 2, text: body, can_choose: true, options: ['Yes', 'No'] }] } };
      Object.assign(second, { reply_to: first.id, body: 'See you there.', stack_position: source.stack_position });
      json.feed.items = [source, second];
      const timeline = route.request().frame().page() !== page;
      if (timeline) {
        const before = { ...second, id: first.id, reply_to: null, seq: first.seq - 1, body: 'Have you checked the weekend timetable?',
          author_id: 'owner', sent_ms: first.sent_ms - 120000 };
        const middle = { ...source, id: 'm-timeline', reply_to: first.id, attachments: [], answered_in: [], subjects: [], question: null, wiki_done: null };
        const follow = { ...middle, id: 'm-follow', seq: first.seq + 1, sent_ms: first.sent_ms + 5000,
          body: 'Let’s meet by the main entrance.', struck: { revision: 1, cuts: [], added: [{ start: 18, end: 22 }] } };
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
    if (name === 'topic_pins') return reply({ topic_id: 'orchard', pins: source ?
      [{ id: source.id, root_id: source.id, title: 'Saturday trip', kind: 'message' },
       { kind: 'file', id: source.id, root_id: source.id, title: pdf.name, attachment_id: pdf.id, attachment: pdf,
         source_ref: { kind: 'message', id: source.id } }] : [] });
    if (name === 'for_you' && fourTopics) return reply({ count: 4,
      items: [1, 2, 3, 4].map(n => ({ topic_id: 'trip-' + n, topic_title: 'Trip ' + n,
        wait: { kind: 'preview', message_id: 'file-' + n, message_revision: 1, sent_ms: source.sent_ms, text: 'Timetable' },
      })) });
    if (name === 'for_you' && panel) {
      if (args.cursor) {
        pageReads++;
        if (pageReads === 1) return reply({ error: { code: 'STALE_CURSOR' } });
        if (args.cursor === 'more') return reply({ items: [wait({ ...source, id: 'penultimate' }, 'next')], next_cursor: 'last' });
        return reply({ items: width === 1280 ? [] : [wait({ ...source, id: 'last' }, 'next')] });
      }
      if (refreshGate) await refreshGate;
      return reply({ items: [wait(source), wait({ ...source, id: 'other' }, 'next'),
        wait({ ...source, id: 'changed' }, 'next'), wait({ ...source, id: 'refused' }, 'blocked')],
        count: 4, next_cursor: 'more' });
    }
    if (name === 'deliveries' && panel) return reply({ items: [] });
    if (name === 'topic_messages' && args.message_ids) {
      batches.push(args);
      if (args.topic_id.startsWith('trip-')) return reply({ topic_id: args.topic_id,
        items: args.message_ids.map(id => ({ id, topic_id: args.topic_id, revision: 1, attachments: [table] })) });
      if (args.topic_id === 'blocked') return reply({ error: { code: 'FORBIDDEN' } });
      return reply({ topic_id: args.topic_id, items: args.message_ids.map(id => ({
        ...source, id, topic_id: args.topic_id, answered_in: concealed && args.topic_id === 'next' ? [{ withheld: true }] : source.answered_in,
        attachments: withdrawn && id === 'other' ? [] : source.attachments,
        revision: id === 'changed' ? 3 : 2 })) });
    }
    return route.continue();
  };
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
  assert.equal(await page.locator('#thread-asks .wiki-done').count(), 1);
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
    const lines = root.locator('.message-answered-in');
    assert.equal(await lines.count(), 2);
    assert.equal(await lines.nth(1).innerText(), 'Answered in another thread');
    assert(!/Secret|Hidden|unseen|concealed|href/.test(await lines.nth(1).evaluate(el => el.outerHTML)));
    const link = lines.locator('a');
    assert.equal(await link.textContent(), '“Train times”');
    assert.equal(await link.getAttribute('href'), '/clew/?topic=orchard&message=' + destination);
    assert.match(await lines.first().innerText(), /↪ Answered by Rowan in/);
    assert.equal(await root.locator('a.message-subject').count(), 3);
    const wiki = root.locator('.wiki-done');
    assert.equal(await wiki.getAttribute('href'), '/?topic=orchard&wiki=wiki-weekend');
    assert.equal(await wiki.textContent(), 'Open Trip notes');
    for (const type of ['fact', 'file']) {
      const target = new URL(await root.locator('.about-' + type).getAttribute('href'), origin);
      assert.equal(new URLSearchParams(target.hash.slice(1)).get('choice'), type + (type === 'fact' ? ':k-time' : ':media-plan'));
    }
    if (phone) for (const target of await root.locator('.message-edited, .message-file, .message-subject, .message-answered-in a').all()) {
      assert((await target.boundingBox())?.height >= 44, await target.evaluate(el => el.outerHTML));
    }
    const toggle = root.getByRole('button', { name: 'Edited, show changes' });
    assert.equal(await toggle.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline');
    if (label === 'pin') assert(await toggle.evaluate(el => {
      const stamp = el.previousElementSibling;
      return getComputedStyle(stamp).fontSize === '13px' && getComputedStyle(el).fontSize === '13px' &&
        Math.abs(el.getBoundingClientRect().left - stamp.getBoundingClientRect().right - 7) <= 1;
    }));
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
    assert.equal(await root.locator('del').count(), 1);
    assert.match(await root.locator('del').textContent(), /9:30/);
    assert.match(await root.locator('ins').textContent(), /8:15/);
    assert(await root.locator('.sr-only').first().evaluate(el =>
      getComputedStyle(el).position === 'absolute' && el.getBoundingClientRect().width <= 1));
    await frames(page);
    if (label === 'for-you') assert(await root.locator('.for-you-changes').evaluate(el =>
      el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom >= 11.5));
    await capture(label + '-changes');
    await press(root.getByRole('button', { name: 'Edited, hide changes' }));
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
  const popup = async (target, text) => {
    const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 6000 }), press(target)]);
    try {
      if (text) await tab.getByText(text, { exact: true }).waitFor({ timeout: 6000 });
      else {
        const [download] = await Promise.all([tab.waitForEvent('download'), press(tab.getByText('Download', { exact: true }))]);
        assert.equal(download.suggestedFilename(), table.name);
        assert.deepEqual(await readFile(await download.path()), csv);
      }
    } finally { await tab.close(); }
    assert.equal(await card.getAttribute('data-fold-lines'), null);
    assert.equal(await page.locator('dialog.room[open]').count(), 0);
  };
  const cover = page.locator('#thread-asks .wiki-done');
  await cover.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await frames(page);
  await capture('cover');
  await popup(cover, 'Full page');
  assert.deepEqual(pdfReads, [[source.id, pdf.id]]);
  await popup(card.locator('.message-file').nth(1));
  await popup(card.locator('.wiki-done'), 'Full page');
  await popup(card.locator('.about-file'), 'Full page');
  await popup(card.locator('.about-fact'), 'Full page');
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
  await row('other').locator('.wiki-done').waitFor();
  await row('refused').scrollIntoViewIfNeeded();
  await frames(page);
  assert.equal(await row('refused').locator('.message-file').count(), 0);
  assert.equal(await row('changed').locator('.wiki-done').count(), 0);
  assert(!batches.some(args => args.topic_id === 'orchard'), 'Repeated a loaded row');
  // Same item, same revision and same snippet, different permission.
  concealed = true;
  const scope = overlay.locator('.for-you-scope button').last();
  await press(scope);
  await overlay.locator('.for-you-scope button:last-child[aria-pressed=true]').waitFor();
  await row('other').scrollIntoViewIfNeeded();
  await row('other').locator('.message-answered-in a').waitFor({ state: 'detached' });
  await row('other').getByText('Answered in another thread', { exact: true }).first().waitFor();
  assert.equal(await row('other').locator('.message-answered-in a').count(), 0);
  assert.equal(await row('other').locator('.message-file').count(), 5);
  // Retry a failed page in this same scope. Show more must not interrupt the
  // replacement read and strand the old row with a withdrawn file.
  const more = overlay.getByRole('button', { name: 'Show more', exact: true });
  await press(more);
  const retry = overlay.getByRole('button', { name: 'Retry', exact: true });
  await retry.waitFor();
  withdrawn = true;
  let release;
  refreshGate = new Promise(resolve => { release = resolve; });
  try {
    const started = page.waitForRequest(request => request.url() === origin + '/api/view' &&
      request.postDataJSON().name === 'for_you' && !request.postDataJSON().args.cursor);
    await Promise.all([started, press(retry)]);
    await more.evaluate(button => button.click());
    assert(await more.isDisabled(), 'Show more can interrupt the replacement read');
  } finally {
    release();
  }
  await row('other').scrollIntoViewIfNeeded();
  await row('other').locator('.message-file').first().waitFor({ state: 'detached' });
  assert.equal(pageReads, 1);
  await more.focus();
  await page.keyboard.press('Enter');
  await row('penultimate').waitFor({ state: 'attached' });
  assert(await more.evaluate(button => document.activeElement === button), 'Show more lost focus between pages');
  if (phone) {
    // The reader moves elsewhere before the response arrives.
    await more.evaluate(button => {
      button.click();
      button.closest('dialog').querySelector('.for-you-scope button').focus();
    });
  } else await page.keyboard.press('Enter');
  await more.waitFor({ state: 'hidden' });
  assert.equal(pageReads, 3);
  const landing = phone ? overlay.locator('.for-you-scope button').first() :
    width === 1280 ? overlay.locator('.for-you-close') : row('last').locator('a[href]').first();
  assert(await landing.evaluate(node => document.activeElement === node), 'No focus after the last page');
  await press(overlay.locator('.for-you-close'));
  if (width === 1440) {
    fourTopics = true;
    await press(page.locator('#for-you'));
    const entries = overlay.locator('.for-you-ready');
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
      const side = i % 2 ? 'first' : 'last';
      await press(overlay.locator('.for-you-scope button:' + side + '-child'));
      await overlay.locator('.for-you-scope button:' + side + '-child[aria-pressed=true]').waitFor();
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
  const gallery = page.locator('dialog.pins-gallery[open]');
  const pinned = gallery.locator('.pin-words');
  await pinned.waitFor();
  await verify(pinned, 'pin');
  await print(gallery.locator('.pins-card').nth(1).locator('.message-file'));
  await press(gallery.getByText('Open the topic here', { exact: true }));
  await gallery.waitFor({ state: 'hidden' });
  assert.equal(pdfReads.length, 5);
  if (width === 1440) {
    await card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    await page.keyboard.press('x');
    assert(await card.getAttribute('data-fold-lines'));
    assert.equal(await card.locator('.message-file:visible, .message-subject:visible, .message-answered-in a:visible').count(), 0);
    await card.locator('.message-edited').focus();
    await page.keyboard.press('Tab');
    assert(!await page.evaluate(() => document.activeElement.closest('.message-file,.message-subject,.message-answered-in') != null));
    await card.focus();
    await page.keyboard.press('x');
    await card.locator('.message-file').first().waitFor();
  }
  const target = card.locator('.message-answered-in a');
  await press(target);
  await page.waitForURL(url => url.pathname === '/clew/' && url.searchParams.get('message') === destination);
  assert.equal(await page.locator('dialog.room[open]').count(), 0);
  // Let the answer destination finish its own reads and receipts. Loading a
  // second fixture over it mid-command can cancel a WebKit request.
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
  console.log(engine, width, 'thread, cover, For you, Reader and files', JSON.stringify(batches));
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'details-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-message-actions.py', import.meta.url)), fixture, directory, checkout],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance, message } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const [width,height] of [[1440,900],[1280,800],[390,844]]) {
      const context = await browser.newContext({viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390});
      const page = await context.newPage();
      try {
        const errors = [];
        page.setDefaultTimeout(10000);
        page.on('pageerror', error => errors.push(error.message));
        await exercise(page, origin, instance, width, engine.name(), message);
        assert.deepEqual(errors, []);
      } finally { await page.unrouteAll({ behavior: 'wait' }); await page.context().close(); }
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
