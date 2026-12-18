// A transient refusal or interrupted connection on a local live page. Hold
// the response to a manual retry so we can inspect the exact read on the wire.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, agent, instance_id, token } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [label, view, subject] of [
    ['feed', 'topic_messages', 'the feed'], ['topic', 'topic', 'this topic'],
    ['sidebar', 'workspace_topics', 'the sidebar'], ['knowledge', 'knowledge', 'Knowledge'],
    ['for-you', 'for_you', 'For you'], ['opening', 'topic_opening', 'this topic'],
    ['links', 'workspace_links', 'the links'], ['shared', 'topic_links', 'the links'],
    ['outcome-tags', 'dossier_tag_names', 'the tags'], ['knowledge-tags', 'dossier_tag_names', 'the tags'],
  ]) for (const fault of ['refused', 'interrupted']) {
    if (only && label !== only) continue;
    const tags = label === 'knowledge-tags', home = label === 'outcome-tags';
    const topic = tags ? (await api.view('conversation', { workspace_id: 'w1' })).conversation.topic_id : 'read-' + label + '-' + fault;
    if (!tags && !home) await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop', participants: [agent] }] });
    const live = label === 'feed' || label === 'topic';
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const record = { label, fault, errors: [], attempts: [], writes: [], manual: [] };
    results.push(record);
    const gate = Promise.withResolvers(), retried = Promise.withResolvers();
    const shared = label === 'shared', links = shared || label === 'links';
    let armed = label === 'opening' || label === 'sidebar' || label === 'for-you' || shared || home, clicking = false, done = false;
    const capture = () => page.screenshot({ path: join(out, label + '-' + fault + '.png'), animations: 'disabled' });
    page.on('pageerror', e => record.errors.push(e.message));
    try {
      await page.addInitScript(() => {
        window.leaked = [];
        document.addEventListener('click', event => {
          if (event.target.closest('.read-notice button')?.textContent === 'Try again') window.retried = true;
        }, true);
        new MutationObserver(rows => {
          for (const row of rows) for (const node of row.addedNodes)
            if (node.nodeType !== 1 || node.matches('.notice,button'))
              if (/REQUEST_UNCONFIRMED|reconcile its operation/i.test(node.textContent)) window.leaked.push(node.textContent);
        }).observe(document, { childList: true, subtree: true });
      });
      await page.route('**/api/command*', route => {
        if (clicking) record.writes.push(route.request().postDataJSON().kind);
        return route.continue();
      });
      await page.route('**/api/view*', async route => {
        const data = route.request().postDataJSON();
        if (clicking && !done) record.manual.push(data.name);
        if (!armed || done || data.name !== view || label === 'feed' && data.args.direction !== 'after')
          return route.continue();
        // Start with one known page, so the failed request has a real cursor.
        if (links && !data.args.cursor) {
          const item = { seq: 42, title: 'Survey', url: 'https://example.org/guide', revision: 1, removed: false,
            root_id: 'a', message_id: 'a', author_id: agent, position: 0, sent_ms: 1000, topic_first: true, kind: 'PAGE' };
          return route.fulfill({ json: { instance_id, ...data.args, items: [item], next_cursor: shared ? [42, 0] : 42 } });
        }
        record.attempts.push(data);
        if (!clicking || !await page.evaluate(() => window.retried)) return fault === 'interrupted' ? route.abort('failed') : route.fulfill({
          status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'The request could not be confirmed; reconcile its operation.' } },
        });
        record.retryCount = (record.retryCount ?? 0) + 1;
        retried.resolve(data);
        await gate.promise;
        done = true;
        if (links) return route.fulfill({ json: { instance_id, ...data.args, items: [], next_cursor: null } });
        return route.continue().catch(() => {});
      });
      await page.goto(origin + (home ? '/?workspace=w1' : '/?topic=' + topic));
      if (live || label === 'knowledge' || label === 'links' || tags) {
        await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
        await page.waitForLoadState('networkidle');
        armed = true;
      }
      if (live) {
        // Use a second window's own post so seeing another person's message
        // does not independently send a normal read-through receipt.
        const sent = await control({ method: 'agent_message', sender: 'person', topic_id: topic, whole_topic: true,
          operation_id: topic + '-delivery', body: 'Fresh observations from the workshop.' });
        assert.equal(sent.status, 'committed');
      }
      if (label === 'knowledge' || label === 'links' || tags) await page.getByRole('tab', { name: /^Knowledge/ }).click();
      const row = page.locator('.read-notice').filter({ hasText: 'Couldn’t refresh ' + subject + '.' }).first();
      await row.waitFor();
      record.words = await row.innerText();
      assert.doesNotMatch(record.words, /sav|writ|confirm|operation|check again/i);
      if (fault === 'refused') await capture();
      const button = row.getByRole('button', { name: 'Try again', exact: true });
      assert.ok(await button.evaluate(node => getComputedStyle(node).color === getComputedStyle(node.parentElement).color &&
        getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)'), 'retry uses the notice ink and paper');
      if (!live) await page.waitForLoadState('networkidle');
      clicking = true;
      await button.click();
      await page.waitForFunction(() => window.retried);
      assert.deepEqual(await Promise.race([retried.promise, delay(7000, undefined, { ref: false })]), record.attempts[0]);
      assert.equal(await button.getAttribute('aria-disabled'), 'true');
      gate.resolve();
      await row.waitFor({ state: 'detached' });
      if (live) await page.waitForFunction(() => document.querySelector('#messages').innerText.includes('Fresh observations from the workshop.'));
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(record.retryCount, 1);
      if (links) {
        assert.deepEqual(record.attempts[0].args.cursor, shared ? [42, 0] : 42);
        assert.deepEqual(record.manual.filter(name => ['topic_tools', 'memory_items', 'workspace_links', 'topic_links'].includes(name)), [view]);
      }
      assert.deepEqual(record.writes, []);
      assert.deepEqual(record.errors, []);
      assert.deepEqual(await page.evaluate(() => window.leaked), []);
      console.log(label, fault, 'passed', record.manual);
    } catch (error) {
      record.failure = error.stack;
      record.notices = await page.locator('#page-notices').textContent();
      await capture();
      console.error(label, fault, error.message.slice(0, 180));
    } finally { gate.resolve(); await context.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results, ended, stderr: errors() }, null, 2));
}
assert.ok(results.length && results.every(result => !result.failure), 'inspect report.json');
