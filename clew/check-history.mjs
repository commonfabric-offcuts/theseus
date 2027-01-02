import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { join } from 'node:path';
import { expandPositions } from '../web/dossier-positions.mjs';

// Keep one complete browser-to-Core check. A stub can accept a shape
// the dossier endpoint refuses, or hide a cursor ordering mistake.
async function checkBoardPage(browser, origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await page.goto(origin + '/clew/?topic=harbor');
    await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
    const host = page.locator('#messages'), rows = host.locator('.message-card');
    const root = await host.getAttribute('data-thread-id');
    const initial = await rows.count();
    const preview = await rows.evaluateAll(cards => cards.map(card => card.dataset.id));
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
    const retained = await rows.count();
    // Reopen on a genuine older card. Count requests at fetch time, including
    // background reads that could otherwise race the two painted frames.
    const saved = body.items.find(item => !preview.includes(item.id)).id;
    await page.addInitScript(({ instance, saved }) => {
      const scope = JSON.stringify([instance, 'reader', 'harbor', location.href]);
      history.replaceState({ clew: { scope, id: saved, top: 220 }, clewReply: { scope, id: saved } }, '');
      const send = window.fetch, reads = [];
      window.fetch = function (url, options) {
        if (String(url).endsWith('/api/view') && options?.body) {
          const { name, args } = JSON.parse(options.body);
          if (name === 'topic_messages' || name === 'topic_opening') reads.push([name, args.remembered_message_ids]);
        }
        return send.apply(this, arguments);
      };
      window[Symbol.for('theseus.dossierMilestone')] = (topic, step) => {
        if (topic === 'harbor' && step === 'first_card') {
          const words = document.querySelector('.message-card[data-id="' + saved + '"]:not([hidden]) .message-words');
          window.atFirstCard = { reads: reads.slice(), top: words?.getBoundingClientRect().top };
        }
      };
    }, { instance: body.instance_id, saved });
    const report = page.waitForRequest(request => {
      if (request.url() !== origin + '/api/command') return false;
      const { kind, args } = request.postDataJSON();
      return kind === 'performance.record' && args.records.some(row => row.kind === 'topic_open' && row.topic_id === 'harbor');
    });
    await Promise.all([page.reload(), report]);
    assert.deepEqual(await page.evaluate(() => window.atFirstCard), { reads: [['topic_opening', [saved]]], top: 220 });
    return { initial, retained, core: response.status(), restored: true };
  } finally {
    await page.close();
  }
}

