// All IDs, words, dates and counts below belong to this isolated browser.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { dotBytes, dotPicture } from './check-words.mjs';
import { join } from 'node:path';

const samples = new Map([
  [6, { body: 'First note\n\nSecond note\n\nThird note', lines: 2 }],
  [8, { body: 'Local pinned note\n\nLocal source', lines: 1 }],
  [9, { body: '## Heading\n\nNext line', lines: 1 }],
  [10, { body: '## Heading\n\nNext line\nLast line', lines: 2 }],
  [11, { body: '- First item\n- Second item', lines: 1 }],
  [12, { body: '**Bold lead**\n\nSecond note\n\nThird note', lines: 2 }],
  [3, { body: '- A\n- B\n- C\n- D', lines: 2, more: 2 }],
  [1, { body: '- A\n- B\n- C\n- D\n- E\n- F\n- G\n- H', lines: 2, more: 6 }],
  [13, { body: '- First item\n- Second item\n- Third item', lines: 2 }],
  [5, { body: '100. Midweek fruit and vegetable checklist for the new arrivals.\n101. Finished.\n102. Done.', lines: 2, ordered: true }],
  [2, { body: '- First\n100. More\n\nMore words to follow', lines: 2, preview: true }],
  [14, { body: '> 100. More\n> - First\n\nMore words to follow', lines: 2, preview: true }],
]);

// Partial messages keep several rows in one list, also inside quotes.
// Measure the glyphs as well as the marker box to catch text overflow.
function previewMarkers(words) {
  const box = words.getBoundingClientRect();
  return Array.from(words.querySelectorAll('.md-marker'), marker => {
    const range = document.createRange();
    range.selectNodeContents(marker);
    const ink = range.getBoundingClientRect();
    const slot = marker.getBoundingClientRect();
    return { text: marker.textContent, width: slot.width, quoted: !!marker.closest('.md-quote'),
      fits: ink.width > 0 && ink.left >= slot.left - .5 && ink.right <= slot.right + .5 &&
        ink.left >= box.left && ink.bottom <= box.top + words.clientHeight + .5 };
  });
}

// Check the ink against the actual clip edge, excluding the transparent
// bottom border. A correctly sized bubble can still cut through its text.
function lineBounds(words) {
  const top = words.getBoundingClientRect().top;
  const passages = Array.from(words.children, passage => {
    const range = document.createRange();
    const item = passage.querySelector('.md-item-words');
    range.selectNodeContents(item ?? passage);
    // A wrapped item can occupy both visible lines. WebKit may return
    // several rectangles on the same line when it draws the ellipsis.
    const rects = Array.from(range.getClientRects());
    const lines = item ? rects.filter((r, i) => !i || r.top !== rects[i - 1].top) : rects.slice(0, 1);
    return lines.map(r => ({ top: r.top - top, bottom: r.bottom - top, left: r.left }));
  });
  const gap = words.querySelector('.paragraph-break');
  return {
    rows: passages.flat(), wrapped: passages[0].length > 1, count: passages.length,
    edge: words.clientHeight, text: words.textContent,
    line: parseFloat(getComputedStyle(words).lineHeight),
    inlineBreak: gap && getComputedStyle(gap).display === 'inline',
  };
}

