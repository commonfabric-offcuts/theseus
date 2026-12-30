// Run from either checkout with chromium|webkit OUT [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out, mode] = process.argv.slice(2), before = mode === '--before';
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(child);
const report = { engine, before, visits: [], folds: [], leaving: [], errors: [] };
let browser, page, seq = 0;
const operation = () => 'rail-2047-' + (++seq);
const commit = async request => {
  const receipt = await control({ operation_id: operation(), ...request });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const workspace_id = 'orchard', testCases = [];
  const workspaces = await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Orchard' }] });
  assert.equal(workspaces[0].status, 'committed');
  const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation', args: { workspace_id } });
  for (const choice of ['wait', 'unread', 'latest']) {
    const id = 'orchard-' + choice;
    const made = await control({ method: 'navigation_topics', topics: [{ id, workspace_id, title: 'Plan ' + choice }] });
    assert.equal(made[0].status, 'committed');
    const post = async (body, args) => (await commit({ method: 'agent_message', sender: agent, topic_id: id,
      read: true, join: true, whole_topic: true, body, post_args: args })).message_id;
    const head = { divergence_reason: 'A new plan for this planting.' };
    const root = await post('Pear trees for the ' + choice + ' example', head);
    const reply = { reply_to: root, reply_without_quote: 'About the entire plan.' };
    let ask = null;
    if (choice === 'wait') {
      // Keep the right Ask distinct from the root, oldest unread and newest.
      const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
      const text = 'Shall we plant pears?';
      ask = await post(text, { ...reply, intent: 'ask', addressees: [actor],
        ask_wait: { root_id: root, cover_revision, questions: [
          { text, actor_id: actor, options: ['Yes', 'No'], default: 'Yes', reason: null }] } });
    }
    const oldest = await post('First unread reply', reply);
    const newest = await post('Newest reply in the dossier', reply);
    const last = await post('Later note in a different dossier', head);
    await commit({ method: 'stack_act', sender: actor, message_id: root, kind: 'message.star', args: { starred: true } });
    testCases.push({ id, choice, root, ask, oldest, newest, last });
  }
  report.ids = testCases;
  const mark = (id, marked) => control({ method: 'mark', message_ids: [id], marked, operation_id: operation() });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  // The desktop stale-key case adds another reply after the shared checks.
  for (const width of [390, 1280]) {
    const phone = width === 390;
    page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
    page.setDefaultTimeout(10000);
    let openings = 0;
    const lookups = [];
    page.on('request', request => {
      if (!request.url().endsWith('/api/view')) return;
      const { name, args } = request.postDataJSON();
      if (name === 'topic_opening') openings++;
      if (name === 'topic_messages' && args?.dossier_id) lookups.push(args);
    });
    // WebKit can cancel an old document's same-origin reads and writes when
    // the fixture replaces it. Every error during an actual rail press fails.
    let replacing = false;
    page.on('pageerror', error => {
      if (engine === 'webkit' && replacing && ['view', 'command'].some(name =>
        error.message === origin.slice('http:/'.length) + '/api/' + name + ' due to access control checks.'))
        report.leaving.push({ width, visit: report.visits.length, error: error.message });
      else report.errors.push(error.message);
    });
    const press = node => phone ? node.tap() : node.click();
    const outcome = page.locator('#outline .ol-outcome[data-workspace-id="orchard"]');
    const disclosure = outcome.locator('.ol-disclosure').first();
    const show = async () => {
      if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') !== 'true')
        await press(page.locator('#rail-open'));
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
    };
    const visit = async id => {
      replacing = true;
      try { await page.goto(origin + '/?topic=' + id); }
      finally { replacing = false; }
      await page.locator('body[data-ready=true]').waitFor();
      await show();
    };
    // A waiting jump lights the card and leaves keyboard focus on the rail.
    // Unread and ordinary message jumps place focus on the card itself.
    const landed = async id => {
      await page.waitForFunction(id => {
        const node = document.querySelector('#messages .waiting-landing') ?? document.activeElement;
        const box = node.getBoundingClientRect();
        return (node.dataset.id === id || node.dataset.questionSource === id) &&
          box.height > 0 && box.bottom > 0 && box.top < innerHeight;
      }, id);
      if (phone) await page.locator('#rail-open[aria-expanded=false]').waitFor();
    };
    const destination = () => page.evaluate(() => {
      const node = document.querySelector('#messages .waiting-landing') ?? document.activeElement;
      return [location.search, node.dataset.id ?? node.dataset.questionSource];
    });
    for (const { choice, id, root, ask, oldest, newest, last } of testCases) {
      const hasUnread = choice !== 'latest';
      const topic = outcome.locator('a[data-topic-id="' + id + '"]');
      const star = outcome.locator('a[data-dossier-id="' + root + '"]');
      const dot = topic.locator('.rail-pip[data-lands=unread]');
      const count = star.locator('.unread-count');
      const prepareUnread = async () => {
        // The topic and its stars refresh independently. A star count alone
        // does not mean the topic row has received the unread mark yet.
        await mark(oldest, true);
        await Promise.all([dot.waitFor(), count.waitFor()]);
        return topic.getAttribute('data-href');
      };
      const paths = [['topic', topic.locator('.topic-rail-title')], ['star', star.locator('.ol-dossier-words')]];
      if (hasUnread) paths.push(['dot', dot], ['count', count]);
      if (choice === 'wait') paths.push(['ask', topic.locator('.rail-need')]);
      for (const [label, node] of paths) {
        await visit('t1');
        await star.waitFor();
        const dossier = label === 'star' || label === 'count';
        const expected = ask ?? (hasUnread ? oldest : dossier ? newest : last);
        const rec = { width, choice, label, expected };
        report.visits.push(rec);
        if (hasUnread) rec.topicLink = await prepareUnread();
        if (choice === 'unread') assert.equal(rec.topicLink, '?topic=' + id + '&at=unread');
        // The old drawer cancels the native click on the off-row dot.
        // Capture the actual event so the control can test the rest of the rail.
        if (before && phone && label === 'dot') await node.evaluate(dot => {
          window.addEventListener('touchend', event => {
            window.dotCancelled = event.isTrusted && event.target === dot && event.defaultPrevented;
          }, { once: true });
        });
        await press(node);
        if (before && phone && label === 'dot' && await page.evaluate(() => window.dotCancelled)) {
          assert.equal(new URL(page.url()).search, '?topic=t1');
          rec.cancelled = true;
          rec.first = await destination();
          continue;
        }
        await page.waitForURL(url => url.searchParams.get('topic') === id);
        await page.locator('body[data-ready=true]').waitFor();
        if (before) {
          await page.locator('#messages .message-card').first().waitFor();
          // A clear topic row on the old page can leave focus in the rail.
          await page.waitForFunction(() => document.activeElement?.dataset.id ||
            document.activeElement?.dataset.questionSource || document.querySelector('#messages .waiting-landing'),
            null, { timeout: 1500 }).catch(error => { if (error.name !== 'TimeoutError') throw error; });
        }
        else await landed(expected);
        rec.first = await destination();
        if (!before) {
          assert.equal(rec.first[1], expected);
          await page.locator('#messages .waiting-landing').waitFor({ state: 'hidden' });
          if (choice === 'unread') {
            // An unread jump consumes the mark. Restore the same input for
            // the second click without letting the open feed read it again.
            await visit('t1');
            rec.repeatTopicLink = await prepareUnread();
            assert.equal(rec.repeatTopicLink, rec.topicLink);
          } else {
            await page.evaluate(() => window.scrollTo(0, window.scrollY ? 0 : document.body.scrollHeight));
            await show();
          }
          const previous = openings;
          await press(node);
          await landed(expected);
          rec.repeatOpenings = openings - previous;
          rec.second = await destination();
          assert.equal(rec.second[1], expected);
          assert.equal(await page.locator('#reader[open], #new-message-sheet[open]').count(), 0);
        }
        if (['star', 'topic'].includes(label)) await page.screenshot({ path: join(out, [width, choice, label].join('-') + '.png') });
      }
      if (!before && !phone && choice === 'latest') {
        // An assigned shortcut dispatches the row's click during keydown.
        // Exercise an actual remote wait, then five same-topic landings.
        // The shortcut test measures a settled rail, as the release probe
        // does. A visible card can precede the end of the star refresh.
        await page.addInitScript(() => {
          const send = window.fetch;
          const rail = window.railReads = { pending: 0, last: performance.now() };
          window.fetch = async (url, init) => {
            const name = typeof init?.body === 'string' && String(url).endsWith('/api/view') &&
              JSON.parse(init.body).name;
            if (!['stars', 'memory_stars', 'outline_star_pages', 'changes'].includes(name)) return send(url, init);
            rail.pending++;
            try {
              if (name === 'changes' && rail.hold) {
                const { args } = JSON.parse(init.body);
                if (rail.hold === 'all' || (args.windows ?? [args]).some(({ scope }) => scope?.kind === 'topic' && scope.id === rail.hold)) {
                  rail.gate ??= new Promise(resolve => { rail.release = resolve; });
                  await rail.gate;
                }
              }
              return await send(url, init);
            } finally { rail.pending--; rail.last = performance.now(); }
          };
        });
        const settled = () => page.waitForFunction(() => document.body.dataset.ready === 'true' &&
          !window.railReads.pending && performance.now() - window.railReads.last >= 350);
        await visit('t1');
        await settled();
        await star.click({ button: 'right' });
        await page.getByRole('menuitemradio', { name: 'Option+2', exact: true }).click();
        await page.locator('.rail-hotkey-row').waitFor({ state: 'hidden' });
        assert.equal(await star.locator('.rail-hotkeycap').innerText(), '2');
        const shortcut = () => page.keyboard.press('Alt+Digit2');
        const lookup = () => page.waitForRequest(request => {
          if (!request.url().endsWith('/api/view')) return false;
          const { name, args } = request.postDataJSON();
          return name === 'topic_messages' && args?.dossier_id === root && args.limit === 2;
        });
        await Promise.all([lookup(), shortcut()]);
        await landed(newest);
        report.remote = await destination();
        await settled();
        report.resident = [];
        for (const key of [true, false, true, false, true]) {
          await star.focus();
          assert.equal(await star.evaluate(row => row === document.activeElement), true);
          const start = lookups.length;
          if (key) await shortcut();
          else await star.locator('.ol-dossier-words').click();
          await landed(newest);
          const result = { key, destination: await destination(), reads: lookups.slice(start) };
          report.resident.push(result);
          assert.deepEqual(result.reads, []);
        }
        // Hold the change read after a live announcement. The drawn root
        // still looks complete, but it can no longer prove the newest reply.
        await page.evaluate(id => { window.railReads.hold = id; }, id);
        let added;
        try {
          const reply = await commit({ method: 'agent_message', sender: agent, topic_id: id, read: true,
            whole_topic: true, body: 'A later reply', post_args: { reply_to: root, reply_without_quote: 'The entire plan.' } });
          added = reply.message_id;
          await page.waitForFunction(() => !!window.railReads.release);
          assert.equal(await page.locator('#messages [data-id="' + added + '"]').count(), 0);
          const [read] = await Promise.all([lookup(), shortcut()]);
          report.stale = { added, read: read.postDataJSON().args };
        } finally {
          await page.evaluate(() => {
            const rail = window.railReads;
            rail.hold = null;
            rail.release?.();
          });
        }
        await landed(added);
        report.stale.destination = await destination();

        // From a different topic only the sidebar can tell that its zero
        // is out of date. Keep its change window closed until the press.
        await visit('t1');
        await star.waitFor();
        await settled();
        await page.evaluate(() => { window.railReads.hold = 'all'; });
        try {
          const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
          const post = async (body, args) => (await commit({ method: 'agent_message', sender: agent, topic_id: id,
            read: true, whole_topic: true, body, post_args: { reply_to: root, reply_without_quote: 'The entire plan.', ...args } })).message_id;
          const text = 'Shall we plant late pears?';
          const waiting = await post(text, { intent: 'ask', addressees: [actor],
            ask_wait: { root_id: root, cover_revision, questions: [
              { text, actor_id: actor, options: ['Yes', 'No'], default: 'Yes', reason: null }] } });
          const later = await post('A newer ordinary reply.');
          await page.waitForFunction(() => !!window.railReads.release);
          report.cross = { waiting, later, link: await topic.getAttribute('data-href') };
          assert.equal(report.cross.link, '?topic=' + id + '&at=latest');
          const first = page.waitForRequest(request => {
            if (!request.url().endsWith('/api/view')) return false;
            const { name, args } = request.postDataJSON();
            return args?.topic_id === id && (name === 'topic_dossier_counts' || name === 'topic_messages');
          });
          const [request] = await Promise.all([first, shortcut()]);
          report.cross.first = request.postDataJSON().name;
          assert.equal(report.cross.first, 'topic_dossier_counts');
        } finally {
          await page.evaluate(() => { window.railReads.hold = null; window.railReads.release?.(); });
        }
        await landed(report.cross.waiting);
        report.cross.destination = await destination();
      }
      if (hasUnread) {
        // Leave the feed before clearing its mark. The card coming into
        // view can otherwise race the fixture's write at the same revision.
        await visit('t1');
        await mark(oldest, false);
      }
    }
    const target = testCases[1];
    await mark(target.oldest, true);
    await visit(conversation.topic_id);
    const address = page.url(), name = outcome.locator('.ol-name .ol-title');
    for (const state of ['false', 'true', 'false']) {
      await press(name);
      await outcome.locator('.ol-disclosure[aria-expanded="' + state + '"]').first().waitFor();
      assert.equal(page.url(), address);
      if (phone) assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), 'true');
      report.folds.push({ width, state, address });
    }
    await press(outcome.locator('.ol-name .rail-pip[data-lands=unread]'));
    await page.waitForURL(url => url.searchParams.get('topic') === target.id);
    await landed(target.oldest);
    await page.close();
    page = null;
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  report.at = await page?.evaluate(() => [location.search, document.activeElement.outerHTML.slice(0, 300)]).catch(() => null);
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.closed = !browser?.isConnected();
  child.stdin.end();
  report.fixture = await exit;
  report.stderr = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.stderr, '');
}
