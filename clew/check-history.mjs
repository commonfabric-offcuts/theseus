import assert from 'node:assert/strict';
import { join } from 'node:path';
import { expandPositions } from '../web/dossier-positions.mjs';

// Keep one complete browser-to-Core check. A stub can accept a shape
// the dossier endpoint refuses, or hide a cursor ordering mistake.
async function checkBoardPage(browser, origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await page.goto(origin + '/clew/?topic=harbor');
    await page.locator('#outline a[aria-current=page]').waitFor();
    const host = page.locator('#messages'), rows = host.locator('.message-card');
    const root = await host.getAttribute('data-thread-id');
    const initial = await rows.count();
    const result = page.waitForResponse(response => {
      if (response.url() !== origin + '/api/view') return false;
      const { name, args } = response.request().postDataJSON();
      return name === 'topic_messages' && args.dossier_id === root && !!args.cursor;
    });
    const folded = host.locator('button.stack-run');
    const trigger = await folded.isVisible() ? folded : page.locator('#earlier');
    await trigger.click();
    const response = await result, body = expandPositions(await response.json());
    assert.equal(response.status(), 200);
    assert(!body.error && body.items.length > 0);
    assert(body.items.every(item => item.stack_position.root_id === root));
    await host.locator('[data-id="' + body.items[0].id + '"]').waitFor({ state: 'attached' });
    assert(await rows.count() > initial);
    return { initial, retained: await rows.count(), core: response.status() };
  } finally {
    await page.close();
  }
}

// Supply long and short threads to the real entry, with no other reader's
// text. Only this isolated page sees the synthetic history responses.
export async function checkHistory(browser, origin, arrive) {
  const results = [await checkBoardPage(browser, origin)];
  for (const size of [5, 379]) {
    const page = await browser.newPage({ viewport: { width: size === 5 ? 1280 : 390, height: 844 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const cards = page.locator('#messages > .message-card');
    const earlier = page.locator('#earlier');
    const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    let destination;
    const id = n => n === size && destination ? destination : 'm-' + n.toString(16).padStart(32, '0');
    const words = n => page.locator('[data-id="' + id(n) + '"] .message-words');
    const y = async n => words(n).evaluate(node => node.getBoundingClientRect().top);
    const workingSet = () => page.evaluate(() => window[Symbol.for('theseus.topicWorkingSet')]());
    let pageReads = 0, items, meta, extra = 0;
    try {
      await page.route(origin + '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (args.topic_id !== 'orchard') return route.continue();
        if (name === 'topic_opening') {
          const response = await route.fetch(), json = await response.json();
          const feed = json.feed, first = feed.items[0];
          // Use a real reply destination so editor_state exercises the same
          // writer and layout as a normal visit, even for synthetic history.
          destination ??= feed.items.reduce((a, b) => a.seq > b.seq ? a : b).id;
          const sent = new Date().setHours(12, 0, 0, 0);
          items = Array.from({ length: size + extra }, (_, index) => ({
            ...first, id: id(index + 1), seq: index + 1, body: index ? 'Field note ' + (index + 1) + '.' : 'https://example.org/' + 'a'.repeat(220),
            reply_to: index ? id(1) : null, sent_ms: sent + index * 1000, unread: false,
            stack_position: { ...first.stack_position, root_id: id(1) },
          }));
          feed.items = [items[0], ...items.slice(-2)];
          feed.dossiers = [{ root_id: id(1), message_cursor: items.length - 1, reply_total: items.length - 1 }];
          feed.newest_seq = items.length;
          meta = { instance_id: feed.instance_id, membership_revision: feed.membership_revision,
            relevant_versions: feed.relevant_versions, next_cursor: null };
          return route.fulfill({ response, json });
        }
        if (name !== 'topic_messages') return route.continue();
        if (args.message_ids) return route.fulfill({ json: {
          ...meta, items: items.filter(m => args.message_ids.includes(m.id)),
        } });
        assert.equal(args.dossier_id, id(1));
        assert.equal('direction' in args, false);
        const older = items.slice(1, args.cursor - 1), batch = older.slice(-args.limit);
        pageReads++;
        return route.fulfill({ json: { ...meta, items: batch, next_cursor: older.length > batch.length ? batch[0].seq : null } });
      });
      await page.goto(origin + '/clew/?topic=orchard');
      await page.locator('#outline a[aria-current=page]').waitFor();
      await earlier.waitFor();
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      const title = page.locator('#thread-title');
      assert.equal(await title.evaluate(el => el.scrollWidth - el.clientWidth), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        browser.browserType().name() + '-history-' + size + '.png') });
      const original = await y(1);
      await earlier.click();
      await words(size - 2).waitFor();
      await frame();
      assert.equal(await y(1), original, 'Opening history displaced the first row');
      let peak = 0;
      while (await earlier.isEnabled()) {
        const count = pageReads;
        await earlier.click();
        await page.locator('#earlier:not([disabled]), #earlier:text-is("Start of thread")').waitFor();
        assert.equal(pageReads, count + 1);
        const state = await workingSet();
        assert(state.fullRecords <= 300 && state.fullRecords === await cards.count());
        assert.equal(state.fullRecords, new Set(state.loaded).size);
        peak = Math.max(peak, state.fullRecords);
        assert(pageReads <= size);
      }
      assert.equal(await words(2).innerText(), 'Field note 2.');
      if (size === 5) {
        assert.equal(await cards.count(), 5);
        results.push({ size, pageReads, openingShift: await y(1) - original });
        continue;
      }
      assert.equal(peak, 300);
      await words(16).evaluate(el => el.scrollIntoView({ block: 'start' }));
      await frame();
      const before = await y(16);
      await page.evaluate(() => { document.querySelector('#topic-title').style.paddingTop = '47px'; });
      await frame();
      assert.equal(await y(16), before, 'A late header changed the reading line');
      if (arrive) {
        const target = await page.evaluate(() => history.state.clewReply.id);
        extra = 1;
        await arrive();
        await words(size + 1).waitFor();
        await frame();
        assert.equal(await y(16), before, 'A live arrival changed the reading line');
        assert.equal(await page.evaluate(() => history.state.clewReply.id), target);
        assert.equal((await workingSet()).fullRecords, 300);
      }
      await page.locator('#outline a[data-topic-id=trail]').evaluate(link => link.click());
      await page.locator('#clew[data-topic=trail]').waitFor();
      await page.goBack();
      await words(16).waitFor();
      await frame();
      assert.equal(await y(16), before, 'Back changed the reading line');
      assert.equal(await page.evaluate(() => history.state.clewReply.id), id(size));
      await page.reload();
      await words(16).waitFor();
      await frame();
      assert.equal(await y(16), before, 'Reload changed the reading line');
      assert.deepEqual(errors, []);
      results.push({ size, pageReads, peak, arrival: !!arrive, back: true, reload: true, lateHeader: true });
    } catch (error) {
      console.error('History', errors, await page.locator('body').innerText().then(s => s.slice(0, 230)));
      throw error;
    } finally {
      await page.close();
    }
  }
  return results;
}
