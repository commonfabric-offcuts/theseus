import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
const saved = 'https://saved-reference.test/field';
const preview = 'https://unsaved-preview.test/preview/note';
let browser;

try {
  const { origin, actor, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init?.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const posted = await control({ method: 'agent_message', source: 'topic', sender: 'person', operation_id: 'rail-tile-files',
    topic_id: 't1', body: '[An unsaved preview](' + preview + ')',
    attachments: [
      { name: 'Harbor plan.pdf', pdf: Buffer.from(await readFile(new URL('./fixtures/rail-preview.pdf.b64', import.meta.url), 'utf8'), 'base64').toString('ascii') },
      { name: 'Harbor diagram.png', png: [70, 40] },
      { name: 'Field notes.txt', text: 'Fixture field notes.\n' },
    ] });
  assert.equal(posted.status, 'committed', JSON.stringify(posted));
  const link = await api.command({ v: 1, instance_id, operation_id: 'rail-tile-link', kind: 'workspace.link_set',
    target: { workspace_id: 'w1' }, expected: { authority: { authority_id, authority_epoch }, link_revision: 0 },
    args: { url: saved, title: 'Saved field guide', removed: false } });
  assert.equal(link.status, 'committed', JSON.stringify(link));
  const view = async (name, args) => control({ method: 'agent_view', actor, name, args });
  const setup = async input => {
    const receipt = await control({ topic_id: 't1', sender: actor, ...input });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  for (const member of ['fixture-other-person', 'fixture-notebook-agent']) {
    await setup({ method: 'outcome_change', operation_id: 'tile-member-' + member,
      workspace_id: 'w1', member, present: true });
  }
  const archive = await setup({ method: 'agent_message', source: 'topic', operation_id: 'tile-archive-root',
    body: 'Archived field notes', read: true });
  const source = await view('topic_messages', { topic_id: 't1', message_ids: [archive.message_id] });
  await setup({ method: 'stack_act', kind: 'stack.aside', operation_id: 'tile-archive-aside',
    message_id: archive.message_id, args: { through: source.items[0].seq } });
  await setup({ method: 'agent_page', operation_id: 'tile-notebook', item_id: 'tile-notebook',
    title: 'Notebook field notes', body: 'Our route.' });
  const otherTopic = (await view('conversation', { workspace_id: 'w1' })).conversation.topic_id;
  const topicVersion = async id => (await view('topic', { topic_id: id })).topic.version;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();

  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    let refuseArchiveRead = false;
    const retiredReads = [];
    await context.route('**/*', route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin) return route.abort();
      if (address.pathname === '/api/view') {
        const read = request.postDataJSON();
        if (refuseArchiveRead && read?.name === 'topic_messages' && read.args?.message_ids?.includes(posted.result.message_id)) {
          refuseArchiveRead = false;
          return route.fulfill({ json: { instance_id,
            error: { code: 'INTERNAL', message: 'Fixture archive position unavailable', retryable: false } } });
        }
        if (/(?:_tags|_tag_names|_by_tag)$/.test(read?.name)) retiredReads.push(read.name);
      }
      return route.continue();
    });
    const page = await context.newPage();
    const current = { width, colorScheme, errors: [] };
    report.cases.push(current);
    try {
      const activate = element => phone ? element.tap() : element.click();
      const captureErrors = tab => {
        tab.setDefaultTimeout(10000);
        tab.on('pageerror', error => current.errors.push(error.stack ?? error.message));
      };
      const show = async (tab, id) => {
        await tab.goto(origin + '/?topic=' + encodeURIComponent(id));
        await tab.locator('body[data-ready=true]').waitFor();
        if (phone && id === otherTopic) await activate(tab.locator('#things-open'));
      };
      const section = async (tab, key) => {
        const part = tab.locator('#things details[data-key=' + key + ']');
        await part.waitFor();
        if (await part.getAttribute('open') === null) await activate(part.locator('.things-disclosure'));
        return part;
      };
      const popup = page.locator('.dossier-tag-picker');
      const menu = async (tile, name) => {
        await tile.click({ button: 'right' });
        const list = page.getByRole('menu', { name, exact: true });
        await list.waitFor();
        return list;
      };
      captureErrors(page);
      await show(page, 't1');
      const checkShortcut = async row => {
        await row.waitFor();
        await row.focus();
        await page.keyboard.press('Alt+t');
        assert.equal(await popup.count(), 0);
        await row.and(page.locator(':focus')).waitFor();
      };
      if (!phone) {
        const open = page.locator('#things [data-open-dossier="' + posted.result.message_id + '"]');
        await checkShortcut(open);
        const openMenu = await menu(open, 'This dossier');
        assert.equal(await openMenu.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
        await page.keyboard.press('Escape');
        await activate(page.locator('#things [aria-controls="archive-panel"]'));
        const archived = page.locator('#archive-panel .shelf-dossier[data-id="' + archive.message_id + '"]');
        await checkShortcut(archived);
        const archivedMenu = await menu(archived, 'Archived dossier');
        assert.equal(await archivedMenu.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
        await page.keyboard.press('Escape');
      }
      await activate(page.getByRole('tab', { name: /^Knowledge/ }));
      const grid = page.locator('.knowledge-grid');
      await checkShortcut(grid.locator('[data-page-id=tile-notebook]'));
      const examples = [
        [grid.locator('[data-rail-file=rail-tile-files-media-0]'), 'PDF'],
        [grid.locator('[data-rail-image=rail-tile-files-media-1]'), 'Image'],
        [grid.locator('[data-rail-file=rail-tile-files-media-2]'), 'File'],
      ];
      for (const [tile, name] of examples) {
        if (name === 'Image') await tile.locator('img:not([hidden])').waitFor();
        const withArchiveFailure = name === 'PDF' && !phone;
        if (withArchiveFailure) refuseArchiveRead = true;
        let list = await menu(tile, name);
        if (withArchiveFailure) {
          assert.equal(refuseArchiveRead, false);
          assert.equal(await list.getByRole('menuitem', { name: /^Archive its message/ }).count(), 0);
        }
        const action = name === 'File' ? 'Download file' : 'Open in window';
        await list.getByRole('menuitem', { name: action, exact: true }).waitFor();
        assert.equal(await list.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
        await page.keyboard.press('Escape');
        await list.waitFor({ state: 'detached' });
        await checkShortcut(tile);
        list = await menu(tile, name);
        if (withArchiveFailure) await list.getByRole('menuitem', { name: /^Archive its message/ }).waitFor();
        assert.equal(await list.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
        await page.keyboard.press('Escape');
        await list.waitFor({ state: 'detached' });
      }

      const loose = grid.locator('[data-outcome-link="' + preview + '"]');
      const looseMenu = await menu(loose, 'Link');
      assert.equal(await looseMenu.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
      await page.keyboard.press('Escape');
      await loose.focus();
      await page.keyboard.press('Alt+t');
      assert.equal(await popup.count(), 0);

      if (!phone) {
        await activate(page.locator('.topic-knowledge-home .knowledge-add'));
        await activate(page.getByRole('menuitem', { name: 'Add link', exact: true }));
        const field = page.getByRole('textbox', { name: 'Link title' });
        await field.focus();
        await page.keyboard.press('Alt+t');
        assert.equal(await popup.count(), 0);
        await field.and(page.locator(':focus')).waitFor();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      }

      const second = await context.newPage();
      captureErrors(second);
      await show(second, otherTopic);
      const otherLinks = await section(second, 'previews');
      const otherTile = otherLinks.locator('[data-outcome-link="' + saved + '"]');
      await otherTile.waitFor();
      const versions = await Promise.all(['t1', otherTopic].map(topicVersion));
      const tile = grid.locator('[data-outcome-link="' + saved + '"]');
      const savedMenu = await menu(tile, 'Link');
      assert.equal(await savedMenu.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
      await page.keyboard.press('Escape');
      assert.deepEqual(await Promise.all(['t1', otherTopic].map(topicVersion)), versions);

      await second.bringToFront();
      await otherTile.waitFor();
      // Only the old tag filter hid the ordinary Dossiers section here.
      const dossiers = second.locator('#things [data-key=dossiers]');
      await dossiers.waitFor();
      assert.equal(await dossiers.locator('[data-open-dossier="' + posted.result.message_id + '"]').count(), 0);
      assert.equal(await second.locator('#things .rail-tag-bar, #things .tag-switch').count(), 0);

      const heading = second.locator('#topic-title');
      const conversationTitle = await heading.textContent();
      const viewRoute = url => url.pathname === '/api/view';
      const affected = ({ scope }) => scope?.kind === 'topic' && scope.id === otherTopic;
      const denials = current.denials = [];
      const denyConversation = async route => {
        const { name, args } = route.request().postDataJSON();
        // A denied window group falls back to a separate read for each scope.
        if (name !== 'changes' || !(args.windows ?? [args]).some(affected)) return route.fallback();
        denials.push(args.windows ? 'group' : 'topic');
        return route.fulfill({ json: { instance_id,
          error: { code: 'FORBIDDEN', message: 'Fixture access denied', retryable: false } } });
      };
      await second.route(viewRoute, denyConversation);
      await setup({ method: 'agent_message', operation_id: 'conversation-access-' + label,
        topic_id: otherTopic, sender: 'person', whole_topic: true, body: 'Update while access is checked.' });
      await second.waitForFunction(() => document.querySelector('#topic-title')?.textContent === 'Topic unavailable');
      assert.equal(await otherTile.count(), 0);
      await second.unroute(viewRoute, denyConversation);
      assert.ok(denials.includes('topic'), 'the topic itself was denied');
      if (phone) await activate(second.locator('#things-close'));
      await activate(second.getByRole('button', { name: 'Retry updates' }));
      await second.waitForFunction(title => document.querySelector('#topic-title')?.textContent === title, conversationTitle);
      const openRail = second.locator('#things-open');
      if (phone && await openRail.getAttribute('aria-expanded') !== 'true') await activate(openRail);
      await otherTile.waitFor();
      await second.close();
      await page.bringToFront();
      await page.screenshot({ path: join(output, label + '-tiles.png'), animations: 'disabled' });
      await menu(tile, 'Link');
      await page.screenshot({ path: join(output, label + '-tile-menu.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await tile.focus();
      await page.keyboard.press('Alt+t');
      assert.equal(await popup.count(), 0);
      for (const reader of ['fixture-other-person', 'fixture-notebook-agent']) {
        const readAs = (name, args) => control({ method: 'agent_view', actor: reader, name, args });
        const images = await readAs('topic_images', { topic_id: 't1', include_files: true });
        assert.ok(images.items.some(item => item.attachment.name === 'Harbor plan.pdf'));
        assert.ok(images.items.every(item => !item.tags?.length && !item.tag_count && !item.file_tag_labels?.length));
        const theirLinks = await readAs('workspace_links', { workspace_id: 'w1' });
        const theirSaved = theirLinks.items.find(item => item.url === saved);
        assert.ok(theirSaved && !theirSaved.tags?.length);
      }
      assert.deepEqual(retiredReads, []);
      await page.screenshot({ path: join(output, label + '-rail.png'), animations: 'disabled' });
      assert.deepEqual(current.errors, []);
      current.ok = true;
    } catch (error) {
      current.failure = String(error);
      await context.pages().at(-1)?.screenshot({ path: join(output, label + '-failure.png'), animations: 'disabled' }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null }, errors());
}
