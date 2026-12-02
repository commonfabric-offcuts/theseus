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
  const opened = await post('Open seed beds');
  const archived = await post('Last year’s beds');
  const trashed = await post('Old potting notes');
  const unrelated = await post('Weather and rain');
  for (const id of [opened, archived, trashed]) await tags(id, 'Garden');
  for (const name of ['Mulch', 'Herbs', 'Early planting', 'Weekend', 'Seed orders', 'Plant labels']) await tags(unrelated, name);
  // Keep the selected name in the first page and give the panel a second page.
  await act('stack.tag', opened, { name: 'Garden', applied: false });
  await tags(opened, 'Garden');
  const recent = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id: topic, direction: 'before', limit: 30 } });
  await act('stack.aside', archived, { through: recent.items.find(item => item.id === archived).seq });
  await act('stack.trash', trashed, { trashed: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();

  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    const current = { width, colorScheme, errors: [], reads: [] };
    report.cases.push(current);
    try {
      page.setDefaultTimeout(8500);
      page.on('pageerror', error => current.errors.push(error.stack ?? error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const read = request.postDataJSON();
        if (read) current.reads.push(read);
      });
      const activate = element => phone ? element.tap() : element.click();
      const shown = async () => {
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) await activate(page.locator('#things-open'));
      };
      await shown();
      const rail = page.locator('#things'), panel = rail.locator('.tag-shelf');
      const tag = panel.locator('.tag-switch[data-tag-key=garden]');
      const bar = rail.locator('.rail-tag-bar');
      const shelf = rail.locator('.archive-shelf');
      await tag.waitFor();
      assert.equal(await panel.locator('.tag-shelf-count').textContent(), '7');
      assert.equal(await tag.locator('.tag-switch-count').textContent(), '2');
      assert.equal(await tag.getAttribute('aria-pressed'), 'false');
      assert.equal(current.reads.some(read => read.name?.endsWith('_by_tag')), false);
      const headerCount = page.locator('#open-dossiers-count');
      await headerCount.waitFor();
      const originalOpenCount = await headerCount.textContent();
      const start = current.reads.length;
      await activate(tag);
      await bar.getByText('2 here', { exact: true }).waitFor();
      assert.equal(await tag.getAttribute('aria-pressed'), 'true');
      assert.equal(await bar.locator('.rail-tag-name').textContent(), 'Tagged “Garden”');
      assert.equal(await headerCount.textContent(), originalOpenCount);
      await rail.locator('[data-key=dossiers]').getByText('Open seed beds', { exact: true }).waitFor();
      await shelf.locator('.shelf-dossier[data-id="' + archived + '"]').waitFor();
      await rail.locator('[data-key=images]').getByText('Nothing here tagged “Garden”').waitFor();
      await rail.locator('[data-key=notebook]').getByText('Nothing here tagged “Garden”').waitFor();
      await rail.locator('[data-key=previews]').getByText('Nothing here tagged “Garden”').waitFor();
      assert.equal(await shelf.locator('.archive-trash').isHidden(), true);
      for (const name of ['topic_files_by_tag', 'topic_pages_by_tag', 'topic_links_by_tag',
        'topic_open_dossiers_by_tag', 'dossier_archive_by_tag']) assert.ok(current.reads.slice(start).some(read => read.name === name), name);
      const untagged = new Set(['topic_images', 'memory_items', 'workspace_links', 'topic_open_dossiers', 'dossier_archive']);
      const firstTagged = current.reads.findIndex((read, index) => index >= start && read.name?.endsWith('_by_tag'));
      assert.ok(firstTagged >= start);
      assert.ok(current.reads.slice(firstTagged).every(read => !untagged.has(read.name)));
      await page.screenshot({ path: join(output, label + '-count-bar.png'), animations: 'disabled' });
      await shown();
      await bar.getByText('2 here', { exact: true }).waitFor();
      if (phone) await activate(bar.getByRole('button', { name: 'Clear tag filter' }));
      else { await tag.focus(); await page.keyboard.press('Escape'); }
      await bar.waitFor({ state: 'hidden' });
      assert.equal(await tag.getAttribute('aria-pressed'), 'false');
      const dossiers = rail.locator('[data-key=dossiers]');
      if (await dossiers.getAttribute('open') !== null)
        await activate(dossiers.locator('.things-disclosure'));
      await page.waitForFunction(() => !document.querySelector('#things details[data-key=dossiers]').open);
      const more = panel.locator('.tag-switch-more');
      assert.equal(await more.textContent(), 'More tags');
      await activate(more);
      const moreTag = panel.locator('.tag-switch[data-tag-key=mulch]');
      await moreTag.waitFor();
      await activate(moreTag);
      await bar.getByText('1 here', { exact: true }).waitFor();
      assert.equal(await moreTag.getAttribute('aria-pressed'), 'true');
      await activate(bar.getByRole('button', { name: 'Clear tag filter' }));
      await bar.waitFor({ state: 'hidden' });
      assert.equal(await dossiers.getAttribute('open'), null);
      assert.deepEqual(current.errors, []);
      current.ok = true;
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
