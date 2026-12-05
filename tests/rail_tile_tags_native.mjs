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
  const posted = await control({ method: 'agent_message', source: 'topic', sender: 'person', operation_id: 'tag-tile-files',
    topic_id: 't1', body: '[An unsaved preview](' + preview + ')',
    attachments: [
      { name: 'Harbor plan.pdf', pdf: Buffer.from(await readFile(new URL('./fixtures/rail-preview.pdf.b64', import.meta.url), 'utf8'), 'base64').toString('ascii') },
      { name: 'Harbor diagram.png', png: [70, 40] },
      { name: 'Field notes.txt', text: 'Fixture field notes.\n' },
    ] });
  assert.equal(posted.status, 'committed', JSON.stringify(posted));
  const link = await api.command({ v: 1, instance_id, operation_id: 'tag-tile-link', kind: 'workspace.link_set',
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
    await setup({ method: 'outcome_change', operation_id: 'tag-member-' + member,
      workspace_id: 'w1', member, present: true });
  }
  const archive = await setup({ method: 'agent_message', source: 'topic', operation_id: 'tag-archive-root',
    body: 'Archived field notes', read: true });
  const source = await view('topic_messages', { topic_id: 't1', message_ids: [archive.message_id] });
  await setup({ method: 'stack_act', kind: 'stack.aside', operation_id: 'tag-archive-aside',
    message_id: archive.message_id, args: { through: source.items[0].seq } });
  await setup({ method: 'agent_page', operation_id: 'tag-notebook', item_id: 'tag-notebook',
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
    const appliedPickerReads = [], unfilteredTagReads = [];
    await context.route('**/*', route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin) return route.abort();
      if (address.pathname === '/api/view') {
        const read = request.postDataJSON();
        if (refuseArchiveRead && read?.name === 'topic_messages' && read.args?.message_ids?.includes(posted.result.message_id)) {
          refuseArchiveRead = false;
          return route.abort('failed');
        }
        if (read?.name === 'dossier_topic_tags') unfilteredTagReads.push(read);
        if (read?.name === 'dossier_tag_names' && read.args.include_applied) appliedPickerReads.push(read.args);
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
        if (phone) await activate(tab.locator('#things-open'));
      };
      const section = async (tab, key) => {
        const part = tab.locator('#things details[data-key=' + key + ']');
        await part.waitFor();
        if (await part.getAttribute('open') === null) await activate(part.locator('.things-disclosure'));
        return part;
      };
      const popup = page.locator('.dossier-tag-picker');
      const closePopup = async () => {
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'detached' });
      };
      const apply = async name => {
        await popup.getByRole('textbox', { name: 'Find or add a tag' }).fill(name);
        const chip = popup.getByRole('button', { name, exact: true });
        await chip.or(popup.getByRole('button', { name: 'Add “' + name + '”', exact: true })).click();
        await chip.and(popup.locator('[aria-pressed=true]')).waitFor();
      };
      const menu = async (tile, name) => {
        await tile.click({ button: 'right' });
        const list = page.getByRole('menu', { name, exact: true });
        await list.waitFor();
        return list;
      };
      captureErrors(page);
      await show(page, 't1');
      const files = await section(page, 'images');
      const examples = [
        [files.locator('[data-rail-file=tag-tile-files-media-0]'), 'PDF'],
        [files.locator('[data-rail-image=tag-tile-files-media-1]'), 'Image'],
        [files.locator('[data-rail-file=tag-tile-files-media-2]'), 'File'],
      ];
      const tag = phone ? 'Phone fieldwork' : 'Desktop fieldwork';
      for (const [tile, name] of examples) {
        if (name === 'Image') await tile.locator('img:not([hidden])').waitFor();
        const withArchiveFailure = name === 'PDF' && !phone;
        if (withArchiveFailure) refuseArchiveRead = true;
        let list = await menu(tile, name);
        if (withArchiveFailure) {
          assert.equal(refuseArchiveRead, false);
          assert.equal(await list.getByRole('menuitem', { name: /^Archive its message/ }).count(), 0);
        }
        if (name !== 'Image') await list.getByRole('menuitem', { name: 'Open', exact: true }).waitFor();
        await list.getByRole('menuitem', { name: /^Tags…/ }).click();
        await popup.waitFor();
        await apply(tag);
        await closePopup();
        await tile.and(page.locator('[aria-label*="' + tag + '"]')).waitFor();
        const mark = tile.locator('.rail-tile-tags');
        await mark.locator('svg').waitFor();
        if (!phone) assert.equal(await mark.textContent(), '');
        if (name === 'Image') {
          await examples[0][0].focus();
          await page.keyboard.press('ArrowRight');
          assert.equal(await tile.locator('img:focus').count(), 1);
          assert.match(await tile.locator('img').getAttribute('alt'), new RegExp(tag));
        } else await tile.focus();
        await page.keyboard.press('Alt+t');
        await popup.waitFor();
        assert.equal(await popup.getByRole('button', { name: tag, exact: true }).getAttribute('aria-pressed'), 'true');
        if (name === 'PDF' && !phone) await apply('Planning reference');
        await closePopup();
        if (name === 'Image') await tile.locator('img:focus').waitFor();
        if (name === 'PDF' && !phone) await mark.filter({ hasText: '2' }).waitFor();
        list = await menu(tile, name);
        const tagsAction = list.getByRole('menuitem', { name: /^Tags…/ });
        assert.ok((await tagsAction.textContent()).includes(tag));
        if (name === 'PDF' && !phone) {
          assert.equal(await mark.textContent(), '2');
          assert.ok((await tagsAction.textContent()).includes('Planning reference'));
          assert.match(await tile.getAttribute('aria-label'), /Desktop fieldwork, Planning reference/);
        }
        await page.keyboard.press('Escape');
        await list.waitFor({ state: 'detached' });
      }

      if (!phone) {
        const openRows = await section(page, 'dossiers');
        const notebook = await section(page, 'notebook');
        const dossierRows = [
          [openRows.locator('[data-open-dossier="' + posted.result.message_id + '"]'), 'Open route'],
          [page.locator('#things .shelf-dossier[data-id="' + archive.message_id + '"]'), 'Earlier route'],
          [notebook.locator('[data-page-id=tag-notebook]'), 'Notebook route'],
        ];
        for (const [row, name] of dossierRows) {
          await row.waitFor();
          await row.focus();
          await page.keyboard.press('Alt+t');
          await popup.waitFor();
          await apply(name);
          await closePopup();
          await row.and(page.locator(':focus')).waitFor();
        }
        const openMenu = await menu(dossierRows[0][0], 'This message');
        await openMenu.getByRole('menuitem', { name: /^Tags…/ }).click();
        await popup.getByRole('button', { name: 'Open route', exact: true }).and(popup.locator('[aria-pressed=true]')).waitFor();
        await closePopup();
        const archivedMenu = await menu(dossierRows[1][0], 'Archived dossier');
        await archivedMenu.getByRole('menuitem', { name: /^Tags…/ }).click();
        await popup.getByRole('button', { name: 'Earlier route', exact: true }).and(popup.locator('[aria-pressed=true]')).waitFor();
        await apply('Open route');
        await closePopup();

        const filter = page.locator('#things .tag-switch[data-tag-key="open route"]');
        await filter.click();
        const rowSelector = id => id === archive.message_id
          ? `#things .shelf-dossier[data-id="${id}"]`
          : `#things button[data-open-dossier="${id}"]`;
        const clearMatchingTag = async id => {
          const row = page.locator(rowSelector(id));
          await row.waitFor();
          await row.focus();
          await page.keyboard.press('Alt+t');
          if (id === archive.message_id) {
            await apply('Keep this row');
            await page.locator('#things .tag-switch[data-tag-key="keep this row"]').waitFor();
            assert.equal(await row.isVisible(), true);
            await page.waitForFunction(selector => {
              const row = document.querySelector(selector);
              const popup = document.querySelector('.dossier-tag-picker');
              if (!row || !popup) return false;
              const anchor = row.getBoundingClientRect(), picker = popup.getBoundingClientRect();
              return Math.abs(picker.top - anchor.bottom - 4) <= 1 ||
                Math.abs(picker.bottom - anchor.top + 4) <= 1;
            }, rowSelector(id));
            await popup.getByRole('textbox', { name: 'Find or add a tag' }).fill('Open route');
          }
          await popup.getByRole('button', { name: 'Open route', exact: true }).and(popup.locator('[aria-pressed=true]')).click();
          await row.waitFor({ state: 'detached' });
          await popup.waitFor({ state: 'detached' });
        };
        await clearMatchingTag(archive.message_id);
        await filter.and(page.locator(':focus')).waitFor();
        await clearMatchingTag(posted.result.message_id);
        await filter.and(page.locator(':focus')).waitFor();
        await page.locator('#things .rail-tag-bar').getByText('0 here', { exact: true }).waitFor();
        await filter.click();
        await filter.waitFor({ state: 'detached' });
      }

      const links = await section(page, 'previews');
      const loose = links.locator('[data-outcome-link="' + preview + '"]');
      const looseMenu = await menu(loose, 'Link');
      assert.equal(await looseMenu.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
      await page.keyboard.press('Escape');
      await loose.focus();
      await page.keyboard.press('Alt+t');
      assert.equal(await popup.count(), 0);

      const pencil = links.getByRole('button', { name: 'Add link', exact: true });
      if (!phone) {
        await pencil.click();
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
      const tile = links.locator('[data-outcome-link="' + saved + '"]');
      const savedMenu = await menu(tile, 'Link');
      await savedMenu.getByRole('menuitem', { name: /^Tags…/ }).click();
      await popup.waitFor();
      const linkTag = phone ? 'Mobile reference' : 'Research and reading';
      await apply(linkTag);
      if (!phone) await apply('Sources to revisit');
      await closePopup();
      await otherTile.and(second.locator('[aria-label*="' + linkTag + '"]')).waitFor();
      const tagsThere = await view('dossier_topic_tags', { topic_id: otherTopic });
      assert.equal(tagsThere.items.find(row => row.name === linkTag)?.count, 1);
      assert.deepEqual(await Promise.all(['t1', otherTopic].map(topicVersion)), versions);
      await otherTile.locator('.rail-tile-tags svg').waitFor();
      await second.bringToFront();
      const tagSwitch = second.locator('#things .tag-switch').filter({ hasText: linkTag });
      const bar = second.locator('#things .rail-tag-bar');
      const clear = bar.getByRole('button', { name: 'Clear tag', exact: true });
      await tagSwitch.waitFor();
      assert.equal(await tagSwitch.locator('.tag-switch-count').textContent(), '1');
      await activate(tagSwitch);
      await bar.getByText('1 here', { exact: true }).waitFor();
      await otherTile.waitFor();
      assert.equal(await second.locator('#things [data-key=dossiers]').isHidden(), true);

      const heading = second.locator('#topic-title');
      const conversationTitle = await heading.textContent();
      const denyConversation = async route => {
        const { name, args } = route.request().postDataJSON();
        if (name !== 'changes' || args.scope?.kind !== 'topic' || args.scope.id !== otherTopic)
          return route.fallback();
        return route.fulfill({ json: { instance_id,
          error: { code: 'FORBIDDEN', message: 'Fixture access denied', retryable: false } } });
      };
      await second.route('**/api/view', denyConversation);
      await setup({ method: 'agent_message', operation_id: 'conversation-access-' + label,
        topic_id: otherTopic, sender: 'person', whole_topic: true, body: 'Update while access is checked.' });
      await second.waitForFunction(() => document.querySelector('#topic-title')?.textContent === 'Topic unavailable');
      assert.equal(await otherTile.count(), 0);
      await bar.waitFor({ state: 'hidden' });
      await second.unroute('**/api/view', denyConversation);
      if (phone) await activate(second.locator('#things-close'));
      await activate(second.getByRole('button', { name: 'Retry updates' }));
      await second.waitForFunction(title => document.querySelector('#topic-title')?.textContent === title, conversationTitle);
      const openRail = second.locator('#things-open');
      if (phone && await openRail.getAttribute('aria-expanded') !== 'true') await activate(openRail);
      await otherTile.waitFor();
      await bar.getByText('1 here', { exact: true }).waitFor();
      await clear.waitFor();
      assert.equal(await tagSwitch.getAttribute('aria-pressed'), 'true');
      await activate(clear);
      await bar.waitFor({ state: 'hidden' });
      await otherTile.waitFor();
      await second.close();
      await page.bringToFront();
      await tile.locator('.rail-tile-tags').filter({ hasText: phone ? '3' : '2' }).waitFor();
      await page.screenshot({ path: join(output, label + '-tile-marks.png'), animations: 'disabled' });
      const taggedLinkMenu = await menu(tile, 'Link');
      assert.ok((await taggedLinkMenu.getByRole('menuitem', { name: /^Tags…/ }).textContent()).includes(linkTag));
      await page.screenshot({ path: join(output, label + '-tile-menu.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await tile.focus();
      await page.keyboard.press('Alt+t');
      await popup.waitFor();
      assert.equal(await popup.getByRole('button', { name: linkTag, exact: true }).getAttribute('aria-pressed'), 'true');
      await closePopup();
      for (const reader of ['fixture-other-person', 'fixture-notebook-agent']) {
        const readAs = (name, args) => control({ method: 'agent_view', actor: reader, name, args });
        const images = await readAs('topic_images', { topic_id: 't1', include_files: true });
        assert.ok(images.items.some(item => item.attachment.name === 'Harbor plan.pdf'));
        assert.ok(images.items.every(item => !item.tags?.length && !item.tag_count && !item.file_tag_labels?.length));
        const theirLinks = await readAs('workspace_links', { workspace_id: 'w1' });
        const theirSaved = theirLinks.items.find(item => item.url === saved);
        assert.ok(theirSaved && !theirSaved.tags?.length);
        const theirCounts = await readAs('dossier_topic_tags', { topic_id: otherTopic });
        if (reader === 'fixture-notebook-agent') assert.equal(theirCounts.error?.code, 'FORBIDDEN', JSON.stringify(theirCounts));
        else assert.ok(!theirCounts.items.some(row => row.name === linkTag));
      }
      assert.equal(unfilteredTagReads.length, 0, 'visible counts learned from the existing Archive read');
      assert.ok(appliedPickerReads.length > 0);
      assert.ok(appliedPickerReads.every(read => read.topic_id === 't1' && read.media_id && read.prefix === ''));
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
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null }, errors());
}
