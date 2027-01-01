import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';
import { expandPositions } from '../web/dossier-positions.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_CAPTURE_DIR } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function sample(route, story) {
  const { name, args } = route.request().postDataJSON();
  if (name === 'source' && args.id === story.items?.[1]?.id && story.mode.startsWith('clipped-')) {
    ++story.proofReads;
    await story.proofGate.promise;
    const item = story.items[1], stale = story.mode === 'clipped-stale';
    const struck = story.mode === 'clipped-unseen' ? null : { revision: 1, cuts: [],
      added: [{ start: 1050, end: 1060 }] };
    return route.fulfill({ json: { instance_id: story.meta.instance_id,
      source_ref: { kind: 'message', id: item.id }, topic_id: item.topic_id,
      revision: item.revision + Number(stale), body: 'x'.repeat(1050) + 'new words.', struck } });
  }
  if (args.topic_id !== 'orchard') return route.continue();
  if (name === 'topic_messages' && story.items) {
    if (args.message_ids) {
      const items = story.items.filter(item => args.message_ids.includes(item.id));
      return route.fulfill({ json: { ...story.meta, items } });
    }
    if (args.cursor && args.dossier_id === story.items[0].id) {
      const older = story.items.slice(1).filter(item => item.seq < args.cursor);
      const items = older.slice(-args.limit);
      return route.fulfill({ json: { ...story.meta, items,
        next_cursor: older.length > items.length ? items[0].seq : null } });
    }
  }
  if (name !== 'topic_opening') return route.continue();
  const response = await route.fetch(), json = await response.json();
  const feed = expandPositions(json.feed);
  const items = [...feed.items].sort((a, b) => a.seq - b.seq).slice(0, 5);
  const [opener, moved, question, own, last] = items;
  const time = (minute, second = 0) => new Date().setHours(13, minute, second, 0);
  const samples = [
    ['maple', time(30), 'Planning the path lamps.'],
    ['rowan', time(32), 'Twelve lamps, all on the west side of the path.'],
    ['reader', time(34), 'Can the lamps go on the east side instead?'],
    ['reader', time(35), 'I updated my count.'],
    ['reader', time(35, 20), 'I can count those again.'],
  ];
  samples.forEach(([author_id, sent_ms, body], index) => {
    Object.assign(items[index], { author_id, sent_ms, body, reply_to: index ? opener.id : null,
      author_kind: author_id === 'reader' ? 'human' : 'agent', preview: false, unread: index === 1,
      stack_position: { ...opener.stack_position, root_id: opener.id }, revision: 1,
      reply_basis: null, writer_id: null, withheld: false, removal: null, withdrawal: null, whisper: false,
      struck: null, edited_ms: null, edit_placement: null });
  });
  opener.revision = 2;
  opener.sent_ms = new Date(time(30)).setDate(new Date().getDate() - 1);
  opener.edited_ms = time(37);
  own.revision = moved.revision = 2;
  own.edited_ms = time(40);
  moved.edited_ms = time(36);
  moved.struck = { revision: 1, cuts: [], added: [{ start: 0, end: 12 }] };
  for (const [item, offset, at_ms] of [[own, 1, time(35, 45)], [moved, 2, time(36)]]) {
    item.edit_placement = { root_id: opener.id, previous: [item.seq, 0], previous_ms: item.sent_ms,
      position: [last.seq, offset], at_ms };
  }
  if (story.mode.startsWith('clipped-')) {
    moved.preview = true;
    moved.body = 'x'.repeat(1024);
    moved.struck = null;
    if (story.mode === 'clipped-mixed') {
      question.unread = true;
      question.author_id = 'maple';
      question.author_kind = 'agent';
    }
  }
  if (story.mode === 'cross-day') {
    const oldDay = new Date(time(32)).setDate(new Date().getDate() - 1);
    moved.sent_ms = moved.edit_placement.previous_ms = oldDay;
  }
  story.items = items;
  let opening = items;
  if (story.mode === 'folded' || story.mode === 'sparse') {
    const destination = feed.items.reduce((a, b) => a.seq > b.seq ? a : b).id;
    for (const [index, item] of items.entries()) item.seq = index + 1;
    const duplicate = items.find(item => item.id === destination);
    if (duplicate) duplicate.id = 'm-00000000000000000000000000000009';
    own.edit_placement = null;
    moved.edit_placement.previous[0] = moved.seq;
    for (let i = 0; i < 8; ++i) {
      items.push({ ...last, id: i === 7 ? destination : 'm-' + (i + 1).toString(16).padStart(32, '0'),
        body: 'Field note ' + (i + 1) + '.', seq: i + 6, sent_ms: time(36) + i * 30000 });
    }
    moved.edited_ms = moved.edit_placement.at_ms = time(41);
    moved.edit_placement.position = [items.at(-1).seq, 1];
    if (story.mode === 'sparse') {
      moved.unread = false;
      opening = [opener, moved, ...items.slice(-4)];
    }
  }
  story.meta = { instance_id: feed.instance_id, membership_revision: feed.membership_revision,
    relevant_versions: feed.relevant_versions, next_cursor: null, commit_seq: feed.commit_seq,
    reply_total: items.length - 1 };
  Object.assign(feed, { items: opening, newest_seq: items.at(-1).seq,
    dossiers: [{ root_id: opener.id, message_cursor: story.mode === 'sparse' ? opening[2].seq : null,
      reply_total: items.length - 1, unread: items.filter(item => item.unread).length }] });
  await route.fulfill({ response, json: { ...json, feed } });
}

