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
  if (args.topic_id !== 'orchard') return route.continue();
  if (name === 'topic_messages' && story.items && args.message_ids) {
    return route.fulfill({ json: { ...story.meta, items: story.items.filter(item => args.message_ids.includes(item.id)) } });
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
  story.items = items;
  story.meta = { instance_id: feed.instance_id, membership_revision: feed.membership_revision,
    relevant_versions: feed.relevant_versions, next_cursor: null };
  Object.assign(feed, { items, newest_seq: last.seq,
    dossiers: [{ root_id: opener.id, message_cursor: null, reply_total: 4, unread: 1 }] });
  await route.fulfill({ response, json: { ...json, feed } });
}

async function verify(browser, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone });
  const visits = watchPage(page);
  const story = {};
  try {
    page.setDefaultTimeout(8000);
    await page.route(origin + '/api/view', route => sample(route, story));
    await visits.goto(origin + '/clew/?topic=orchard');
    const host = page.locator('#messages'), markers = host.locator('.message-moved');
    await markers.first().waitFor();
    const [opener, moved, question, own, last] = story.items;
    const card = item => host.locator('.message-card[data-id="' + item.id + '"]');
    assert.deepEqual(await host.locator('.message-card').evaluateAll(cards => cards.map(card => card.dataset.id)),
      [opener, question, last, own, moved].map(item => item.id));
    assert.equal(await markers.count(), 2);
    assert.equal(await markers.first().evaluate(row => row.nextElementSibling.dataset.id), question.id);
    assert.equal(await markers.last().evaluate(row => row.nextElementSibling.dataset.id), last.id);
    assert.match(await markers.first().innerText(), /1:32 PM.*edited this message\. It’s now at 1:36 PM/s);
    assert.equal(await card(opener).locator('.message-link').textContent(), '1:30 PM');
    const editDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(opener.edited_ms);
    assert.equal(await card(opener).locator('.message-edited').textContent(), 'Edited ' + editDay + ', 1:37 PM');
    assert.equal(await card(moved).locator('.message-link').textContent(), '1:36 PM');
    assert.equal(await card(moved).locator('.message-edited').textContent(), 'Edited, first sent 1:32 PM');
    assert.equal(await card(own).locator('.message-link time').getAttribute('datetime'), new Date(own.edit_placement.at_ms).toISOString());
    assert.equal(await card(own).locator('.message-edited').innerText(), 'Edited 1:40 PM, first sent 1:35 PM');
    assert.equal(await card(moved).locator('.new-line small').innerText(), 'edited since you read it');
    if (CLEW_CAPTURE_DIR) {
      if (phone) await markers.first().evaluate(row => {
        row.scrollIntoView({ block: 'start', behavior: 'instant' });
        row.ownerDocument.defaultView.scrollBy({ top: -62, behavior: 'instant' });
      });
      else await markers.first().scrollIntoViewIfNeeded();
      const picture = name => join(CLEW_CAPTURE_DIR, browser.browserType().name() + '-' + name + '-' + width + '.png');
      await page.screenshot({ path: picture('moved') });
      await card(opener).screenshot({ path: picture('edited-in-place') });
      await card(own).screenshot({ path: picture('edited-again') });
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
    const edit = card(moved).getByRole('button', { name: 'Edited, first sent 1:32 PM, show changes' });
    await edit.click();
    assert.equal(await edit.count(), 0);
    assert.equal(await card(moved).locator('.message-edited[aria-expanded=true]').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    assert.deepEqual(visits.failures(), []);
    console.log(browser.browserType().name(), width, 'old positions, opener fixed, move time and same-minute own edit, divider, focus, one toggle');
  } finally {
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
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  const [code] = await exited;
  assert.equal(code, 0);
}