// Supply long and short threads to the real entry, with no other reader's
// text. Only this isolated page sees the synthetic history responses.
export async function checkHistory(browser, origin, arrive) {
  const results = [await checkBoardPage(browser, origin)];
  for (const size of [5, 379, ...(process.env.CLEW_LONG_HISTORY ? [1250] : [])]) {
    const page = await browser.newPage({ viewport: { width: size === 5 ? 1280 : 390, height: 844 } });
    page.setDefaultTimeout(8000);
    const visits = watchPage(page);
    const cards = page.locator('#messages > .message-card');
    const earlier = page.locator('#messages > .message-card:first-of-type + .history-gap');
    const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    let destination;
    const id = n => n === size && destination ? destination : 'm-' + n.toString(16).padStart(32, '0');
    const words = n => page.locator('[data-id="' + id(n) + '"] .message-words');
    const y = async n => words(n).evaluate(node => node.getBoundingClientRect().top);
    const workingSet = () => page.evaluate(() => window[Symbol.for('theseus.topicWorkingSet')]());
    let pageReads = 0, items, meta, extra = 0;
    const held = Promise.withResolvers();
    try {
      await page.route(origin + '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (args.topic_id !== 'orchard') return route.continue();
        if (name === 'topic_opening') {
          const response = await route.fetch(), json = await response.json();
          json.feed = expandPositions(json.feed);
          const feed = json.feed, first = feed.items[0];
          // Use a real reply destination so editor_state exercises the same
          // writer and layout as a normal visit, even for synthetic history.
          destination ??= feed.items.reduce((a, b) => a.seq > b.seq ? a : b).id;
          const sent = new Date().setHours(12, 0, 0, 0);
          items = Array.from({ length: size + extra }, (_, index) => ({
            ...first, id: id(index + 1), seq: index + 1, body: index ? 'Field note ' + (index + 1) + '.' : 'https://example.org/' + 'a'.repeat(220),
            reply_to: index ? id(1) : null, sent_ms: sent + index * 1000 - (size === 1250 && index < 300 ? 86400000 : 0),
            unread: false,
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
        if (size > 300 && pageReads === 1) await held.promise;
        return route.fulfill({ json: { ...meta, items: batch, next_cursor: older.length > batch.length ? batch[0].seq : null } });
      });
      await visits.goto(origin + '/clew/?topic=orchard');
      await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
      const fold = page.locator('#messages button.stack-run');
      if (size > 300) {
        await fold.waitFor();
        const line = await fold.elementHandle();
        const top = (await fold.boundingBox()).y;
        assert.equal(await fold.locator('strong').textContent(), (size - 3).toLocaleString('en-US') + ' earlier messages');
        assert.equal(await page.locator('.history-gap:visible').count(), 0);
        // A scroll just before pressing and another during a slow
        // read must not turn a deliberate open into an idle refold.
        await page.evaluate(() => dispatchEvent(new Event('scroll')));
        await fold.click();
        await page.locator('.history-gap:disabled').first().waitFor();
        await page.waitForTimeout(260);
        assert.equal(await line.getAttribute('aria-expanded'), 'true', 'Refolded during a slow read');
        await fold.click();
        assert.equal(await line.getAttribute('aria-expanded'), 'false');
        await fold.click();
        await page.evaluate(() => dispatchEvent(new Event('scroll')));
        await page.waitForTimeout(300);
        assert.equal(await line.getAttribute('aria-expanded'), 'true', 'Refolded after reopening during a read');
        held.resolve();
        await words(size - 2).waitFor();
        await frame();
        assert.equal(await line.getAttribute('aria-expanded'), 'true');
        assert.equal((await fold.boundingBox()).y, top);
        await fold.click();
        await words(size - 3).waitFor({ state: 'hidden' });
        assert.equal(await line.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.history-gap:visible').count(), 0);
        assert.equal((await fold.boundingBox()).y, top);
        await fold.click();
        await words(size - 2).waitFor();
        assert.equal(pageReads, 1);
      }
      await earlier.waitFor();
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      const title = page.locator('#thread-title');
      assert.equal(await title.evaluate(el => el.scrollWidth - el.clientWidth), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        browser.browserType().name() + '-history-' + size + '.png') });
      assert.equal(await earlier.innerText(), 'Load more messages');
      const original = await y(1);
      if (size === 5) await earlier.click();
      await words(size - 2).waitFor();
      await frame();
      assert.equal(await y(1), original, 'Opening history displaced the first row');
      let peak = 0;
      while (await earlier.count()) {
        const count = pageReads;
        await earlier.click();
        await page.locator('.history-gap:disabled').first().waitFor({ state: 'detached' });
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
        assert.equal(await page.locator('.history-gap').count(), 0);
        results.push({ size, pageReads, openingShift: await y(1) - original });
        continue;
      }
      assert.equal(peak, 300);
      const readsToStart = pageReads;
      // Walk down from the opener. At every discontinuity require a
      // button between the two actual cards and take the next page.
      const seen = [1];
      while (seen.at(-1) < size) {
        const sequence = await cards.evaluateAll(nodes => nodes.slice(1).map(node =>
          Number(node.querySelector('.message-words').textContent.match(/Field note (\d+)/)[1])));
        const from = seen.at(-1);
        for (const n of sequence) {
          if (n <= from) continue;
          if (n !== seen.at(-1) + 1) break;
          seen.push(n);
        }
        if (seen.at(-1) === size) break;
        assert(seen.at(-1) > from, 'Gap did not make forward progress at ' + from);
        const left = seen.at(-1);
        const gap = page.locator('[data-id="' + id(left) + '"] + .history-gap');
        await gap.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await frame();
        const line = await y(left);
        assert.equal(await gap.evaluate(el => el.getBoundingClientRect().top -
          el.previousElementSibling.querySelector('.message-words').getBoundingClientRect().bottom), 12);
        const next = page.locator('[data-id="' + id(left) + '"] + .history-gap + .message-card');
        assert.equal(await next.locator('.message-name').innerText(), 'owner');
        assert(await next.locator('.message-link').isVisible());
        if (size === 1250 && pageReads === readsToStart) assert.equal(await next.locator('.message-day').innerText(), 'Today');
        if (process.env.CLEW_PICTURES && pageReads === readsToStart) await page.screenshot({
          path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-gap-' + size + '.png') });
        await gap.click();
        await words(left + 1).waitFor();
        await frame();
        assert.equal(await y(left), line, 'Loading a gap shifted the adjacent message');
        assert.equal((await workingSet()).fullRecords, 300);
      }
      assert.deepEqual(seen, Array.from({ length: size }, (_, i) => i + 1));
      const readsToEnd = pageReads - readsToStart;
      while (!await words(16).count()) {
        // On a long thread the first page may end before message 16.
        await page.locator('.history-gap').first().click();
        await page.locator('.history-gap:disabled').first().waitFor({ state: 'detached' });
        assert(pageReads < size);
      }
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
      await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.locator('#outline a[data-topic-id=trail][aria-current=page]').waitFor({ state: 'attached' });
      // Complete the independent writer and opening receipt before starting
      // another navigation. WebKit reports a cancelled view as a page error.
      const confirmed = page.waitForResponse(response => {
        if (response.url() !== origin + '/api/command') return false;
        const body = response.request().postDataJSON();
        return body.kind === 'performance.record' && body.args.records.some(record =>
          record.kind === 'topic_open' && record.opening === 'switch' && record.topic_id === 'orchard');
      });
      await visits.goBack();
      await words(16).waitFor();
      await frame();
      assert.equal(await y(16), before, 'Back changed the reading line');
      assert.equal(await page.evaluate(() => history.state.clewReply.id), id(size));
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.locator('#outline a[data-topic-id=orchard][aria-current=page]').waitFor({ state: 'attached' });
      assert.equal((await confirmed).status(), 200);
      assert.equal(await page.evaluate(() => history.state.clew.top), before);
      await page.waitForLoadState('networkidle');
      await visits.reload();
      await words(16).waitFor();
      await frame();
      assert.equal(await y(16), before, 'Reload changed the reading line');
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await frame();
      assert.equal(await y(16), before, 'Late writer changed the reading line');
      assert.deepEqual(visits.failures(), []);
      results.push({ size, pageReads, readsToStart, readsToEnd, inOrder: seen.length, peak, arrival: !!arrive, back: true, reload: true, lateHeader: true });
    } catch (error) {
      console.error('History', size, visits.failures(), await page.evaluate(() => ({
        saved: history.state?.clew?.top, offset: scrollY, height: document.documentElement.scrollHeight,
        space: document.getElementById('reading-space')?.offsetHeight, fonts: document.fonts.status,
        journal: document.getElementById('reply')?.dataset.journal,
      })), await page.locator('body').innerText().then(s => s.slice(0, 230)));
      throw error;
    } finally {
      held.resolve();
      await page.close();
    }
  }
  return results;
}