const formatDate = (ms, reference) => new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric',
  ...(new Date(ms).getFullYear() === new Date(reference).getFullYear() ? {} : { year: 'numeric' }),
}).format(ms);

async function verify(browser, origin, width, mode = 'day-boundary') {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone });
  const visits = watchPage(page);
  const story = { mode, proofReads: 0, proofGate: Promise.withResolvers() };
  try {
    page.setDefaultTimeout(8000);
    await page.route(origin + '/api/view', route => sample(route, story));
    await visits.goto(origin + '/clew/?topic=orchard');
    const host = page.locator('#messages'), markers = host.locator('.message-moved');
    const marker = markers.first();
    await marker.waitFor({ state: 'attached' });
    const [opener, moved, question, own, last] = story.items;
    const card = item => host.locator('.message-card[data-id="' + item.id + '"]');
    if (mode.startsWith('clipped-')) {
      const divider = host.locator('.new-line small').first();
      await divider.waitFor({ state: 'attached' });
      const more = card(moved).locator('.message-more');
      await more.waitFor({ state: 'attached' });
      if (mode === 'clipped-mixed') {
        assert.match(await divider.textContent(), /you read to/);
        await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
        assert.equal(story.proofReads, 0);
      } else {
        assert.equal(await divider.textContent(), '');
        const captureProof = async state => {
          if (mode !== 'clipped-edit' || !CLEW_CAPTURE_DIR) return;
          await divider.scrollIntoViewIfNeeded();
          await page.screenshot({ path: join(CLEW_CAPTURE_DIR,
            browser.browserType().name() + '-clipped-' + state + '-' + width + '.png') });
        };
        await captureProof('pending');
        const source = page.waitForResponse(response => {
          if (response.url() !== origin + '/api/view') return false;
          const { name, args } = response.request().postDataJSON();
          return name === 'source' && args.id === moved.id;
        });
        story.proofGate.resolve();
        await source;
        assert.equal(story.proofReads, 1);
        if (mode === 'clipped-stale') {
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await divider.textContent(), '');
        } else if (mode === 'clipped-unseen') {
          await divider.filter({ hasText: 'you read to' }).waitFor();
        } else {
          await divider.filter({ hasText: 'edited since you read it' }).waitFor();
        }
        assert.equal(await more.count(), 1, 'reading proof leaves the excerpt collapsed');
        await captureProof('verified');
      }
      assert.deepEqual(visits.failures(), []);
      console.log(browser.browserType().name(), width, mode, 'divider only uses matching proof');
      return;
    }
    const capture = async name => {
      if (CLEW_CAPTURE_DIR) await page.screenshot({
        path: join(CLEW_CAPTURE_DIR, browser.browserType().name() + '-' + name + '-' + width + '.png'),
      });
    };
    const showMarker = () => marker.evaluate(row => {
      row.scrollIntoView({ block: 'start', behavior: 'instant' });
      row.ownerDocument.defaultView.scrollBy({ top: -170, behavior: 'instant' });
    });
    if (mode === 'folded' || mode === 'sparse') {
      const fold = host.locator('button.stack-run');
      await fold.waitFor();
      assert.equal(await fold.getAttribute('aria-expanded'), 'false');
      assert.equal(await marker.isVisible(), false, mode + ' marker should be hidden');
      if (mode === 'folded') {
        assert.equal(await card(question).isVisible(), false);
        await page.locator('#reply[data-journal=ready] textarea').waitFor({ state: 'attached' });
        await fold.scrollIntoViewIfNeeded();
        await capture('older-folded');
      } else {
        assert.equal(await card(question).count(), 0);
      }
      await fold.click();
      if (mode === 'sparse') {
        const loadMore = host.locator('.history-gap[data-after="' + moved.id + '"]:visible:not(:disabled)');
        await loadMore.or(host.locator('.message-moved:visible').first()).first().waitFor();
        if (await loadMore.isVisible()) await loadMore.click();
      }
      await marker.waitFor();
      assert.equal(await card(question).isVisible(), true);
      assert.equal(await marker.evaluate(row => row.nextElementSibling.dataset.id), question.id);
      if (mode === 'folded') {
        await showMarker();
        await capture('older-opened');
      }
      assert.deepEqual(visits.failures(), []);
      console.log(browser.browserType().name(), width, mode, 'marker hidden until its original spot is visible');
      return;
    }
    await marker.waitFor();
    assert.deepEqual(await host.locator('.message-card').evaluateAll(cards => cards.map(card => card.dataset.id)),
      [opener, question, last, own, moved].map(item => item.id));
    assert.equal(await markers.count(), 2);
    assert.equal(await markers.first().evaluate(row => row.nextElementSibling.dataset.id), question.id);
    assert.equal(await markers.last().evaluate(row => row.nextElementSibling.dataset.id), last.id);
    const markerText = marker.locator('.message-moved-line > span');
    const destination = moved.edit_placement.at_ms;
    const crossDay = mode === 'cross-day';
    const destinationTime = crossDay ? formatDate(destination, moved.sent_ms) + ', 1:36 PM' : '1:36 PM';
    assert((await markerText.textContent()).endsWith('edited this message. It’s now at ' + destinationTime));
    const day = row => row.locator('.message-day');
    const wait = row => row.locator('.message-wait');
    assert.equal(await day(card(opener)).textContent(), 'Yesterday');
    assert.equal(await day(marker).textContent(), crossDay ? '' : 'Today');
    assert.equal(await day(card(question)).textContent(), crossDay ? 'Today' : '');
    if (!crossDay) {
      const minutes = Math.round((moved.sent_ms - opener.sent_ms) / 60000);
      assert.equal(await wait(marker).textContent(), Math.floor(minutes / 60) + ' hr 2 min later');
      assert.equal(await wait(card(question)).textContent(), '');
    }
    if (phone) assert.equal(await marker.getByRole('button').evaluate(el => getComputedStyle(el).paddingInlineStart), '0px');
    assert.equal(await card(opener).locator('.message-link').textContent(), '1:30 PM');
    const editDay = formatDate(opener.edited_ms, opener.sent_ms);
    assert.equal(await card(opener).locator('.message-edited').textContent(), 'Edited ' + editDay + ', 1:37 PM');
    assert.equal(await card(moved).locator('.message-link').textContent(), '1:36 PM');
    const originalTime = crossDay ? formatDate(moved.sent_ms, destination) + ', 1:32 PM' : '1:32 PM';
    assert.equal(await card(moved).locator('.message-edited').textContent(), 'Edited, first sent ' + originalTime);
    assert.equal(await card(own).locator('.message-link time').getAttribute('datetime'), new Date(own.edit_placement.at_ms).toISOString());
    assert.equal(await card(own).locator('.message-edited').innerText(), 'Edited 1:40 PM, first sent 1:35 PM');
    assert.equal(await card(moved).locator('.new-line small').innerText(), 'edited since you read it');
    if (CLEW_CAPTURE_DIR) {
      await showMarker();
      await capture(mode);
    }
    const jump = markers.first().getByRole('button', { name: 'Go to it' });
    if (phone) await jump.tap();
    else {
      await jump.focus();
      await page.keyboard.press('Enter');
    }
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), moved.id);
    const bounds = await card(moved).boundingBox();
    assert(bounds && bounds.y < page.viewportSize().height && bounds.y + bounds.height > 0);
    const edit = card(moved).getByRole('button', { name: 'Edited, first sent ' + originalTime + ', show changes' });
    await edit.click();
    assert.equal(await edit.count(), 0);
    assert.equal(await card(moved).locator('.message-edited[aria-expanded=true]').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    assert.deepEqual(visits.failures(), []);
    console.log(browser.browserType().name(), width, mode, 'old positions, opener fixed, move time and same-minute own edit, divider, focus, one toggle');
  } finally {
    story.proofGate.resolve();
    await page.close();
  }
}

const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
try {
  const { origin, instance } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1280, 390]) await verify(browser, origin, width);
      for (const width of [1280, 390]) {
        await verify(browser, origin, width, 'cross-day');
        await verify(browser, origin, width, 'folded');
      }
      await verify(browser, origin, 1280, 'sparse');
      await verify(browser, origin, 390, 'clipped-edit');
      for (const mode of ['clipped-edit', 'clipped-unseen', 'clipped-stale', 'clipped-mixed']) {
        await verify(browser, origin, 1280, mode);
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  const [code] = await exited;
  assert.equal(code, 0);
}