export async function checkFolds(browser, origin) {
  const results = [];
  for (const width of [1440, 1280, 390]) {
    const phone = width === 390;
    await checkDisclosure(browser, origin, width);
    await checkBlocks(browser, origin, width);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
      hasTouch: phone, reducedMotion: width === 1440 ? 'no-preference' : 'reduce' });
    page.setDefaultTimeout(5000);
    const total = Promise.withResolvers();
    const visits = watchPage(page);
    let destination;
    const id = n => n === 19 && destination ? destination : 'm-' + n.toString(16).padStart(32, '0');
    const lines = 'One board\nTwo posts\nThree planks';
    const card = n => page.locator('.message-card[data-id="' + id(n) + '"]');
    const light = async n => card(n).evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    const words = n => card(n).locator('.message-words');
    const row = page.locator('#messages button.stack-run');
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    let requests = 0, instance, commit, acrossDays = false;
    const old = new Date();
    old.setDate(old.getDate() - 2);
    old.setHours(9, 2, 0, 0);
    try {
      await page.route(origin + '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (args.topic_id !== 'orchard') return route.continue();
        if (name === 'topic_messages' && args.exchange_layout) {
          requests++;
          assert.equal(args.limit, 1);
          assert.equal(args.dossier_id, id(1));
          await total.promise;
          return route.fulfill({ json: { instance_id: instance, commit_seq: commit,
            reply_total: 18, items: [] } });
        }
        if (name !== 'topic_opening') return route.continue();
        const response = await route.fetch(), json = await response.json();
        json.feed = expandPositions(json.feed);
        const feed = json.feed, first = feed.items[0];
        destination ??= feed.items.reduce((a, b) => a.seq > b.seq ? a : b).id;
        instance = feed.instance_id;
        commit = json.commit_seq;
        const start = new Date().setHours(9, 2, 0, 0);
        feed.items = Array.from({ length: 19 }, (_, i) => {
          const n = i + 1;
          const sample = acrossDays ? samples.get(n) : null;
          const author_id = n === 16 ? 'reader' : n === 14 || n % 2 ? 'maple' : 'rowan';
          return { ...first, seq: n, id: id(n), author_id, author_kind: n === 16 ? 'human' : 'agent',
            reply_to: i ? id(1) : null, reply_basis: null, sent_ms: (acrossDays && n <= 2 ? +old : start) + i * 60000, unread: n >= 18,
            acts: { ...first.acts, starred: n === 4, folded: !!sample }, question: n === 7 ? { waiting_on: ['reader'] } : null,
            stack_position: { ...first.stack_position, root_id: id(1), member_count: undefined },
            body: n === 15 ? '> Older suggestion\n\nKeep the maple.\n\nTake out the oak.' :
              n === 17 ? 'Top\nBottom' : n === 19 ? 'Ready.' : sample?.body ?? lines, preview: !!sample?.preview };
        });
        feed.newest_seq = 19;
        feed.dossiers = [{ root_id: id(1), message_cursor: 2 }];
        await route.fulfill({ response, json });
      });
      await visits.goto(origin + '/clew/?topic=orchard');
      await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
      await row.waitFor();
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      await frames();
      assert.equal(await row.locator('strong').textContent(), 'Earlier messages');
      const handle = await row.elementHandle();
      const rect = await row.boundingBox();
      assert(Math.abs(rect.height - 44.5) < 1);
      const firstY = (await words(4).boundingBox()).y;
      const hit = async open => {
        const x = rect.x + 50, y = rect.y + 21;
        if (phone) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        await frames();
        assert.equal(await handle.getAttribute('aria-expanded'), String(open));
        assert.equal((await row.boundingBox()).y, rect.y);
        assert(await handle.evaluate((node, p) => node.contains(document.elementFromPoint(p.x, p.y)), { x, y }));
        assert.equal(await card(1).isVisible(), open);
      };
      await hit(true);
      await hit(false);
      total.resolve();
      await row.getByText('12 earlier messages', { exact: true }).waitFor();
      await frames();
      assert.equal((await words(4).boundingBox()).y, firstY);
      assert.equal(await page.locator('.message-card:visible').count(), 7);
      assert.equal(await card(7).isVisible(), true);
      assert.equal(await card(15).getAttribute('data-fold-lines'), 'intro');
      assert.equal(await words(15).locator('.md-quote').isVisible(), false);
      assert.equal((await words(15).boundingBox()).height, 45);
      assert.equal(await card(15).locator('.message-name').innerText(), 'maple');
      for (const n of [4, 7, 16, 18, 19]) assert.equal(await card(n).getAttribute('data-fold-lines'), null);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      const capture = async part => {
        if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
          browser.browserType().name() + '-' + part + '-' + width + '.png') });
      };
      await page.mouse.move(1, 1);
      assert.equal(await card(4).locator('.message-day').innerText(), 'Today');
      assert.equal(await row.locator('span').innerText(), '9:02 AM to 9:15 AM');
      await capture('fold');
      await hit(true);
      assert.equal(await row.locator('span').textContent(), '');
      assert.equal(await card(1).locator('.message-day').innerText(), 'Today');
      assert.equal(await page.locator('.history-gap:visible').count(), 0);
      await capture('open');
      await hit(false);
      assert.equal(requests, 1);
      if (width === 1280) {
        // A short viewport lets us reach the end with all history off screen.
        // Check after the 250 ms idle period, including inhibited closes.
        await page.setViewportSize({ width, height: 380 });
        await row.click();
        const idle = async (n, expected) => {
          await words(n).evaluate(node => node.scrollIntoView({ block: 'center' }));
          await frames();
          const top = (await words(n).boundingBox()).y;
          await page.waitForTimeout(360);
          assert.equal(await row.getAttribute('aria-expanded'), String(expected));
          assert.equal(await card(1).isVisible(), expected);
          assert.equal((await words(n).boundingBox()).y, top);
        };
        await idle(8, true);
        // Hiding history to write must not count as scrolling to its end.
        const beforeNew = (await words(8).boundingBox()).y;
        await page.keyboard.press('Alt+d');
        const newThread = page.getByRole('textbox', { name: 'Write a new thread' });
        await newThread.waitFor();
        assert(await row.isHidden());
        await page.locator('#reply [data-add]').focus();
        await page.waitForTimeout(360);
        assert.equal(await row.getAttribute('aria-expanded'), 'true');
        // Refocus and close in one task. A native WebKit focus scroll
        // previously ran after the old reading position was restored.
        await newThread.evaluate(field => {
          field.focus();
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await page.locator('#reply[data-journal=ready] textarea[aria-label="Write a reply"]').waitFor();
        await frames();
        assert.equal(await row.getAttribute('aria-expanded'), 'true');
        assert.equal((await words(8).boundingBox()).y, beforeNew);
        await page.waitForTimeout(360);
        assert.equal(await row.getAttribute('aria-expanded'), 'true');
        assert.equal((await words(8).boundingBox()).y, beforeNew);
        assert(await page.locator('#new-thread').evaluate(node => document.activeElement === node));
        await words(8).evaluate(node => getSelection().selectAllChildren(node));
        await idle(19, true);
        await page.evaluate(() => getSelection().removeAllRanges());
        const writer = page.locator('#reply textarea');
        await writer.focus();
        await page.locator('#reply[data-writing]').waitFor();
        assert.equal(await page.locator('#reply').getAttribute('data-reply-target'), id(19));
        await frames();
        await idle(8, true);
        await idle(19, true);
        await writer.press('Escape');
        await page.locator('#reply[data-writing]').waitFor({ state: 'detached' });
        await light(8);
        await card(8).locator('.message-actions').press('Enter');
        const foldAction = page.locator('.fold-menu button').first();
        await foldAction.waitFor();
        await idle(19, true);
        assert(await foldAction.isVisible());
        await page.keyboard.press('Escape');
        assert.equal(await foldAction.isVisible(), false);
        assert(await card(8).locator('.message-actions').evaluate(node => node === document.activeElement));
        await words(8).dblclick();
        await page.locator('.fold-reader[open]').waitFor();
        await page.evaluate(() => getSelection().removeAllRanges());
        await idle(19, true);
        await page.keyboard.press('Escape');
        await page.locator('.fold-reader').waitFor({ state: 'hidden' });
        await page.evaluate(() => { getSelection().removeAllRanges(); document.activeElement.blur(); });
        await idle(8, true);
        await idle(19, false);
        await page.setViewportSize({ width, height: 980 });
      }
      await page.evaluate(key => { document.getElementById('reply').dataset.replyTarget = key; }, id(3));
      await card(3).waitFor();
      assert.equal(await row.locator('strong').textContent(), '11 earlier messages');
      await words(3).evaluate(node => node.scrollIntoView({ block: 'center' }));
      await frames();
      await page.evaluate(() => { delete document.getElementById('reply').dataset.replyTarget; });
      await page.waitForTimeout(350);
      assert(await card(3).isVisible(), 'Releasing a reply target hid a visible message');
      await row.click();
      await row.click();
      await card(3).waitFor({ state: 'hidden' });
      const press = node => phone ? node.tap() : node.click();
      const fold = n => card(n).locator('.message-fold');
      const centered = async n => {
        await words(n).evaluate(el => el.scrollIntoView({ block: 'center' }));
        await frames();
        return (await words(n).boundingBox()).y;
      };
      const fixed = async (n, y) => {
        await frames();
        assert(Math.abs((await words(n).boundingBox()).y - y) <= 1, 'fold shifted message ' + n);
      };
      const introY = await centered(15);
      assert.equal(await fold(15).getAttribute('aria-expanded'), 'false');
      assert.equal(await fold(15).getAttribute('aria-label'), 'Open folded message, 2 more lines');
      assert(await card(15).evaluate(el => {
        const bubble = el.querySelector('.message-bubble'), row = bubble.querySelector('.message-fold');
        const range = document.createRange();
        range.selectNodeContents(bubble);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const text = selection.toString();
        selection.removeAllRanges();
        return getComputedStyle(row, '::after').content.includes('2 more lines') &&
          text.includes('Keep the maple') && !text.includes('more lines') && !text.includes('…') && !row.textContent;
      }));
      await press(words(15));
      assert.equal(await card(15).getAttribute('data-fold-lines'), null);
      await fixed(15, introY);
      assert.equal(await fold(15).getAttribute('aria-label'), 'Fold');
      assert(await words(15).locator('.md-quote').isVisible());
      await press(fold(15));
      await fixed(15, introY);
      assert.equal(await card(15).getAttribute('data-fold-lines'), 'intro');
      assert.equal(await fold(15).getAttribute('aria-expanded'), 'false');
      await centered(18);
      await press(words(18));
      assert(await card(18).evaluate(el => el.classList.contains('lit')));
      assert.equal(await card(18).locator('.message-bar button:visible').count(), 5);
      await press(words(18));
      assert.equal(await card(18).getAttribute('data-fold-lines'), null);
      assert.equal(await fold(18).count(), 0, 'ordinary open text gained a Fold control');
      await light(18);
      await page.keyboard.press('x');
      assert.equal(await card(18).getAttribute('data-fold-lines'), '2');
      assert.equal((await words(18).boundingBox()).height, 69);
      assert.equal(await fold(18).getAttribute('data-label'), '1 more line');
      await press(fold(18));
      assert.equal(await card(18).getAttribute('data-fold-lines'), null);
      await press(words(18));
      assert.equal(await fold(18).getAttribute('aria-expanded'), 'true');
      await light(18);
      await page.keyboard.press('x');
      assert.equal(await card(18).getAttribute('data-fold-lines'), '2');
      await page.keyboard.press('x');
      assert.equal(await card(18).getAttribute('data-fold-lines'), null);
      const menu = async n => {
        await light(n);
        const control = card(n).locator('.message-actions');
        await control.focus();
        await control.press('Enter');
        await page.locator('.fold-menu button').first().click();
      };
      const peerPlaces = await card(18).locator('.message-bar :is([data-action=reply],[data-action=pin],[data-action=more])')
        .evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().x));
      if (phone) await words(16).tap();
      else {
        await light(16);
        assert.deepEqual(await card(16).evaluate(el =>
          [getComputedStyle(el).outlineStyle, getComputedStyle(el.querySelector('.message-words')).outlineWidth]),
        ['none', '2px']);
      }
      const own = card(16).locator('.message-bar');
      assert.deepEqual(await own.locator('button:visible').evaluateAll(nodes => nodes.map(n => n.dataset.action)),
        ['reply', 'pin', 'more']);
      const box = await own.boundingBox(), bounds = await words(16).boundingBox();
      if (phone) {
        const places = await own.locator('button:visible').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().x));
        assert.deepEqual(places, peerPlaces);
      } else {
        assert.equal(box.x + box.width + 6, bounds.x);
        assert.equal(box.y, bounds.y);
      }
      await capture('own-bar');
      await menu(16);
      await menu(17);
      assert.equal((await words(16).boundingBox()).height, 69);
      assert.equal((await words(17).boundingBox()).height, 45);
      await page.evaluate(() => document.activeElement.blur());
      await row.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await frames();
      await centered(16);
      await capture('folded-messages');
      if (phone) {
        await words(17).tap();
        assert.equal(await card(17).getAttribute('data-fold-lines'), null);
      }
      else await words(17).hover();
      const action = card(17).locator('.message-actions');
      const control = await action.boundingBox(), bubble = await words(17).boundingBox();
      const bar = await card(17).locator('.message-bar').boundingBox();
      if (phone) {
        assert(control.width >= 44 && control.height >= 44);
        assert.equal(bar.y + bar.height, 844);
        assert.equal(bar.width, width);
      } else {
        assert.equal(control.width, 32);
        assert.equal(control.height, 26);
        assert.equal(bar.y, bubble.y);
        assert.equal(bar.x, bubble.x + bubble.width + 6);
      }
      assert.equal(await action.evaluate(el => getComputedStyle(el).opacity), '1');
      assert.equal(await page.locator('.message-actions').evaluateAll(nodes =>
        nodes.filter(node => node.getClientRects().length && getComputedStyle(node).opacity === '1').length), 1);
      await capture('lit');
      await page.mouse.move(1, 1);
      if (phone) await words(19).tap();
      else await light(19);
      await capture('one-word');
      if (!phone) {
        const wide = card(19).locator('.message-bubble');
        await wide.evaluate(node => { node.style.width = '340px'; });
        await frames();
        const rect = await wide.boundingBox(), corner = await wide.locator('.message-bar').boundingBox();
        assert.equal(rect.width, 340);
        assert.equal(corner.y + corner.height, rect.y - 6);
        assert.equal(corner.x + corner.width, rect.x + rect.width);
        await wide.evaluate(node => { node.style.width = ''; });
        await frames();
      }
      await menu(19);
      assert.equal(await card(19).getAttribute('data-fold-lines'), null);
      await menu(4);
      assert.equal(await page.locator('.fold-note').innerText(), 'A starred message stays open');
      if (!phone) {
        // This synthetic message has no Core reply target. Let Reader's
        // editor lookup settle before Escape, so the reload cannot cancel it.
        const editor = page.waitForResponse(response => response.url() === origin + '/api/view' &&
          response.request().postDataJSON().name === 'editor_state');
        await words(16).dblclick();
        await page.getByRole('dialog', { name: 'Reader' }).waitFor();
        assert.equal(await (await editor).finished(), null);
        assert((await page.locator('.fold-reader').textContent()).includes('Three planks'));
        assert.equal(await card(16).getAttribute('data-fold-lines'), '2');
        await page.keyboard.press('Escape');
      }
      acrossDays = true;
      await page.waitForLoadState('networkidle');
      await visits.reload();
      await words(16).waitFor();
      await row.evaluate(el => el.scrollIntoView({ block: 'start' }));
      assert.equal(await card(16).getAttribute('data-fold-lines'), '2');
      // Restoring a reading line inside history can reopen the group.
      // The day and range belong to its closed state.
      await row.locator('strong').filter({ hasText: /12 earlier messages$/ }).waitFor();
      // On the second visit, open history to check the saved folds before
      // overriding each one twice with the keyboard.
      if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
      await page.evaluate(() => document.fonts.ready);
      for (const [n, sample] of samples) {
        await light(n);
        const text = await words(n).textContent();
        for (const path of ['Core', 'manual']) {
          if (path === 'manual') await page.keyboard.press('x');
          assert.equal(await card(n).getAttribute('data-fold-lines'), String(sample.lines), path + ' ' + sample.body);
          if (sample.more) assert.equal(await fold(n).getAttribute('data-label'), sample.more + ' more lines');
          if (sample.preview) {
            const markers = await words(n).evaluate(previewMarkers);
            const quoted = sample.body.startsWith('>');
            assert.deepEqual(markers.map(m => m.text), quoted ? ['100.', '•'] : ['•', '100.']);
            const [bullet, number] = quoted ? markers.reverse() : markers;
            assert.equal(number.quoted, quoted);
            assert(number.fits && number.width > bullet.width, path + ' clipped or shared the width of 100.');
            await page.keyboard.press('x');
            assert.equal(await card(n).getAttribute('data-fold-lines'), null);
            assert.equal(await words(n).textContent(), text);
            assert(await words(n).locator('.message-more').isVisible());
            continue;
          }
          const { rows, wrapped, count, inlineBreak, edge, line } = await words(n).evaluate(lineBounds);
          if (sample.ordered && phone) assert(wrapped, 'Expected a wrapped 100. item');
          assert.equal(count, sample.body.split(/\n+/).length);
          if (wrapped) assert(Math.abs(rows[1].left - rows[0].left) < 0.5, path + ' shifted the continuation of 100.');
          assert(rows[sample.lines - 1].bottom <= edge, path + ' clipped ' + sample.body);
          assert(Math.abs(rows[1].top - rows[0].top - line) < 0.5, 'Expected consecutive lines');
          if (rows.length > sample.lines) {
            assert(rows[sample.lines].top >= edge);
            // WebKit omits the ellipsis across a block paragraph break.
            if (inlineBreak !== null) assert(inlineBreak, path + ' lost paragraph ellipsis');
          }
          await page.keyboard.press('x');
          assert.equal(await card(n).getAttribute('data-fold-lines'), null);
          const open = await words(n).evaluate(lineBounds);
          assert.equal(open.text, text);
          if (open.wrapped) assert(Math.abs(open.rows[1].left - open.rows[0].left) < 0.5);
          assert(open.rows.at(-1).bottom <= open.edge);
          assert(open.edge > edge);
        }
      }
      if (await row.getAttribute('aria-expanded') === 'true') await row.click();
      assert.equal(await row.locator('strong').textContent(), '12 earlier messages');
      assert.equal(await row.locator('span').innerText(), 'since ' +
        old.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
      assert.equal(await card(4).locator('.message-day').innerText(), 'Today');
      await row.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.mouse.move(1, 1);
      await frames();
      await capture('days');

      assert.deepEqual(visits.failures(), []);
      results.push({ width, height: rect.height, pointerShift: 0, countShift: 0, phone, reader: !phone });
    } catch (error) {
      console.error('folds', width, requests, visits.failures(), await page.locator('body').innerText().then(s => s.slice(0, 250)));
      throw error;
    } finally {
      total.resolve();
      await page.close();
    }
  }
  return results;
}

