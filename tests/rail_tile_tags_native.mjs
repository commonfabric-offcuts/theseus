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
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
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
  const otherTopic = (await view('conversation', { workspace_id: 'w1' })).conversation.topic_id;
  const topicVersion = async id => (await view('topic', { topic_id: id })).topic.version;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();

  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    let refuseArchiveRead = false;
    await context.route('**/*', route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== origin) return route.abort();
      if (refuseArchiveRead && address.pathname === '/api/view') {
        const read = request.postDataJSON();
        if (read?.name === 'topic_messages' && read.args?.message_ids?.includes(posted.result.message_id)) {
          refuseArchiveRead = false;
          return route.abort('failed');
        }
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

      const links = await section(page, 'previews');
      const loose = links.locator('[data-outcome-link="' + preview + '"]');
      const looseMenu = await menu(loose, 'Link');
      assert.equal(await looseMenu.getByRole('menuitem', { name: /^Tags…/ }).count(), 0);
      await page.keyboard.press('Escape');
      await loose.focus();
      await page.keyboard.press('Alt+t');
      assert.equal(await popup.count(), 0);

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
      const otherSwitch = second.locator('#things .tag-switch').filter({ hasText: linkTag });
      await otherSwitch.waitFor();
      assert.equal(await otherSwitch.locator('.tag-switch-count').textContent(), '1');
      await otherLinks.locator('[data-outcome-link="' + saved + '"][aria-label*="' + linkTag + '"]').waitFor();
      assert.deepEqual(await Promise.all(['t1', otherTopic].map(topicVersion)), versions);
      await activate(otherSwitch);
      await second.locator('#things .rail-tag-bar').getByText('1 here', { exact: true }).waitFor();
      await otherTile.locator('.rail-tile-tags svg').waitFor();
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
