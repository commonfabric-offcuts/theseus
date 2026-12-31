import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const { origin, actor, instance_id: instanceId } = await control({ method: 'ready' });
  const topic = 'survey-dossiers';
  await control({ method: 'light_outcome', outcome: 'fieldwork', title: 'Fieldwork',
    topic: { id: topic, title: 'Survey work' } });
  let sequence = 0;
  const command = async request => {
    const receipt = await control({ operation_id: 'survey-dossiers-' + ++sequence, sender: actor, topic_id: topic, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async body => (await command({ method: 'agent_message', source: 'topic', body,
    divergence_reason: 'Independent survey note.', read: true })).message_id;
  const act = (kind, message_id, args) => command({ method: 'stack_act', kind, message_id, args });
  const opened = [], archived = [];
  for (let index = 0; index < 43; index++) opened.push(await post('Open survey ' + index));
  for (let index = 0; index < 27; index++) archived.push(await post('Completed survey ' + index));
  const unrelated = await post('Unfiltered memo');
  const recentArchive = await post('Unfiltered archive');
  const latest = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id: topic, direction: 'before', limit: 100 } });
  for (const id of [...archived, recentArchive])
    await act('stack.aside', id, { through: latest.items.find(row => row.id === id).seq });
  const { counts } = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers',
    args: { topic_id: topic, limit: 1 } });
  const headerCount = '(' + counts.open + ')';
  const last = archived[0];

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
        if (['topic_open_dossiers', 'dossier_archive'].includes(name))
          reads.push({ name, cursor: args.cursor });
      });
      const activate = element => phone ? element.tap() : element.click();
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await activate(page.locator('#things-open'));
      const rail = page.locator('#things');
      const selected = rail.locator('[data-key=dossiers]'), shelf = rail.locator('.archive-shelf');
      const openRows = selected.locator('[data-open-dossier]'), archivedRows = shelf.locator('.shelf-dossier');
      await animateCount('#open-dossiers-count', headerCount);
      const archive = shelf.locator('.shelf-archive-toggle');
      await activate(archive);
      await shelf.locator('.shelf-dossier').first().waitFor();
      await openRows.first().waitFor();
      await page.waitForLoadState('networkidle');
      await openRows.nth(39).waitFor();
      await archivedRows.nth(23).waitFor({ state: 'attached' });
      assert.equal(await openRows.count(), 40);
      assert.equal(await archivedRows.count(), 24);
      assert.equal(await selected.getAttribute('open'), '');
      assert.equal(await selected.locator('[data-open-dossier="' + unrelated + '"]').count(), 1);
      assert.equal(await shelf.locator('[data-id="' + recentArchive + '"]').count(), 1);
      await selected.locator('.things-disclosure').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-dossiers.png'), animations: 'disabled' });
      await activate(selected.locator('.open-dossiers-more:not([hidden])'));
      // The initial light_outcome message is also a visible, unfiltered root.
      assert.equal(counts.open, opened.length + 2);
      await openRows.nth(counts.open - 1).waitFor();
      assert.equal(await openRows.count(), counts.open);
      const allOpen = await openRows.evaluateAll(rows => rows.map(row => row.dataset.openDossier));
      assert.equal(new Set(allOpen).size, counts.open);
      assert.ok([...opened, unrelated].every(id => allOpen.includes(id)));
      await activate(shelf.locator('.archive-shelf-more:not([hidden])'));
      await archivedRows.nth(27).waitFor({ state: 'attached' });
      assert.equal(await archivedRows.count(), 28);
      for (const name of ['topic_open_dossiers', 'dossier_archive'])
        assert.ok(reads.some(read => read.name === name && read.cursor), name + ' must page with a cursor');

      const header = page.locator('#open-dossiers-count'), popup = page.locator('#open-dossiers-popup[open]');
      if (!phone) {
        const menu = page.getByRole('menu', { name: '2 dossiers selected' });
        const selection = selected.locator('[data-open-dossier][aria-selected=true]');
        const expectPair = async () => {
          assert.equal(await rail.getAttribute('aria-multiselectable'), 'true');
          assert.equal(await rail.locator('[data-dossier-selection-count]').getAttribute('data-dossier-selection-count'), '2 selected');
          assert.deepEqual(await selection.evaluateAll(rows => rows.map(row => row.dataset.openDossier)), allOpen.slice(1, 3));
        };
        const openSelectionMenu = async () => {
          await openRows.nth(1).focus();
          await page.keyboard.press('Shift+ArrowDown');
          await expectPair();
          await page.keyboard.press('Shift+F10');
          await menu.waitFor();
          assert.equal(await menu.getByRole('menuitem', { name: /^Tags/ }).count(), 0);
        };
        const endSelection = async () => {
          await page.keyboard.press('Escape');
          assert.equal(await rail.getAttribute('aria-multiselectable'), null);
          assert.equal(await rail.locator('[aria-selected], [data-dossier-selection-count]').count(), 0);
          await rail.locator('.things-selection-bar').waitFor({ state: 'hidden' });
        };
        await openSelectionMenu();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await expectPair();
        await endSelection();

        await openSelectionMenu();
        // The first outside click dismisses the menu without opening the header popup.
        await activate(header);
        await menu.waitFor({ state: 'hidden' });
        assert.equal(await popup.count(), 0);
        await expectPair();
        await endSelection();
      }

      if (phone) await activate(page.locator('#things-close'));
      await activate(header);
      await popup.locator('[data-open-dossier="' + unrelated + '"]').waitFor();
      assert.equal(await header.textContent(), headerCount);
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      if (phone) await activate(page.locator('#things-open'));

      const lastRow = shelf.locator('[data-id="' + last + '"] .shelf-dossier, .shelf-dossier[data-id="' + last + '"]');
      await lastRow.waitFor();
      await lastRow.click({ button: 'right' });
      await page.getByRole('menu', { name: 'Archived dossier' }).waitFor();
      await page.keyboard.press('Escape');
      const openTail = openRows.and(page.locator('[data-open-dossier="' + opened[0] + '"]'));
      await openTail.click({ button: 'right' });
      const openMenu = page.locator('.message-menu-list[role=menu]');
      await openMenu.waitFor();
      await page.keyboard.press('Escape');
      await openMenu.waitFor({ state: 'detached' });
      await openRows.nth(39).waitFor();
      await archivedRows.nth(23).waitFor({ state: 'attached' });
      if (phone) await activate(page.locator('#things-close'));

      const viewRoute = url => url.pathname === '/api/view';
      const affected = ({ scope }) => scope?.kind === 'topic' && scope.id === topic;
      const denials = current.denials = [];
      const denyTopic = async route => {
        const { name, args } = route.request().postDataJSON();
        // A denied window group falls back to a separate read for each scope.
        if (name !== 'changes' || !(args.windows ?? [args]).some(affected)) return route.fallback();
        denials.push(args.windows ? 'group' : 'topic');
        return route.fulfill({ json: { instance_id: instanceId,
          error: { code: 'FORBIDDEN', message: 'Fixture access denied', retryable: false } } });
      };
      await page.route(viewRoute, denyTopic);
      await command({ method: 'agent_message', sender: 'fixture-notebook-agent', reply_to: unrelated,
        reply_without_quote: 'Fixture update to provoke the topic read.', body: 'Update during access check ' + label });
      await animateCount('#topic-title', 'Topic unavailable');
      await page.unroute(viewRoute, denyTopic);
      assert.ok(denials.includes('topic'), 'the topic itself was denied');
      assert.equal(await openRows.count(), 0, 'denied access removes the open rows');
      assert.equal(await archivedRows.count(), 0, 'denied access removes the archived rows');

      const recoveryRead = reads.length;
      await activate(page.getByRole('button', { name: 'Retry updates' }));
      await animateCount('#topic-title', 'Survey work');
      if (phone) await activate(page.locator('#things-open'));
      await openRows.first().waitFor();
      await archivedRows.first().waitFor({ state: 'attached' });
      const recovered = reads.slice(recoveryRead);
      for (const name of ['topic_open_dossiers', 'dossier_archive'])
        assert.ok(recovered.some(read => read.name === name), name + ' recovers after access returns');
      assert.equal(await openRows.count(), 40);
      assert.equal(await archivedRows.count(), 24);
      assert.equal(await selected.locator('[data-open-dossier="' + unrelated + '"]').count(), 1);
      assert.equal(await shelf.locator('[data-id="' + recentArchive + '"]').count(), 1);

      if (phone) await activate(page.locator('#things-close'));
      await activate(header);
      await popup.locator('[data-open-dossier="' + unrelated + '"]').waitFor();
      assert.equal(await header.textContent(), headerCount);
      assert.deepEqual(current.errors, []);
      current.ok = true;

      async function animateCount(selector, expected) {
        const target = page.locator(selector).and(page.getByText(expected, { exact: true }));
        await target.waitFor({ state: 'attached' });
        assert.equal(await target.textContent(), expected);
      }
    } catch (error) {
      current.failure = String(error);
      await page.screenshot({ path: join(output, label + '-failure.png'), animations: 'disabled' }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