// Keep these examples on a fresh page, separate from history restoration.
async function checkDisclosure(browser, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 }, hasTouch: phone });
  page.setDefaultTimeout(6000);
  const visits = watchPage(page);
  const card = n => page.locator('#messages > .message-card').nth(n);
  const words = n => card(n).locator('.message-words');
  const fold = n => card(n).locator('.message-fold');
  const press = el => phone ? el.tap() : el.click();
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const capture = async name => {
    if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
      browser.browserType().name() + '-' + name + '-' + width + '.png') });
  };
  let instance;
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
      const response = await route.fetch(), json = await response.json();
      instance = json.instance_id;
      json.feed = expandPositions(json.feed);
      const feed = json.feed, [peer, own, last, short, brief] = [...feed.items].sort((a, b) => a.seq - b.seq);
      const notes = ['The first six are secure.', 'Two shackles were worn.', 'I replaced both.',
        'I wrote down the sizes.', 'Three moorings still need chain.', 'Twelve metres each.',
        'The supplier has it in stock.', 'The truck leaves at nine.', 'Fitting will take one day.',
        'The crew can stay late.', 'I’ll check again at dusk.'];
      Object.assign(peer, { author_id: 'maple', body: 'Six of nine moorings are done, and the last three wait on chain.\n\n' + notes.join('\n') });
      Object.assign(own, { author_id: 'reader', author_kind: 'human', attachments: [dotPicture],
        body: 'Can the east pier open Friday?\nShould we tell the ferry crew\nto wait until Saturday?\nThey need a day’s notice.\nI can call them today.\nHere’s the pier.' });
      Object.assign(last, { author_id: 'maple', body: 'Tap either image below.\n\n' + notes.slice(0, 9).join('\n'),
        attachments: [{ ...dotPicture, id: 'east' }, { ...dotPicture, id: 'west' }] });
      Object.assign(short, { author_id: 'reader', author_kind: 'human',
        body: 'I’ll meet the crew after the morning crossing.' });
      Object.assign(brief, { author_id: 'maple', body: 'The boat is ready.\n\nWe sail at nine.', attachments: [] });
      feed.items = [peer, own, last, short, brief];
      for (const item of feed.items) {
        item.stack_position = { ...item.stack_position, root_id: peer.id, name: null };
        item.reply_to = item === peer ? null : peer.id;
        item.unread = item.preview = false;
        item.acts = { folded: item === own || item === short };
      }
      feed.newest_seq = brief.seq;
      feed.dossiers = [{ root_id: peer.id, reply_total: 4, message_cursor: null }];
      await route.fulfill({ response, json });
    });
    let reads = 0;
    await page.route(origin + '/api/media/read', route => {
      reads++;
      return route.fulfill({ body: dotBytes, contentType: 'image/png', headers: {
        'X-AIM-Media': JSON.stringify({ ...dotPicture, instance_id: instance, media_id: dotPicture.id }),
      } });
    });
    await visits.goto(origin + '/clew/?topic=orchard');
    await fold(0).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await frames();
    assert.equal(await fold(0).getAttribute('data-label'), '11 more lines');
    assert.equal(await fold(1).getAttribute('data-label'), '4 more lines, 1 picture');
    assert(await words(1).locator('.message-picture').isHidden());
    assert.equal(await fold(2).getAttribute('data-label'), '9 more lines, 2 pictures');
    assert.equal(reads, 0);
    await capture('disclosure');
    // Keyboard focus belongs outside a whole message and inside its Fold row.
    for (const [n, author] of [[0, 'peer'], [1, 'own']]) {
      await card(1 - n).evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
      await page.keyboard.press(n ? 'ArrowDown' : 'ArrowUp');
      await frames();
      assert(await card(n).evaluate(el => {
        const bubble = el.querySelector('.message-bubble'), box = getComputedStyle(bubble);
        return el.matches(':focus-visible') && box.outlineWidth === '2px' && box.outlineOffset === '2px' &&
          box.marginBottom === '0px' && getComputedStyle(bubble, '::after').content === 'none';
      }), author + ' message has a second edge or lost its focus ring');
      await capture(author + '-card');
      await fold(n).focus();
      await frames();
      assert(await fold(n).evaluate(row => {
        const style = getComputedStyle(row), box = getComputedStyle(row.parentElement);
        return row.matches(':focus-visible') && style.outlineWidth === '2px' &&
          parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth) &&
          style.borderBottomLeftRadius === box.borderBottomLeftRadius &&
          style.borderBottomRightRadius === box.borderBottomRightRadius &&
          style.borderTopWidth === '1px' && getComputedStyle(row, '::before').borderRightWidth === '2px';
      }), author + ' Fold row lost its inset ring, divider or chevron');
      await capture(author + '-row');
    }
    assert.equal(await card(4).getAttribute('data-fold-lines'), null);
    assert.equal(await fold(4).count(), 0, 'one hidden line should stay open automatically');
    await words(4).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frames();
    await capture('two-paragraphs');
    // Answer and subject controls follow the mapped words in the same
    // bubble. Their heights must not inflate the count of hidden text.
    await words(4).evaluate(el => {
      for (const kind of ['message-answered-in', 'message-subject']) {
        const link = document.createElement('a');
        link.className = kind + ' md-block';
        link.href = '#details';
        link.textContent = 'Details';
        el.append(link);
      }
    });
    await card(4).evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    await page.keyboard.press('x');
    assert.equal(await fold(4).getAttribute('data-label'), '1 more line');
    const actions = words(4).locator('.message-answered-in, .message-subject');
    assert.equal(await actions.evaluateAll(nodes => nodes.filter(el => el.getClientRects().length).length), 0);
    await press(fold(4));
    assert.equal(await actions.evaluateAll(nodes => nodes.filter(el => el.getClientRects().length).length), 2);
    await words(1).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frames();
    const y = (await words(1).boundingBox()).y;
    await press(fold(1));
    await words(1).locator('img').waitFor();
    await frames();
    assert(Math.abs((await words(1).boundingBox()).y - y) <= 1);
    assert.equal(reads, 1);
    assert.equal(await fold(1).getAttribute('aria-label'), 'Fold');
    await capture('disclosure-open');
    await press(fold(1));
    assert.equal(await fold(1).getAttribute('data-label'), '4 more lines, 1 picture');
    if (width === 1280) {
      await page.setViewportSize({ width: 240, height: 844 });
      await frames();
      assert.match(await fold(1).getAttribute('data-label'), /^[5-9] more lines, 1 picture$/);
      await page.setViewportSize({ width, height: 980 });
      await frames();
      assert.equal(await fold(1).getAttribute('data-label'), '4 more lines, 1 picture');
    }
    if (phone) {
      await fold(3).tap();
      assert.equal(await fold(3).getAttribute('aria-expanded'), 'true');
      await page.setViewportSize({ width: 1440, height: 980 });
      await fold(3).waitFor({ state: 'detached' });
      await page.setViewportSize({ width, height: 844 });
      await fold(3).waitFor();
      assert.equal(await fold(3).getAttribute('aria-expanded'), 'true');
    }
    for (const key of ['Enter', 'Space']) {
      await fold(0).press(key);
      assert(await card(0).evaluate(el => document.activeElement === el));
      assert.equal(await fold(0).getAttribute('aria-expanded'), 'true');
      await page.keyboard.press('x');
      assert.equal(await fold(0).getAttribute('data-label'), '11 more lines');
    }
    await press(fold(0));
    await frames();
    if (phone) assert(await fold(0).evaluate(el => {
      const transparent = getComputedStyle(el).backgroundColor;
      return transparent === 'rgba(0, 0, 0, 0)' || transparent === 'transparent';
    }), 'a touch left the Fold button shaded');
    // Capture the resting row after Chromium's native tap feedback fades.
    if (phone && process.env.CLEW_PICTURES) await page.waitForTimeout(350);
    await capture('intro-open');
    // Complete the first visit's secondary reads before testing the saved
    // choice. Keep watchPage active across both documents.
    await page.waitForLoadState('networkidle');
    await visits.reload();
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    assert.equal(await fold(0).getAttribute('aria-expanded'), 'true');
    await press(fold(0));
    assert.equal(await card(0).getAttribute('data-fold-lines'), 'intro');
    assert.equal(await fold(0).getAttribute('data-label'), '11 more lines');
    assert.deepEqual(visits.failures(), []);
  } finally {
    await page.close();
  }
}

