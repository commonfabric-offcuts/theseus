// Only on the synthetic orchard. Keep the real opening, IDs and sequence
// numbers, supplying predictable times and words for the layout comparison.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { join } from 'node:path';

const samples = [
  ['maple', 8, 28, 'The roofers confirmed the six older panels keep their Dec 24–28 permits for now, so all seven wait under the simple plan.'],
  ['reader', 8, 38, 'so if we want the south side done first, which of these should i pick'],
  ['rowan', 8, 40, 'A new message.'],
  ['sol', 9, 12, '**The left wall is 212 cm at the floor and 209 cm at the ceiling.**'],
  ['reader', 9, 30, 'So cut the shelves to 208?'],
  ['sol', 9, 31, 'Yes, 208. That leaves half a centimeter at each end.'],
  ['p-' + 'a'.repeat(32), 9, 32, 'Removed words'],
  ['reader', 9, 33, 'A delegated message.'],
  ['sol', 9, 34, 'Withheld words'],
];

const run = [
  ['maple', 8, 28, 'I checked the window.'],
  ['maple', 8, 28, 'It opens all the way.'],
  ['maple', 8, 29, 'There is room for a shelf.'],
  ['reader', 8, 30, 'Even with the latch?'],
  ['sol', 8, 35, 'Yes, if we move it up.'],
  ['reader', 8, 50, 'By how much?'],
  ['rowan', 9, 20, 'Three centimeters.'],
  ['maple', 11, 25, 'That works.'],
  ['maple', 9, 31, 'Removed words'],
];

async function sample(route, story) {
  if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
  const response = await route.fetch();
  const json = await response.json();
  json.feed = expandPositions(json.feed);
  const items = [...json.feed.items].sort((a, b) => a.seq - b.seq);
  assert(items.length >= samples.length);
  const entries = story ? run : samples;
  entries.forEach(([author_id, hour, minute, body], index) => {
    const when = new Date();
    if (index < (story ? 8 : 3)) when.setDate(when.getDate() - 1);
    Object.assign(items[index], { author_id, body, sent_ms: when.setHours(hour, minute, 0, 0),
      author_kind: author_id === 'reader' ? 'human' : 'agent', unread: !story && index === 2,
      reply_to: index ? items[0].id : null,
      stack_position: { ...items[0].stack_position, root_id: items[0].id },
      reply_basis: null, writer_id: !story && index === 7 ? 'maple' : null, withheld: !story && index === 8,
      outside: story && index < 3, outside_owner: story && index < 3 ? 'Sam' : null,
      removal: index === (story ? 8 : 6) ? { kind: 'retracted' } : null, whisper: false });
  });
  json.feed.items = items.slice(0, entries.length);
  json.feed.dossiers = [{ root_id: items[0].id, message_cursor: null, reply_total: entries.length - 1 }];
  json.feed.newest_seq = json.feed.items.at(-1).seq;
  await route.fulfill({ response, json });
}

async function geometry() {
  await document.fonts.ready;
  const column = document.querySelector('#clew').getBoundingClientRect();
  const cards = [...document.querySelectorAll('#messages > .message-card')];
  function box(i, selector) {
    const node = cards[i].querySelector(selector), rect = node.getBoundingClientRect();
    return { x: rect.left - column.left, y: rect.top, width: rect.width,
      height: rect.height, color: getComputedStyle(node).color };
  }
  const bubble = i => box(i, '.message-words');
  return {
    link: box(0, 'a'), face: box(0, '.message-face'), name: box(0, '.message-name'),
    peer: bubble(0), own: bubble(1), ownLink: box(1, 'a'), unread: bubble(2),
    day: box(3, '.message-day'), bold: bubble(3), short: bubble(4), last: bubble(5),
    nextFace: box(5, '.message-face'), overflow: document.documentElement.scrollWidth - innerWidth,
  };
}

