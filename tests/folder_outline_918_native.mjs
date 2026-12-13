// Real folder commands, the browser's tree keys and touch, and HTTP list scopes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const evidence = process.argv[2];
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [];
let browser, serial = 0;
const operations = prefix => `918-${prefix}-${++serial}`;
const commit = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const folder = (kind, args, target = {}, expected) => control({
  method: 'folder', kind, args, target: { workspace_id: 'w1', ...target }, expected, operation_id: operations(kind),
}).then(commit);
const state = args => control({ method: 'topic_state', topic_id: 'folder-topic-918', args, operation_id: operations('state') }).then(commit);

try {
  const facts = await control({ method: 'ready' });
  for (const receipt of await control({ method: 'navigation_topics', topics: [
    { id: 'folder-start-918', title: 'Unfiled start' },
    { id: 'folder-topic-918', title: 'Filed topic' },
    { id: 'folder-unavailable-918', title: 'Placement missing from packet' },
  ] })) commit(receipt);
  const parent = (await folder('folder.create', { name: 'Projects' })).folder.id;
  const home = (await folder('folder.create', { name: 'Home', parent_id: parent, topic_ids: ['folder-topic-918'] })).folder.id;
  const alias = (await folder('folder.create', { name: 'Also here', parent_id: parent })).folder.id;
  await folder('folder.place', { topic_ids: ['folder-topic-918'], dest: alias, mode: 'alias' });

  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const phone of [false, true]) {
    const record = { phone, engine, reads: [], errors: [], consoleErrors: [], cancelledReads: [] };
    observations.push(record);
    const context = await browser.newContext({
      viewport: { width: phone ? 390 : 1280, height: 850 }, hasTouch: phone, isMobile: phone, colorScheme: 'dark',
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => record.errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') record.consoleErrors.push({ step: record.step, text: message.text() });
      });
      const inFlight = new Set();
      let lastViewEvent = performance.now();
      const finished = request => { if (inFlight.delete(request)) lastViewEvent = performance.now(); };
      page.on('requestfinished', finished);
      page.on('requestfailed', request => {
        finished(request);
        if (request.url().endsWith('/api/view'))
          record.cancelledReads.push({ step: record.step, error: request.failure()?.errorText });
      });
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        inFlight.add(request);
        lastViewEvent = performance.now();
        const { name, args } = request.postDataJSON();
        record.reads.push({ step: record.step, name, args });
      });
      page.on('response', async response => {
        if (!response.url().endsWith('/api/view')) return;
        const { name, args } = response.request().postDataJSON();
        if (response.ok() || !['workspace_topics', 'workspace_counts', 'changes'].includes(name)) return;
        record.failures ??= [];
        const body = await response.json().catch(() => null);
        record.failures.push({ name, args, status: response.status(), error: body?.error });
      });
      const injectRoot = async edit => {
        const args = { workspace_id: 'w1', scope: 'root', build: false, limit: 20 };
        const body = await control({ method: 'agent_view', actor: facts.actor, name: 'workspace_topics', args });
        edit(body);
        await control({ method: 'read_fault', name: 'workspace_topics', args_match: args,
          status: 200, body, count: 30 });
      };
      const act = control => phone ? control.tap() : control.click();
      const waitDrawer = async () => {
        if (phone && !await page.locator('#rail').evaluate(node => node.classList.contains('open'))) await page.locator('#rail-open').tap();
      };
      const scope = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const box = id => scope.locator(`.ol-folder[data-folder-id="${id}"]`);
      const name = id => box(id).locator(':scope > .ol-folder-name');
      const row = (area, id = 'folder-topic-918') => area.locator(`a[data-topic-id="${id}"]`);
      const group = (id, label) => box(id).locator(':scope > .ol-folder-body > .ol-folder-topics .ol-folder-foot summary').filter({ hasText: label });
      const settleViewReads = async () => {
        const until = performance.now() + 8000;
        while (inFlight.size || performance.now() - lastViewEvent < 200) {
          assert.ok(performance.now() < until, 'the fixture view requests settle');
          await pause(25);
        }
      };
      const go = async () => {
        if (page.url() !== 'about:blank') await settleViewReads();
        await page.goto(facts.origin + '/?topic=folder-start-918');
        await page.locator('body[data-ready=true]').waitFor();
        await waitDrawer();
        const disclosure = scope.locator('.ol-disclosure');
        if (await disclosure.getAttribute('aria-expanded') === 'false') await act(disclosure);
      };

      // Each pass adds one unread ask. The parent counts this topic only once.
      const sent = await control({ method: 'agent_message', sender: facts.agent, topic_id: 'folder-topic-918',
        join: true, whole_topic: true, body: 'Can you check this filed topic?', operation_id: operations('ask'),
        post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
          divergence_reason: 'A separate folder fixture question.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor,
            text: 'Can you check this filed topic?', options: [], default: null, reason: 'An open-ended fixture question.' }] } } });
      commit(sent);
      const counts = await control({ method: 'agent_view', actor: facts.actor, name: 'workspace_counts',
        args: { workspace_ids: ['w1'], folder_counts: true } });
      const expected = counts.folder_counts.w1[parent];
      assert.ok(expected.unread > 0 && expected.wait_counts.questions > 0, JSON.stringify(counts));
      assert.deepEqual(expected, counts.folder_counts.w1[home]);
      assert.deepEqual(expected, counts.folder_counts.w1[alias]);
      record.step = 'folded';
      await injectRoot(body => {
        const unavailable = body.items.find(item => item.id === 'folder-unavailable-918');
        delete unavailable.home; delete unavailable.aliases;
      });
      await go();
      try { await name(parent).locator('.unread-count').waitFor(); }
      catch (error) {
        record.outline = await scope.innerText().catch(() => null);
        record.binding = await page.evaluate(async () => {
          const { panes } = await import('/panes.mjs');
          const outline = panes.outline, outcome = outline?.outcomes.get('w1');
          return { open: outline?.isOpen('w1'), run: outline?.run, pending: Boolean(outline?.folderRefresh),
            started: outcome?.rail?.pages.started, known: outline?.pages?.loaded.has('w1'),
            empty: outcome?.folders?.counts === null, read: Boolean(outcome?.folderCountRead),
            rows: outcome?.folders?.rows.size, error: outcome?.parts.message.textContent };
        }).catch(error => String(error));
        throw error;
      }
      assert.equal((await name(parent).locator('.unread-count').textContent()).trim(), String(expected.unread));
      assert.equal((await name(parent).locator('.topic-state').textContent()).trim(), `?${expected.wait_counts.questions}`);
      assert.equal(await name(parent).getAttribute('aria-expanded'), 'false');
      assert.equal(await name(parent).locator('svg').getAttribute('data-glyph'), 'dossier-closed');
      assert.equal(await row(scope, 'folder-unavailable-918').count(), 0);
      assert.ok(record.reads.some(read => read.name === 'workspace_topics' && read.args.scope === 'root'));
      assert.ok(!record.reads.some(read => read.args?.folder_id), 'folded folders have no list read');
      await page.screenshot({ path: `${evidence}/${engine}-${phone ? 'phone' : 'desktop'}-folded.png` });

      await control({ method: 'read_fault_clear' });
      record.step = 'opened';
      if (phone) await name(parent).tap();
      else {
        await name(parent).focus();
        await page.keyboard.press('ArrowRight');
      }
      await name(home).waitFor();
      assert.equal(await name(parent).locator('svg').getAttribute('data-glyph'), 'dossier-open');
      if (!phone) {
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.evaluate(() => document.activeElement.closest('.ol-folder').dataset.folderId), home);
      }
      await act(name(home));
      await act(name(alias));
      await row(box(home)).waitFor(); await row(box(alias)).waitFor();
      assert.equal(await row(box(alias)).getAttribute('title').then(title => title.startsWith('Alias · lives in Home')), true);
      assert.equal(await row(box(alias)).locator('.ol-alias-arrow').textContent(), ' ↗');
      assert.equal(await row(box(alias)).getAttribute('href'), await row(box(home)).getAttribute('href'));
      assert.equal(await scope.locator('.ol-folder-foot summary:visible').count(), 0, 'empty folder feet stay hidden');
      assert.ok(record.reads.some(read => read.step === 'opened' && read.args?.folder_id === alias));
      assert.ok(!record.reads.some(read => read.step === 'opened' && read.name === 'conversation'));
      await page.screenshot({ path: `${evidence}/${engine}-${phone ? 'phone' : 'desktop'}-open.png` });
      record.step = 'alias';
      await act(row(box(alias)));
      await page.waitForURL(url => url.searchParams.get('topic') === 'folder-topic-918');
      await page.locator('body[data-ready=true]').waitFor();
      await waitDrawer();
      if (phone) {
        // Return to the unfiled topic first. The transition can then move
        // the alias without displacing the row under the reader's keys.
        await act(row(scope, 'folder-start-918'));
        await page.waitForURL(url => url.searchParams.get('topic') === 'folder-start-918');
        await page.locator('body[data-ready=true]').waitFor();
        await waitDrawer();
      } else await page.mouse.move(900, 250);

      record.step = 'done';
      await state({ state: 'done' });
      await row(box(alias)).waitFor({ state: 'hidden' });
      try { await group(home, 'Done (1)').waitFor(); }
      catch (error) { record.outline = await scope.innerText(); throw error; }
      assert.equal(await group(home, 'Archived (0)').isVisible(), false);
      const rootDone = scope.locator('.ol-own > .ol-topic-foot summary').filter({ hasText: 'Done (1)' });
      assert.equal(await rootDone.count(), 0);
      // A state write can drive several list reads. Complete that wave
      // before pressing a summary whose text it can still repaint.
      await settleViewReads();
      await act(group(home, 'Done (1)'));
      await row(box(home)).waitFor();
      assert.ok(record.reads.some(read => read.args?.folder_id === home && read.args.done));

      record.step = 'archived';
      if (!phone) await page.mouse.move(900, 250);
      await state({ state: 'active', archived: true });
      await group(home, 'Archived (1)').waitFor();
      await settleViewReads();
      await act(group(home, 'Archived (1)'));
      await row(box(home)).waitFor();
      assert.ok(record.reads.some(read => read.args?.folder_id === home && read.args.archived));
      if (!phone) await page.mouse.move(900, 250);
      await state({ archived: false });
      await row(box(alias)).waitFor();
      await row(box(home)).waitFor();

      record.step = 'filed-card';
      await act(scope.locator('.ol-name'));
      await page.waitForURL(url => url.searchParams.get('workspace') === 'w1');
      await page.locator('body[data-ready=true]').waitFor();
      const filedCard = page.locator('.outcome-topic-card[data-topic-id="folder-topic-918"]');
      await filedCard.waitFor();
      assert.equal(await filedCard.count(), 1, 'one card represents the topic, regardless of aliases');
      await filedCard.screenshot({ path: `${evidence}/${engine}-${phone ? 'phone' : 'desktop'}-filed-card.png` });
      await waitDrawer();
      await act(name(parent));
      assert.equal(await name(parent).getAttribute('aria-expanded'), 'false');
      assert.equal(await filedCard.count(), 1, 'the flat card survives folding its folder');
      await act(name(parent));

      record.step = 'rename';
      await name(home).waitFor();
      await folder('folder.rename', { name: 'Home renamed' }, { folder_id: home }, { folder_revision: 1 + Number(phone) * 2 });
      await name(home).filter({ hasText: 'Home renamed' }).waitFor();
      await folder('folder.rename', { name: 'Home' }, { folder_id: home }, { folder_revision: 2 + Number(phone) * 2 });
      await name(home).filter({ hasText: /^Home$/ }).waitFor();

      record.step = 'closed-card';
      if (!phone) await page.mouse.move(900, 250);
      const cards = page.locator('.outcome-topic-cards');
      await state({ state: 'done' });
      const cardDone = cards.getByRole('button', { name: 'Done (1)', exact: true });
      await cardDone.waitFor();
      if (phone) {
        // The drawer blankets the card grid on a phone. Dismiss it before
        // the touch assertion, without relying on the exposed backdrop width.
        await page.keyboard.press('Escape');
        await page.locator('#rail.open').waitFor({ state: 'hidden' });
      }
      await act(cardDone);
      await filedCard.waitFor();
      assert.equal(await filedCard.count(), 1);
      assert.equal(await scope.locator('.ol-own > .ol-topic-foot summary').filter({ hasText: 'Done (1)' }).count(), 0);
      assert.ok(record.reads.some(read => read.step === 'closed-card' && read.name === 'workspace_topics' &&
        read.args.done && !read.args.scope && !read.args.folder_id));
      await state({ state: 'active' });
      await cards.locator('.outcome-topic-grid').first().locator('[data-topic-id="folder-topic-918"]').waitFor();

      record.step = 'remembered';
      await go();
      await row(box(alias)).waitFor();
      assert.equal(await name(parent).getAttribute('aria-expanded'), 'true');

      record.step = 'truncated';
      await injectRoot(body => { body.folders_truncated = true; });
      await go();
      await row(scope).waitFor();
      assert.equal(await box(parent).count(), 0);
      assert.ok(record.reads.some(read => read.step === 'truncated' && read.name === 'workspace_topics' &&
        read.args.workspace_id === 'w1' && !read.args.scope && !read.args.folder_id && read.args.build === false));
      await settleViewReads();
      await act(row(scope));
      await page.waitForURL(url => url.searchParams.get('topic') === 'folder-topic-918');
      assert.deepEqual(record.errors, []);
      assert.deepEqual(record.failures ?? [], []);
      // WebKit can report a cancelled fetch as an access-control console
      // message on document navigation. Keep both diagnostics in the receipt.
      for (const error of record.consoleErrors)
        assert.ok(engine === 'webkit' && error.text.endsWith('/api/view due to access control checks.') &&
          record.cancelledReads.some(read => read.step === error.step && /cancel|abort|access control/i.test(read.error ?? '')),
          JSON.stringify({ error, cancelledReads: record.cancelledReads }));
      await control({ method: 'read_fault_clear' });
      record.step = 'passed';
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(`${evidence}/observations.json`, JSON.stringify({ observations, fixture: ended, fixtureErrors: errors() }, null, 2));
}