// The same two-line preview must work with different line heights,
// padding, borders and wrapping. Check what is hidden against the open text.
async function checkBlocks(browser, origin, width) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 980 }, hasTouch: width === 390 });
  page.setDefaultTimeout(6000);
  const visits = watchPage(page);
  const table = '| Dock | Note |\n| --- | --- |\n| East | Open |\n| West | Closed |\n| South | ';
  const samples = [
    '```\nconst ready = true;\n```',
    '```\none\ntwo\nthree\nfour\n```',
    table + 'Open |',
    table + 'Wait for a call from the morning crew before unloading the first boat. |',
    '```\none\ntwo\n```',
    '```\n' + 'const order = 123; '.repeat(15) + '\n```',
  ];
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
      const response = await route.fetch(), json = await response.json();
      json.feed = expandPositions(json.feed);
      const { feed } = json;
      feed.items = feed.items.sort((a, b) => a.seq - b.seq).slice(0, samples.length);
      const root = feed.items[0].id;
      for (const [i, item] of feed.items.entries()) {
        Object.assign(item, { author_id: 'reader', author_kind: 'human', body: samples[i], reply_to: i ? root : null,
          reply_basis: null, attachments: [], acts: {}, unread: false, preview: false,
          stack_position: { ...item.stack_position, root_id: root, name: null } });
      }
      feed.newest_seq = feed.items.at(-1).seq;
      feed.dossiers = [{ root_id: root, reply_total: samples.length - 1, message_cursor: null }];
      await route.fulfill({ response, json });
    });
    await visits.goto(origin + '/clew/?topic=orchard');
    const cards = page.locator('#messages > .message-card');
    await cards.nth(3).locator('.md-table').waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [i, body] of samples.entries()) {
      const card = cards.nth(i);
      const block = card.locator(body.startsWith('|') ? '.md-table' : '.md-pre');
      const visibleLines = () => block.evaluate(el => {
        const words = el.closest('.message-words');
        const bottom = words.getBoundingClientRect().top + words.clientHeight;
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), tops = new Set();
        for (let node; (node = text.nextNode());) {
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) if (rect.width && rect.bottom <= bottom + .5) tops.add(Math.round(rect.top));
        }
        return tops.size;
      });
      const lines = await visibleLines();
      if (i === 3 && width === 390) assert(lines > 4, 'expected a wrapped table cell');
      else if (i < 3) assert.equal(lines, i ? 4 : 1);
      await card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
      const fold = card.locator('.message-fold');
      await page.keyboard.press('x');
      if (i === 0 || i === 5) {
        assert.equal(lines, 1);
        if (i === 5) assert(await block.evaluate(el => el.scrollWidth > el.clientWidth));
        assert.equal(await fold.count(), 0, 'one line of code has nothing to hide');
        continue;
      }
      const label = lines === 2 ? '1 more line' : (lines - 2) + ' more lines';
      assert.equal(await fold.getAttribute('data-label'), label, body);
      assert.equal(await visibleLines(), lines === 2 ? 1 : 2, 'fit the preview above the disclosure for ' + body);
      if (i === 4) {
        assert.equal(lines, 2);
        assert(await card.locator('.fence-copy').evaluate(button => {
          const words = button.closest('.message-words');
          return button.getBoundingClientRect().bottom <= words.getBoundingClientRect().top + words.clientHeight;
        }), 'a one-line preview clipped Copy');
      }
      await page.keyboard.press('x');
      assert.equal(await visibleLines(), lines, 'restore every line');
      await page.keyboard.press('x');
      assert.equal(await fold.getAttribute('data-label'), label, body);
    }
    if (process.env.CLEW_PICTURES) {
      await cards.last().evaluate(el => el.blur());
      await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        browser.browserType().name() + '-blocks-' + width + '.png') });
    }
    assert.deepEqual(visits.failures(), []);
  } finally {
    await page.close();
  }
}
