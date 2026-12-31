// Fail the opening read on loopback. The session, command and receipt are real.
import assert from 'node:assert/strict';

export async function checkRefusal(browser, origin, stamp) {
  const results = {};
  for (const mode of ['session', 'authority', 'refusal', 'superseded']) {
    const page = await browser.newPage();
    const errors = [], reports = [], receipts = [];
    const denied = 'private-destination';
    let attempts = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url() !== origin + '/api/command') return;
      const command = request.postDataJSON();
      if (command.kind === 'performance.record') reports.push(command);
    });
    page.on('response', response => {
      if (response.url() === origin + '/api/command' &&
          response.request().postDataJSON().kind === 'performance.record') receipts.push(response);
    });
    try {
      await page.route(origin + '/api/view', route => {
        const data = route.request().postDataJSON();
        if (data.name !== 'topic_opening' || data.args.topic_id !== denied) return route.continue();
        attempts++;
        const code = mode === 'session' ? 'SESSION_REQUIRED' : mode === 'authority' ? 'AUTHORITY_CHANGED' : 'FORBIDDEN';
        return route.fulfill({ status: mode === 'session' ? 401 : 403, json: { error: { code, message: denied } } });
      });
      if (mode === 'superseded') {
        // Replace the refused visit after the page clears but before the
        // shared recorder's deferred callback. Never synthesize a record.
        await page.addInitScript(() => {
          const change = new MutationObserver(() => {
            if (document.getElementById('load-error')?.hidden !== false) return;
            change.disconnect();
            history.pushState(null, '', '/clew/?topic=trail');
            window.dispatchEvent(new PopStateEvent('popstate'));
          });
          change.observe(document, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
        });
      }
      await page.goto(origin + '/clew/?topic=' + denied);
      if (mode === 'superseded') {
        await page.locator('#clew[data-topic=trail] .message-card').first().waitFor({ timeout: 6000 });
      } else {
        await page.locator('#load-error').waitFor({ timeout: 6000 });
        assert.equal(await page.locator('#messages > *, #reply > *, #outline > *').count(), 0);
        assert(await page.locator('#clew').isHidden());
        assert(!await page.evaluate(() => Boolean(window[Symbol.for('theseus.topicWorkingSet')])));
      }
      await page.waitForLoadState('networkidle');
      assert(attempts > 0);
      assert.deepEqual(errors, []);
      const silent = mode === 'session' || mode === 'authority';
      assert.equal(reports.length, silent ? 0 : 1, mode);
      assert.equal(receipts.length, reports.length);
      if (silent) {
        results[mode] = 'silent';
        continue;
      }
      const [command] = reports, receipt = await receipts[0].json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.recorded, true);
      assert.equal(receipt.operation_id, command.operation_id);
      assert(!JSON.stringify(command).includes(denied));
      assert.equal(command.args.records.length, 1);
      const [row] = command.args.records;
      assert.equal(row.kind, 'topic_open');
      assert.equal(row.page, 'clew');
      assert.equal(row.build, stamp);
      if (mode === 'refusal') {
        assert.equal(row.opening, 'cold');
        assert.equal(row.outcome, 'refused');
        assert.equal(row.messages, 0);
        for (const name of ['topic_id', 'ready_ms', 'burst_ms', 'cards_shown_ms', 'first_card_ms']) assert.equal(row[name], null);
        assert.equal(row.reads.find(read => read.view === 'topic_opening').transport.refused, 1);
        results[mode] = 'one committed without destination';
      } else {
        assert.equal(row.opening, 'switch');
        assert.equal(row.topic_id, 'trail');
        assert.equal(row.outcome, undefined);
        results[mode] = 'only the new opening committed';
      }
    } finally {
      await page.close();
    }
  }
  return results;
}