export async function checkMessages(browser, origin) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const measures = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const visits = watchPage(page);
    let story = false;
    await page.route(origin + '/api/view', route => sample(route, story));
    await visits.goto(origin + '/clew/?topic=orchard');
    await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
    const rows = page.locator('#messages > .message-card');
    await rows.nth(8).waitFor();
    assert.deepEqual(await rows.locator('.message-day').allTextContents().then(list => list.slice(0, 6)),
      ['Yesterday', '', '', 'Today', '', '']);
    assert.equal(await rows.first().locator('.message-name').textContent(), 'maple');
    assert.equal(await rows.first().locator('.message-face').textContent(), 'MA');
    assert.equal(await rows.nth(1).locator('.message-face').isVisible(), false);
    assert.equal(await rows.nth(6).locator('.message-words').textContent(), 'Person took a message back');
    assert.match(await rows.nth(7).textContent(), /maple for reader/);
    assert.doesNotMatch(await rows.allTextContents().then(list => list.join(' ')), /Removed words|Withheld words|p-a{32}/);
    const href = new URL(await rows.first().locator('.message-link').getAttribute('href'), origin);
    assert.equal(href.searchParams.get('topic'), 'orchard');
    assert.equal(href.searchParams.get('message'), await rows.first().getAttribute('data-id'));
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const g = await page.evaluate(geometry);
      const phone = width === 390, start = phone ? 14 : 78;
      const near = (got, want, name) => assert(Math.abs(got - want) <= 1,
        width + ' ' + name + ' was ' + got + ', expected ' + want);
      assert.equal(g.overflow, 0);
      near(g.face.x, phone ? 72.5 : 78, 'face');
      near(g.face.width, 22, 'diameter');
      near(g.name.x, phone ? 101.5 : 107, 'name');
      near(g.link.x, phone ? 14 : 1, 'time');
      near(g.link.width, phone ? 51.5 : 62, 'time width');
      near(g.link.y, g.face.y, 'time alignment');
      near(g.peer.x, start, 'peer inset');
      near(g.peer.y - g.face.y, 27, 'peer inset below byline');
      near(g.peer.width, phone ? 362 : width - 846, 'peer width');
      near(g.peer.height, width === 1440 ? 69 : 93, 'peer height');
      near(g.own.x, phone ? 57.5 : width === 1440 ? 257.2 : 186, 'own inset');
      near(g.own.height, width === 1440 ? 45 : 69, 'own height');
      near(g.own.y - g.peer.y - g.peer.height, phone ? 61 : 34, 'long pause');
      near(g.ownLink.y - g.own.y, phone ? -27 : 10, 'own time');
      near(g.day.height, 22, 'day');
      near(g.short.y - g.bold.y - g.bold.height, phone ? 61 : 34, 'pause on second day');
      near(g.nextFace.y - g.short.y - g.short.height, 12, 'short pause');
      assert.equal(g.peer.color, 'rgb(163, 174, 172)');
      assert.equal(g.unread.color, 'rgb(243, 244, 241)');
      assert.equal(g.own.color, g.unread.color);
      measures.push({ width, ...g });
      if (process.env.CLEW_PICTURES) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-rows-' + width + '.png') });
    }
    // Finish the editor read and receipts before replacing the fixture. WebKit
    // reports a cancelled view as a page error if it races navigation.
    await page.locator('#reply[data-journal]').waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    story = true;
    await visits.reload();
    const history = page.locator('#messages button.stack-run[aria-expanded=false]');
    await rows.nth(8).waitFor({ state: 'attached' });
    if (await history.isVisible()) await history.click();
    await rows.nth(8).waitFor();
    await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
    const byline = 'maple outside, Sam’s agent';
    assert.equal(await rows.first().locator('.message-name').innerText(), byline);
    assert.equal(await rows.first().getAttribute('aria-label'), byline);
    assert.equal(await rows.nth(1).locator('.message-meta').isVisible(), false);
    assert.equal(await rows.nth(2).locator('.message-link').isVisible(), true);
    assert.equal(await rows.nth(2).locator('.message-name').isVisible(), false);
    assert.equal(await rows.nth(2).locator('.message-face').isVisible(), false);
    assert.equal(await rows.nth(7).locator('.message-wait').innerText(), '2 hr 5 min later');
    assert.equal(await rows.nth(8).locator('.message-day').innerText(), 'Today');
    assert.match(await rows.nth(8).locator('.message-wait').innerText(), /hr 6 min later$/);
    assert.equal(await rows.nth(8).locator('.message-link').isVisible(), true);
    assert.equal(await rows.nth(8).locator('.message-face').isVisible(), false);
    assert.equal(await rows.nth(8).locator('.message-name').isVisible(), false);
    assert.equal(await rows.nth(8).locator('.message-words').innerText(), 'maple took a message back');
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: 1100 });
      const details = await rows.evaluateAll(async cards => {
        await document.fonts.ready;
        const box = (i, selector) => cards[i].querySelector(selector).getBoundingClientRect();
        const style = (i, selector) => getComputedStyle(cards[i].querySelector(selector));
        return {
          spaces: cards.slice(0, 9).map(card => parseFloat(getComputedStyle(card).paddingTop)),
          waitGap: box(7, '.message-meta').top - box(7, '.message-wait').bottom,
          sameLine: Math.abs(box(8, '.message-day').top - box(8, '.message-wait').top),
          rule: style(7, '.message-wait').borderTopWidth,
          dayRule: style(8, '.message-wait').borderTopWidth,
          removedHeight: box(8, '.message-words').height,
          timeGap: box(8, '.message-words').top - box(8, '.message-link').top,
          removedColor: style(8, '.message-words').backgroundColor,
          outside: style(0, '.message-detail').fontWeight,
          spill: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert.deepEqual(details.spaces, [6, 5, 5, 12, 22, 34, 48, 58, 58]);
      assert.equal(details.waitGap, 14);
      assert(details.sameLine < 3);
      assert.equal(details.rule, '0px');
      assert.equal(details.dayRule, '0px');
      assert.equal(details.removedHeight, 22);
      assert.equal(details.timeGap, 0);
      assert.equal(details.removedColor, 'rgba(0, 0, 0, 0)');
      assert.equal(details.outside, '400');
      assert.equal(details.spill, 0);
      measures.push({ width, ...details });
      if (process.env.CLEW_PICTURES) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-run-' + width + '.png') });
    }
    assert.deepEqual(visits.failures(), []);
    return measures;
  } finally {
    await context.close();
  }
}
