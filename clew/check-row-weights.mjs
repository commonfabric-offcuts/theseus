import assert from 'node:assert/strict';
import { join } from 'node:path';
import { watchPage } from './check-page-errors.mjs';

const ink = 'rgb(243, 244, 241)';

// Hold the opening and outline projections steady across receipts. A waiting
// Ask, a selected row and an unread row are independent states.
export async function checkRowWeights(browser, { origin, lemon, water }, width, post) {
  const phone = width === 390;
  for (const state of ['read', 'unread', 'other']) {
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      colorScheme: 'dark', hasTouch: phone, isMobile: phone });
    page.setDefaultTimeout(8000);
    const visits = watchPage(page);
    const row = css => page.locator(css);
    const press = css => phone ? row(css).tap() : row(css).click();
    const style = css => row(css).evaluate(el => {
      const { color, fontWeight } = getComputedStyle(el);
      return [color, fontWeight];
    });
    const picture = async name => {
      if (!process.env.CLEW_PICTURES) return;
      await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        [browser.browserType().name(), width, 'weight', state, name].join('-') + '.png') });
    };
    let unread = state === 'unread' ? lemon : state === 'other' ? water : null;
    try {
      await page.route(origin + '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        // A receipt can patch the same rows from the live projection.
        const patch = name === 'changes' && args?.project;
        if (!patch && name !== 'workspace_topics' && name !== 'topic_opening') return route.continue();
        const response = await route.fetch(), json = await response.json();
        if (name === 'topic_opening') {
          for (const item of json.feed.items) item.unread = item.id === unread;
        } else {
          for (const item of patch ? json.topics : json.items) {
            if (item.id === 'orchard') item.unread = Number(!!unread);
            if (item.id === 'harbor') {
              item.unread = Number(state === 'other');
              item.wait_counts = { questions: 1, to_accept: 0 };
            }
          }
        }
        await route.fulfill({ response, json });
      });
      await visits.goto(origin + '/clew/?topic=orchard&message=' + lemon);
      const topic = '#outline a[aria-current=page]';
      const harbor = '#outline a[data-topic-id=harbor]';
      const other = ' a[data-thread-id="' + water + '"] span';
      await row(topic).waitFor({ state: 'attached' });
      await row('#current-thread span').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      if (phone) await press('#phone-nav [aria-controls=topic-panel]');
      await row(topic).waitFor();
      assert.deepEqual(await style(topic + ' span'), [ink, unread ? '650' : '400']);
      assert.deepEqual(await row(topic).evaluate(el => [getComputedStyle(el).fontSize, el.offsetHeight]),
        ['17px', phone ? 44 : 40]);
      assert.deepEqual(await style(harbor + ' span'), [ink, state === 'other' ? '650' : '400']);
      assert.deepEqual(await style(harbor + ' small.ask'), ['rgb(23, 18, 3)', '700']);
      // Exercise the closed-folder badge states even on a source without
      // delayed folder loading. Never replace the actual folder or its label.
      const badges = await row('#outline [data-folder]').first().evaluate(folder => {
        const clone = folder.cloneNode(true), badge = clone.lastChild;
        folder.after(clone);
        try {
          return ['4', 'Loading…', 'Ask'].map(label => {
            clone.classList.toggle('fresh', label !== 'Loading…');
            clone.toggleAttribute('aria-busy', label === 'Loading…');
            badge.classList.toggle('ask', label === 'Ask');
            badge.textContent = label;
            const style = getComputedStyle(badge);
            return [style.color, style.fontWeight];
          });
        } finally { clone.remove(); }
      });
      assert.deepEqual(badges, [[ink, '650'], [ink, '400'], ['rgb(23, 18, 3)', '700']]);
      const selected = [ink, unread === lemon ? '650' : '400'];
      const second = unread === water ? '650' : '400';
      if (phone) {
        assert.equal(await row(topic).evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(27, 34, 36)');
        assert(await row('#topic-connector').isHidden());
        await picture('topics');
        await press('#topic-panel .panel-back');
      } else {
        assert.deepEqual(await style('#current-thread span'), selected);
        assert.equal((await style('#threads' + other))[1], second);
        await row('#thread-line[d]').waitFor({ state: 'attached' });
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const gaps = await page.evaluate(() => {
          const rect = css => document.querySelector(css).getBoundingClientRect();
          const label = rect('#outline [aria-current] span');
          const path = document.querySelector('#topic-line').getAttribute('d');
          const [before, after] = path.split(' M');
          const thread = document.querySelector('#thread-line');
          return [label.left - Number(before.split(' H').at(-1)), parseFloat(after) - label.right,
            rect('#current-thread span').left - thread.getPointAtLength(thread.getTotalLength()).x];
        });
        assert(gaps.every((gap, i) => Math.abs(gap - [9, 9, 8][i]) < 0.1), JSON.stringify(gaps));
        await picture('rails');
      }
      await press((phone ? '#phone-nav' : '#thread-heading') + ' [aria-controls=all-threads]');
      await row('#day-list a[aria-current=page]').waitFor();
      assert.deepEqual(await style('#day-list a[aria-current=page] span'), selected);
      assert.equal((await style('#day-list' + other))[1], second);
      await picture('threads');
      if (state === 'unread') {
        // A receipt clears the selected name's emphasis within this visit.
        // Deliver another thread's reply to refresh the same open lists.
        const divider = row('#messages .new-line span');
        assert.equal(await divider.textContent(), '1 new');
        const retained = '#current-thread strong';
        assert.equal(await row(retained).textContent(), '1 new');
        assert.deepEqual(await style(retained), [ink, '650']);
        unread = water;
        await post('water');
        await row('#day-list a.fresh[data-thread-id="' + water + '"]').waitFor();
        assert.deepEqual(await style('#day-list a[aria-current=page] span'), [ink, '400']);
        assert.deepEqual(await style('#day-list' + other), [ink, '650']);
        assert.equal(await row('#day-list a[aria-current=page] strong').textContent(), '1 new');
        assert.deepEqual(await style('#day-list a[aria-current=page] strong'), [ink, '400']);
        assert.equal(await divider.textContent(), '1 new');
        await picture('receipt');
        await press('#back-to-thread');
        await row('#all-threads').waitFor({ state: 'hidden' });
        assert.equal(await row(retained).textContent(), '1 new');
        assert.deepEqual(await style(retained), [ink, '400']);
        assert.deepEqual(await style('#threads a[data-thread-id="' + water + '"] strong'), [ink, '650']);
        if (!phone) {
          assert.deepEqual(await style('#current-thread span'), [ink, '400']);
          assert.deepEqual(await style('#threads' + other), [ink, '650']);
          assert.deepEqual(await style(topic + ' span'), [ink, '650']);
          await picture('receipt-rails');
        }
        await press('#close-thread');
        const fresh = '#topic-active a[data-thread-id="' + water + '"] strong';
        const read = '#topic-active a[data-thread-id="' + lemon + '"] strong';
        await row(fresh).waitFor();
        assert.deepEqual(await style(fresh), [ink, '650']);
        assert.deepEqual(await style(read), [ink, '400']);
        const ask = await row(fresh).evaluate(label => {
          const copy = label.cloneNode();
          copy.classList.add('ask');
          copy.textContent = 'Ask';
          label.after(copy);
          try { return getComputedStyle(copy).fontWeight; }
          finally { copy.remove(); }
        });
        assert.equal(ask, '700');
        await picture('topic-list');
      }
      assert.deepEqual(visits.failures(), []);
      console.log(JSON.stringify({ engine: browser.browserType().name(), width, state, weights: true }));
    } finally { await page.close(); }
  }
}
