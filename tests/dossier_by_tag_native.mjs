import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', mode = 'enabled'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
assert.ok(['enabled', 'folds'].includes(mode));
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, mode, cases: [] };
let browser;

try {
  const { origin, actor, instance_id: instanceId } = await control({ method: 'ready' });
  const topic = 'tagged-dossiers';
  await control({ method: 'light_outcome', outcome: 'fieldwork', title: 'Fieldwork',
    topic: { id: topic, title: 'Survey work' } });
  let sequence = 0;
  const command = async request => {
    const receipt = await control({ operation_id: 'tag-dossiers-' + ++sequence, sender: actor, topic_id: topic, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async body => (await command({ method: 'agent_message', source: 'topic', body,
    divergence_reason: 'Independent survey note.', read: true })).message_id;
  const act = (kind, message_id, args) => command({ method: 'stack_act', kind, message_id, args });
  const tag = (id, name = 'Fieldwork', applied = true) => act('stack.tag', id, { name, applied });
  const opened = [], archived = [];
  for (let index = 0; index < 43; index++) opened.push(await post('Open survey ' + index));
  for (let index = 0; index < 27; index++) archived.push(await post('Completed survey ' + index));
  const unrelated = await post('Unfiltered memo');
  const archiveUntyped = await post('Unfiltered archive');
  const latest = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id: topic, direction: 'before', limit: 100 } });
  for (const id of [...archived, archiveUntyped])
    await act('stack.aside', id, { through: latest.items.find(row => row.id === id).seq });
  for (const id of [...opened, ...archived]) await tag(id);
  const { counts } = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers',
    args: { topic_id: topic, limit: 1 } });
  const headerCount = '(' + counts.open + ')';
  const last = archived[0];
  await tag(last, 'For follow-up');
  await tag(opened[0], 'For open follow-up');

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark'], [1280, 'dark'], [390, 'light']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    const current = { width, colorScheme, errors: [] };
    report.cases.push(current);
    try {
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => current.errors.push(error.message));
      const reads = current.reads = [];
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view' || request.method() !== 'POST') return;
        const { name, args } = request.postDataJSON();
        if (['topic_open_dossiers', 'topic_open_dossiers_by_tag', 'dossier_archive', 'dossier_archive_by_tag'].includes(name))
          reads.push({ name, tag: args.name, cursor: args.cursor });
      });
      const unfilteredReads = () => reads.filter(read => !read.tag).length;
      const activate = element => phone ? element.tap() : element.click();
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await activate(page.locator('#things-open'));
      const rail = page.locator('#things'), bar = rail.locator('.rail-tag-bar');
      const row = key => rail.locator('.tag-switch[data-tag-key="' + key + '"]');
      const selected = rail.locator('[data-key=dossiers]'), shelf = rail.locator('.archive-shelf');
      const openRows = selected.locator('[data-open-dossier]'), archivedRows = shelf.locator('.shelf-dossier');
      await animateCount('#open-dossiers-count', headerCount);
      await shelf.locator('.shelf-dossier').first().waitFor({ state: 'attached' });
      assert.equal(reads.some(read => read.tag), false);
      if (mode === 'folds') {
        await rail.locator('.tag-shelf details summary').first().waitFor();
        assert.equal(await rail.locator('.tag-switch').count(), 0);
        assert.deepEqual(current.errors, []);
        current.ok = true;
        continue;
      }
      const unfilteredBeforeSelection = unfilteredReads();
      await activate(row('fieldwork'));
      await bar.getByText('70 here', { exact: true }).waitFor();
      await openRows.nth(39).waitFor();
      await archivedRows.nth(23).waitFor({ state: 'attached' });
      assert.equal(await openRows.count(), 40);
      assert.equal(await archivedRows.count(), 24);
      assert.equal(await selected.getAttribute('open'), '');
      assert.equal(await selected.locator('[data-open-dossier="' + unrelated + '"]').count(), 0);
      assert.equal(await shelf.locator('[data-id="' + archiveUntyped + '"]').count(), 0);
      await selected.locator('.things-disclosure').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-dossiers.png'), animations: 'disabled' });
      await activate(selected.locator('.open-dossiers-more:not([hidden])'));
      await openRows.nth(42).waitFor();
      assert.equal(await openRows.count(), 43);
      await activate(shelf.locator('.archive-shelf-more:not([hidden])'));
      await archivedRows.nth(26).waitFor({ state: 'attached' });
      assert.equal(await archivedRows.count(), 27);
      assert.equal(unfilteredReads(), unfilteredBeforeSelection, 'the two filtered sections use only their scoped views');
      for (const name of ['topic_open_dossiers_by_tag', 'dossier_archive_by_tag'])
        assert.ok(reads.some(read => read.name === name && read.cursor), name + ' must page with a cursor');

      if (!phone) {
        await openRows.nth(1).focus();
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Shift+F10');
        const menu = page.getByRole('menu', { name: '2 dossiers selected' });
        await menu.waitFor();
        await activate(row('for follow-up'));
        await menu.waitFor({ state: 'hidden' });
        await rail.locator('.things-selection-bar').waitFor({ state: 'hidden' });
        await selected.getByText('Nothing here tagged “For follow-up”').waitFor();
        await activate(row('fieldwork'));
        await bar.getByText('70 here', { exact: true }).waitFor();
      }

      if (phone) await activate(page.locator('#things-close'));
      const header = page.locator('#open-dossiers-count'), popup = page.locator('#open-dossiers-popup[open]');
      await activate(header);
      await popup.locator('[data-open-dossier="' + unrelated + '"]').waitFor();
      assert.equal(await header.textContent(), headerCount);
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      if (phone) await activate(page.locator('#things-open'));
      await bar.getByText('70 here', { exact: true }).waitFor();

      await activate(row('for follow-up'));
      const lastRow = shelf.locator('[data-id="' + last + '"] .shelf-dossier, .shelf-dossier[data-id="' + last + '"]');
      await lastRow.waitFor();
      await lastRow.click({ button: 'right' });
      await page.getByRole('menu', { name: 'Archived dossier' }).waitFor();
      await tag(last, 'For follow-up', false);
      await bar.getByText('0 here', { exact: true }).waitFor();
      await shelf.getByText('Nothing here tagged “For follow-up”').waitFor();
      await page.waitForFunction(() => document.activeElement?.dataset.tagKey === 'for follow-up');
      await tag(last, 'For follow-up');
      await activate(row('for open follow-up'));
      const openTail = openRows.and(page.locator('[data-open-dossier="' + opened[0] + '"]'));
      await openTail.click({ button: 'right' });
      const openMenu = page.locator('.message-menu-list[role=menu]');
      await openMenu.waitFor();
      await tag(opened[0], 'For open follow-up', false);
      await bar.getByText('0 here', { exact: true }).waitFor();
      await openMenu.waitFor({ state: 'detached' });
      await selected.getByText('Nothing here tagged “For open follow-up”').waitFor();
      await page.waitForFunction(() => document.activeElement?.closest('details[data-key=dossiers]')?.querySelector('.things-disclosure') === document.activeElement);
      await tag(opened[0], 'For open follow-up');

      const held = new Map();
      const waitingFor = Promise.withResolvers(), release = Promise.withResolvers();
      const delayFieldwork = async route => {
        const { name, args } = route.request().postDataJSON();
        if (!name.endsWith('_by_tag') || args.name !== 'Fieldwork' || args.cursor) return route.continue();
        const response = await route.fetch();
        held.set(name, true);
        if (held.size === 2) waitingFor.resolve();
        await release.promise;
        await route.fulfill({ response });
      };
      await page.route('**/api/view', delayFieldwork);
      try {
        await activate(row('fieldwork'));
        let timeout;
        try {
          await Promise.race([waitingFor.promise, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(Error('Both earlier tag reads should be in flight')), 10000);
          })]);
        } finally {
          clearTimeout(timeout);
        }
        await activate(row('for follow-up'));
        await lastRow.waitFor();
        await selected.getByText('Nothing here tagged “For follow-up”').waitFor();
        const earlierResponses = [...held.keys()].map(name => page.waitForResponse(response =>
          response.request().postDataJSON()?.name === name &&
          response.request().postDataJSON()?.args.name === 'Fieldwork'));
        release.resolve();
        await Promise.all((await Promise.all(earlierResponses)).map(response => response.finished()));
        await page.waitForFunction(() => !document.querySelector('.open-dossiers-status')?.textContent?.includes('Loading'));
        assert.equal(await openRows.count(), 0, 'the earlier tag cannot repaint Open dossiers');
        assert.equal(await archivedRows.count(), 1, 'the earlier tag cannot repaint Archived');
      } finally {
        release.resolve();
        await page.unroute('**/api/view', delayFieldwork);
      }
      await activate(row('fieldwork'));
      await openRows.nth(39).waitFor();
      await archivedRows.nth(23).waitFor({ state: 'attached' });
      if (phone) await activate(page.locator('#things-close'));

      const denyTopic = async route => {
        const { name, args } = route.request().postDataJSON();
        if (name !== 'changes' || args.scope?.kind !== 'topic' || args.scope.id !== topic)
          return route.continue();
        return route.fulfill({ json: { instance_id: instanceId,
          error: { code: 'FORBIDDEN', message: 'Fixture access denied', retryable: false } } });
      };
      await page.route('**/api/view', denyTopic);
      await command({ method: 'agent_message', sender: 'fixture-notebook-agent', reply_to: unrelated,
        reply_without_quote: 'Fixture update to provoke the topic read.', body: 'Update during access check ' + label });
      await animateCount('#topic-title', 'Topic unavailable');
      await page.unroute('**/api/view', denyTopic);
      assert.equal(await openRows.count(), 0, 'denied access removes the open rows');
      assert.equal(await archivedRows.count(), 0, 'denied access removes the archived rows');

      const recoveryRead = reads.length;
      await activate(page.getByRole('button', { name: 'Retry updates' }));
      await animateCount('#topic-title', 'Survey work');
      if (phone) await activate(page.locator('#things-open'));
      await openRows.first().waitFor();
      await archivedRows.first().waitFor({ state: 'attached' });
      const recovered = reads.slice(recoveryRead);
      assert.deepEqual(recovered.filter(read => !read.tag), [], 'retry keeps both sections on their by-tag views');
      for (const name of ['topic_open_dossiers_by_tag', 'dossier_archive_by_tag'])
        assert.ok(recovered.some(read => read.name === name && read.tag === 'Fieldwork'), name + ' recovers the selected tag');
      await bar.getByText('70 here', { exact: true }).waitFor();
      assert.equal(await openRows.count(), 40);
      assert.equal(await archivedRows.count(), 24);
      assert.equal(await selected.locator('[data-open-dossier="' + unrelated + '"]').count(), 0);
      assert.equal(await shelf.locator('[data-id="' + archiveUntyped + '"]').count(), 0);

      if (phone) await activate(page.locator('#things-close'));
      await activate(header);
      await popup.locator('[data-open-dossier="' + unrelated + '"]').waitFor();
      assert.equal(await header.textContent(), headerCount);
      assert.deepEqual(current.errors, []);
      current.ok = true;

      async function animateCount(selector, expected) {
        await page.waitForFunction(([key, words]) => document.querySelector(key)?.textContent === words, [selector, expected]);
      }
    } catch (error) {
      current.failure = String(error);
      await page.screenshot({ path: join(output, label + '-failure.png'), animations: 'disabled' }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.kill();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
