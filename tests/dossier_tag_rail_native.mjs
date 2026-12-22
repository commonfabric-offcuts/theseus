import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const topic = 'garden-tags';
  await control({ method: 'light_outcome', outcome: 'garden', title: 'Garden notes',
    topic: { id: topic, title: 'Spring planting' } });
  let operation = 0;
  const command = async words => {
    const receipt = await control({ operation_id: 'tag-rail-' + ++operation, sender: actor, topic_id: topic, ...words });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async body => (await command({ method: 'agent_message', source: 'topic', body,
    divergence_reason: 'Independent synthetic garden dossier.', read: true })).message_id;
  const act = (kind, message_id, args) => command({ method: 'stack_act', kind, message_id, args });
  const tags = (id, name) => act('stack.tag', id, { name, applied: true });
  const roots = [];
  for (let i = 1; i <= 26; i++) roots.push(await post('Planting notes ' + String(i).padStart(2, '0')));
  const archived = roots.at(-1), trashed = await post('Old potting notes');
  await post('Weather and rain');
  for (let i = 1; i <= 25; i++) await tags(roots[i % roots.length], 'Seed batch ' + String(i).padStart(2, '0'));
  for (const [index, name] of ['More', 'Herbs', 'Early planting', 'Weekend', 'Seed orders'].entries())
    await tags(roots[index], name);
  for (const id of [...roots, trashed]) await tags(id, 'Garden');
  const recent = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id: topic, direction: 'before', limit: 30 } });
  await act('stack.aside', archived, { through: recent.items.find(item => item.id === archived).seq });
  await act('message.star', roots.at(-2), { starred: true });
  await act('stack.trash', trashed, { trashed: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();

  let refreshDossier = 10;
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const label = width + '-' + colorScheme, phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const requests = [];
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const read = request.postDataJSON();
        if (['dossier_archive', 'dossier_archive_by_tag', 'dossier_topic_tags', 'dossier_tagged'].includes(read?.name) ||
            read?.name === 'topic_messages' && read.args.dossier_id) requests.push(read);
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#things-open').tap();
      const rail = page.locator('#things');
      const tagsPanel = rail.locator(':scope > .tag-shelf');
      const activate = target => phone ? target.tap() : target.click();
      const switches = tagsPanel.locator('.tag-switch');
      const selected = tagsPanel.locator('.tag-switch[aria-pressed=true]');
      const bar = rail.locator('.rail-tag-bar');
      const clear = bar.locator('[aria-label="Clear tag"]');
      await switches.first().waitFor();
      assert.equal(await switches.count(), 6);
      assert.equal(await tagsPanel.locator('details').count(), 0);
      assert.equal(await bar.isHidden(), true);
      assert.ok(requests.some(read => read.name === 'dossier_topic_tags'));
      assert.equal(requests.filter(read => read.name !== 'dossier_topic_tags').length, 0);
      const first = switches.first(), second = switches.nth(1);
      await activate(first);
      await bar.waitFor();
      const count = await first.locator('.tag-switch-count').textContent();
      assert.equal(await bar.locator('.rail-tag-count').textContent(), count + ' here');
      assert.equal(await first.getAttribute('aria-pressed'), 'true');
      if (!phone) {
        const dossier = rail.locator('button[data-open-dossier][role=treeitem]').first();
        const selectedDossiers = rail.locator('button[data-open-dossier][aria-selected=true]');
        const menu = page.locator('.message-menu-list[role=menu]');
        const openSelectionMenu = async () => {
          await dossier.focus();
          await page.keyboard.press('Shift+ArrowDown');
          await selectedDossiers.nth(1).waitFor();
          await dossier.press('Shift+F10');
          await menu.waitFor();
        };
        await openSelectionMenu();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        assert.equal(await dossier.getAttribute('aria-selected'), 'true');
        await page.keyboard.press('Escape');
        assert.equal(await rail.getAttribute('aria-multiselectable'), null);
        assert.equal(await first.getAttribute('aria-pressed'), 'true');
        await openSelectionMenu();
        // A press outside a menu dismisses it and consumes that click.
        await activate(second);
        await menu.waitFor({ state: 'hidden' });
        assert.equal(await dossier.getAttribute('aria-selected'), 'true');
        assert.equal(await selectedDossiers.count(), 2);
        assert.equal(await first.getAttribute('aria-pressed'), 'true');
        assert.equal(await second.getAttribute('aria-pressed'), 'false');
      }
      await activate(second);
      assert.equal(await rail.getAttribute('aria-multiselectable'), null);
      assert.equal(await page.locator('.message-menu-list[role=menu]').isHidden(), true);
      assert.equal(await first.getAttribute('aria-pressed'), 'false');
      assert.equal(await second.getAttribute('aria-pressed'), 'true');
      await activate(second);
      await bar.waitFor({ state: 'hidden' });
      const more = tagsPanel.locator('.tag-switch-more[role=treeitem]');
      const moreTag = tagsPanel.locator('.tag-switch[data-tag-key="more"]');
      const moreTagCount = moreTag.locator('.tag-switch-count');
      const nextCount = Number(await moreTagCount.textContent()) + 1;
      await more.focus();
      await tags(roots[refreshDossier++], 'More');
      await moreTagCount.filter({ hasText: new RegExp('^' + nextCount + '$') }).waitFor();
      assert.equal(await more.evaluate(el => el.ownerDocument.activeElement === el), true,
        'the pagination button keeps focus when the tag named More repaints');
      await page.keyboard.press('Enter');
      await switches.nth(6).waitFor();
      assert.equal(await moreTag.getAttribute('aria-pressed'), 'false');
      assert.equal(requests.filter(read => read.name === 'dossier_topic_tags' && read.args.cursor).length, 1);
      await activate(switches.nth(6));
      assert.equal(await selected.count(), 1);
      assert.equal(await switches.nth(6).getAttribute('aria-pressed'), 'true');
      const picked = await selected.locator('.tag-switch-name').textContent();
      const name = bar.locator('.rail-tag-name');
      assert.equal(await name.textContent(), picked);
      assert.equal(await name.evaluate(el => el.scrollWidth <= el.clientWidth), true);
      const status = rail.locator('.rail-top-controls > [role=status]');
      const spoken = `Tagged “${picked}”, 1 here`;
      assert.equal(await status.textContent(), spoken);
      assert.ok((await status.ariaSnapshot()).includes(spoken));
      await page.screenshot({ path: join(output, label + '-tag-switches.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await bar.waitFor({ state: 'hidden' });
      assert.equal(await selected.count(), 0);
      if (phone) {
        assert.equal(await page.locator('html').getAttribute('data-things-open'), '');
        await page.keyboard.press('Escape');
        await rail.waitFor({ state: 'hidden' });
        await page.locator('#things-open').tap();
      }
      await activate(first);
      await activate(clear);
      await bar.waitFor({ state: 'hidden' });
      const scoped = ['topic_open_dossiers_by_tag',
        'topic_pages_by_tag', 'topic_files_by_tag', 'topic_links_by_tag'];
      const pickedName = await first.locator('.tag-switch-name').textContent();
      const reads = scoped.map(name => page.waitForResponse(response => {
        const request = response.request().postDataJSON();
        return request?.name === name && request.args.name === pickedName;
      }));
      await activate(first);
      await Promise.all((await Promise.all(reads)).map(response => response.finished()));
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#things-open').tap();
      await switches.first().waitFor();
      assert.equal(await selected.count(), 0);
      assert.equal(await bar.isHidden(), true);
      // Seed batch 01 is beyond the first Core page. Its last assignment
      // disappears while both archive folds are closed.
      if (label === '390-dark') {
        const seed = tagsPanel.locator('[data-tag-key="seed batch 01"]');
        await activate(more);
        await switches.nth(29).waitFor();
        await activate(more);
        await activate(seed);
        await bar.getByText('1 here', { exact: true }).waitFor();
        await rail.locator('[data-open-dossier="' + roots[1] + '"]').waitFor();
        await act('stack.tag', roots[1], { name: 'Seed batch 01', applied: false });
        await bar.getByText('0 here', { exact: true }).waitFor();
        assert.equal(await seed.locator('.tag-switch-count').textContent(), '0');
        assert.equal(await seed.getAttribute('aria-pressed'), 'true');
        assert.equal(requests.some(row => row.name.startsWith('dossier_archive')), false);
        await page.screenshot({ path: join(output, label + '-empty-tag.png'), animations: 'disabled' });
        report.emptyTag = true;
      }
      assert.deepEqual(errors, []);
      report.cases.push({ label, switches: 6, moreRetainsFocus: true, resetOnReload: true });
      console.log('PASS', label);
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
