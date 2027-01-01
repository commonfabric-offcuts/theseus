import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const lines = [
  ['maple', 8, 28, 'The roofers confirmed the six older panels keep their Dec 24–28 permits for now, so all seven wait under the simple plan.'],
  ['reader', 8, 38, 'so if we want the south side done first, which of these should i pick'],
  ['maple', 8, 40, '> more about these two\n\n**Pick option 1 (Keep the simple plan) because Rowan and I both prefer it and the roofers are fitting all six panels now.**\n\nAll six roofers are already fitting those panels in pairs.'],
  ['rowan', 8, 40, '> so if we want the south side done first, which of these should i pick\n\n**Pick the first choice, as maple says.**'],
  ['sol', 8, 56, 'I will confirm the delivery time.'],
];

export async function checkThreads(browser, origin) {
  const page = await browser.newPage();
  const errors = [], pictures = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  try {
    const rows = page.locator('#messages > .message-card');
    await page.route(origin + '/api/view', async route => {
      const { name } = route.request().postDataJSON();
      if (name !== 'topic_opening') return route.continue();
      const response = await route.fetch(), json = await response.json();
      json.feed = expandPositions(json.feed);
      const items = json.feed.items.slice(0, lines.length);
      const first = items[0];
      lines.forEach(([author_id, hour, minute, body], index) => {
        const root = first.id;
        Object.assign(items[index], {
          author_id, body, author_kind: author_id === 'reader' ? 'human' : 'agent',
          sent_ms: new Date().setHours(hour, minute, 0, 0), unread: index >= 2,
          reply_to: index ? root : null, stack_position: { ...first.stack_position, root_id: root },
          reply_basis: index === 2 ? { excerpt: 'more about these two' } : null,
          preview: false, writer_id: null, removal: null, whisper: false,
        });
      });
      json.feed.items = items;
      json.feed.dossiers = [{ root_id: first.id, message_cursor: null, reply_total: items.length - 1 }];
      json.feed.newest_seq = items.at(-1).seq;
      await route.fulfill({ response, json });
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await rows.nth(4).waitFor();
    await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
    const boundary = rows.nth(2).locator('.new-line');
    assert.equal(await page.locator('.new-line:visible').count(), 1);
    assert.equal(await boundary.locator('span').innerText(), '3 new');
    assert.equal(await boundary.locator('small').innerText(), 'you read to 8:38 AM');
    assert.equal(await rows.nth(2).locator('.md-quote').innerText(), 'more about these two');
    assert.equal(await rows.nth(2).locator('.message-lead').count(), 1);
    assert.equal(await page.locator('#thread-people').innerText(), 'maple, you, rowan, sol');
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: 1100 });
      const g = await page.evaluate(async () => {
        await document.fonts.ready;
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const style = selector => getComputedStyle(document.querySelector(selector));
        const before = box('.message-card:nth-child(2) .message-words');
        // The inline span's ink starts below the line box. A zero-width
        // top-aligned marker measures the actual gap to the next line.
        const marker = document.createElement('span');
        marker.style.display = 'inline-block';
        marker.style.verticalAlign = 'top';
        document.querySelector('.md-quote + span').prepend(marker);
        const afterQuote = marker.getBoundingClientRect().top - box('.md-quote').bottom;
        marker.remove();
        return {
          width: innerWidth,
          overflow: document.documentElement.scrollWidth - innerWidth,
          above: box('.new-line').top - before.bottom,
          below: box('.new-line + .message-meta').top - box('.new-line').bottom,
          gap: box('.new-line small').left - box('.new-line span').right,
          title: style('#thread-title').lineHeight,
          people: style('#thread-people').fontSize,
          quote: style('.md-quote').lineHeight,
          quoteHeight: box('.md-quote').height,
          afterQuote,
          lead: style('.message-lead').fontSize,
          open: style('.md-quote').color,
          paragraph: box('.paragraph-break').height,
        };
      });
      assert.equal(g.overflow, 0);
      assert.equal(g.above, 34);
      assert.equal(g.below, 14);
      assert.equal(g.gap, 8);
      assert.equal(g.title, '25px');
      assert.equal(g.people, '13.5px');
      assert.equal(g.quote, '19.6px');
      assert(Math.abs(g.quoteHeight - 19.6) < 1);
      assert.equal(g.afterQuote, 6);
      assert.equal(g.lead, '18px');
      assert.equal(g.paragraph, 9);
      pictures.push(g);
      if (process.env.CLEW_PICTURES) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-threads-' + width + '.png') });
    }
    assert.deepEqual(errors, []);
    return pictures;
  } finally {
    await page.close();
  }
}
