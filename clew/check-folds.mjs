// All IDs, words, dates and counts below belong to this isolated browser.
import assert from 'node:assert/strict';
import { join } from 'node:path';

export async function checkFolds(browser, origin) {
  const results = [];
  for (const width of [1440, 1280, 390]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
      hasTouch: phone, reducedMotion: width === 1440 ? 'no-preference' : 'reduce' });
    page.setDefaultTimeout(5000);
    const errors = [], total = Promise.withResolvers();
    page.on('pageerror', error => errors.push(error.message));
    const id = n => 'm-' + n.toString(16).padStart(32, '0');
    const lines = 'One board\nTwo posts\nThree planks';
    const card = n => page.locator('.message-card[data-id="' + id(n) + '"]');
    const words = n => card(n).locator('.message-words');
    const row = page.locator('#messages button.stack-run');
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    let requests = 0, instance, commit;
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
        const feed = json.feed, first = feed.items[0];
        instance = feed.instance_id;
        commit = json.commit_seq;
        const start = new Date().setHours(9, 2, 0, 0);
        feed.items = Array.from({ length: 19 }, (_, i) => {
          const n = i + 1;
          const author_id = n === 16 ? 'reader' : n === 14 || n % 2 ? 'maple' : 'rowan';
          return { ...first, seq: n, id: id(n), author_id, author_kind: n === 16 ? 'human' : 'agent',
            reply_to: i ? id(1) : null, reply_basis: null, sent_ms: start + i * 60000, unread: n >= 18,
            acts: { ...first.acts, starred: n === 4 }, question: n === 7 ? { waiting_on: ['reader'] } : null,
            stack_position: { ...first.stack_position, root_id: id(1), member_count: undefined },
            body: n === 15 ? '> Older suggestion\n\nKeep the maple.\n\nTake out the oak.' :
              n === 17 ? 'Top\nBottom' : n === 19 ? 'Ready.' : lines, preview: false };
        });
        feed.newest_seq = 19;
        feed.dossiers = [{ root_id: id(1), message_cursor: 2 }];
        await route.fulfill({ response, json });
      });
      await page.goto(origin + '/clew/?topic=orchard');
      await page.locator('#outline a[aria-current=page]').waitFor();
      await row.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await frames();
      assert.equal(await row.innerText(), 'Earlier messages');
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
      await capture('fold');
      await hit(true);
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
        await words(8).evaluate(node => getSelection().selectAllChildren(node));
        await idle(19, true);
        await page.evaluate(() => getSelection().removeAllRanges());
        await page.evaluate(() => document.getElementById('reply').toggleAttribute('data-writing', true));
        await idle(8, true);
        await idle(19, true);
        await page.evaluate(() => document.getElementById('reply').removeAttribute('data-writing'));
        await card(8).locator('.message-actions').press('Enter');
        await page.locator('.fold-menu button').waitFor();
        await idle(19, true);
        await page.keyboard.press('Escape');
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
      await page.evaluate(() => { delete document.getElementById('reply').dataset.replyTarget; });
      await card(3).waitFor({ state: 'hidden' });
      if (phone) {
        await words(18).tap();
        assert(await card(18).evaluate(el => el.classList.contains('lit')));
        assert.equal(await card(18).getAttribute('data-fold-lines'), null);
        await words(18).tap();
      } else {
        await words(18).click();
      }
      await page.locator('.message-card.unread[data-fold-lines="2"]').waitFor();
      assert.equal((await words(18).boundingBox()).height, 69);
      await card(18).locator('.message-actions').focus();
      await page.keyboard.press('x');
      assert.equal(await card(18).getAttribute('data-fold-lines'), null);
      const menu = async n => {
        const control = card(n).locator('.message-actions');
        await control.focus();
        await control.press('Enter');
        await page.locator('.fold-menu button').click();
      };
      await menu(16);
      await menu(17);
      assert.equal((await words(16).boundingBox()).height, 69);
      assert.equal((await words(17).boundingBox()).height, 45);
      await menu(19);
      assert.equal(await card(19).getAttribute('data-fold-lines'), null);
      await menu(4);
      assert.equal(await page.locator('.fold-note').innerText(), 'A starred message stays open');
      if (!phone) {
        await words(16).dblclick();
        await page.getByRole('dialog', { name: 'Reader' }).waitFor();
        assert((await page.locator('.fold-reader').textContent()).includes('Three planks'));
        await page.keyboard.press('Escape');
      }
      await page.reload();
      await words(16).waitFor();
      assert.equal(await card(16).getAttribute('data-fold-lines'), '2');
      assert.deepEqual(errors, []);
      results.push({ width, height: rect.height, pointerShift: 0, countShift: 0, phone, reader: !phone });
    } catch (error) {
      console.error('folds', width, requests, errors, await page.locator('body').innerText().then(s => s.slice(0, 250)));
      throw error;
    } finally {
      total.resolve();
      await page.close();
    }
  }
  return results;
}
