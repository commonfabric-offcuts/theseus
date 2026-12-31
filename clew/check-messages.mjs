// Only on the synthetic orchard. Keep the real opening, IDs and sequence
// numbers, supplying predictable times and words for the layout comparison.
import assert from 'node:assert/strict';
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

async function sample(route) {
  if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
  const response = await route.fetch();
  const json = await response.json();
  const items = [...json.feed.items].sort((a, b) => a.seq - b.seq);
  assert(items.length >= samples.length);
  samples.forEach(([author_id, hour, minute, body], index) => {
    const when = new Date();
    if (index < 3) when.setDate(when.getDate() - 1);
    Object.assign(items[index], { author_id, body, sent_ms: when.setHours(hour, minute, 0, 0),
      author_kind: author_id === 'reader' ? 'human' : 'agent', unread: index === 2,
      reply_basis: null, writer_id: index === 7 ? 'maple' : null, withheld: index === 8,
      removal: index === 6 ? { kind: 'retracted' } : null, whisper: false });
  });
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
  const errors = [], measures = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(origin + '/api/view', sample);
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#outline a[aria-current=page]').waitFor();
    const rows = page.locator('#messages > .message-card');
    await rows.nth(8).waitFor();
    assert.deepEqual(await rows.locator('.message-day').allTextContents().then(list => list.slice(0, 6)),
      ['Yesterday', '', '', 'Today', '', '']);
    assert.equal(await rows.first().locator('.message-name').textContent(), 'maple');
    assert.equal(await rows.first().locator('.message-face').textContent(), 'MA');
    assert.equal(await rows.nth(1).locator('.message-face').isVisible(), false);
    assert.match(await rows.nth(6).textContent(), /Person.*Message retracted/);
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
      near(g.day.height, 23, 'day');
      near(g.short.y - g.bold.y - g.bold.height, phone ? 61 : 34, 'pause on second day');
      near(g.nextFace.y - g.short.y - g.short.height, 12, 'short pause');
      assert.equal(g.peer.color, 'rgb(163, 174, 172)');
      assert.equal(g.unread.color, 'rgb(243, 244, 241)');
      assert.equal(g.own.color, g.unread.color);
      measures.push({ width, ...g });
      if (process.env.CLEW_PICTURES) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-rows-' + width + '.png') });
    }
    assert.deepEqual(errors, []);
    return measures;
  } finally {
    await context.close();
  }
}
