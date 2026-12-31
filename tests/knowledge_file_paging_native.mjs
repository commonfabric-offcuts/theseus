import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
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
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init?.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  let sequence = 0;
  const commit = async receipt => {
    const result = await receipt;
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  const send = (kind, target, args, revision) => commit(api.command({ v: 1, instance_id,
    operation_id: 'rail-resource-' + ++sequence, kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, ...revision } }));
  for (const [id, title] of [['field-kit', 'Field kit notes'], ['survey-log', 'Unrelated survey log']]) {
    await commit(control({ method: 'agent_page', operation_id: 'create-' + id, topic_id: 't1',
      item_id: id, title, body: 'Weather and survey observations.' }));
  }
  const saved = 'https://field-guide.test/route';
  await send('workspace.link_set', { workspace_id: 'w1' },
    { url: saved, title: 'Field guide', removed: false }, { link_revision: 0 });
  const loose = 'https://field-guide.test/preview/loose';
  const files = [];
  for (let start = 0; start < 27; start += 3) {
    const id = 'paged-rail-files-' + start;
    const names = Array.from({ length: 3 }, (_, offset) => 'Survey sheet ' + (start + offset) + '.png');
    await commit(control({ method: 'agent_message', source: 'topic', sender: 'person', operation_id: id,
      divergence_reason: 'Independent field packet.', topic_id: 't1', read: true,
      body: start === 24 ? '[Loose preview](' + loose + ')' : 'Field packet ' + start,
      attachments: names.map(name => ({ name, png: [70, 40] })) }));
    for (let offset = 0; offset < names.length; offset++) {
      const media = id + '-media-' + offset;
      files.push(media);
    }
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark'], [1280, 'dark'], [390, 'light']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage(), info = { width, colorScheme, reads: [], errors: [] };
    report.cases.push(info);
    try {
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => info.errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') info.reads.push(request.postDataJSON());
      });
      const activate = item => phone ? item.tap() : item.click();
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const start = info.reads.length;
      // Model a file window with older messages, retaining the real carrier cursor and items.
      await page.route('**/api/view', async route => {
        const read = route.request().postDataJSON();
        if (read.name !== 'topic_files' || read.args.cursor) return route.fallback();
        const response = await route.fetch(), body = await response.json();
        assert.equal(body.total, 27);
        assert.equal(body.items.length, 24);
        assert.ok(body.next_cursor);
        const { total, ...window } = body;
        return route.fulfill({ response, json: { ...window, total_at_least: total } });
      });
      await activate(page.getByRole('tab', { name: /^Knowledge/ }));
      const rail = page.locator('.topic-knowledge-home'), note = rail.locator('.knowledge-grid');
      const links = note, tiles = note.locator('[data-rail-image]');
      const more = rail.getByRole('button', { name: 'Show more files', exact: true });
      await activate(rail.locator('.knowledge-resource-more'));
      await note.locator('[data-page-id=field-kit]').waitFor();
      await links.locator('[data-outcome-link="' + saved + '"]').waitFor();
      await tiles.nth(23).waitFor();
      assert.equal(await tiles.count(), 24);
      await note.locator('[data-page-id=survey-log]').waitFor();
      await links.locator('[data-outcome-link="' + loose + '"]').waitFor();
      await page.screenshot({ path: join(output, label + '-resources.png'), animations: 'disabled' });
      await more.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-more-files.png'), animations: 'disabled' });
      const failLinks = async route => {
        if (route.request().postDataJSON()?.name === 'workspace_links')
          return route.fulfill({ json: { instance_id, error: { code: 'INTERNAL', message: 'Fixture Links error', retryable: false } } });
        return route.fallback();
      };
      await page.route('**/api/view', failLinks);
      await more.focus();
      await page.keyboard.press('Space');
      await tiles.nth(26).waitFor();
      assert.deepEqual((await tiles.evaluateAll(nodes => nodes.map(node => node.dataset.railImage))).sort(), [...files].sort());
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-rail-image'));
      assert.equal(await more.isVisible(), false);
      await rail.getByText('Some of this could not be read just now; what shows is what was read last.').waitFor();
      assert.equal(await links.locator('[data-outcome-link="' + saved + '"]').isVisible(), true);
      await page.unroute('**/api/view', failLinks);
      await links.locator('[data-outcome-link="' + saved + '"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-links.png'), animations: 'disabled' });
      const reads = info.reads.slice(start);
      assert.ok(reads.some(read => read?.name === 'topic_files' && Array.isArray(read.args.cursor)));
      assert.equal(reads.some(read => read.name.endsWith('_by_tag')), false);
      const addLink = async () => {
        await activate(rail.locator('.knowledge-add'));
        await activate(page.getByRole('menuitem', { name: 'Add link', exact: true }));
      };
      const form = rail.getByRole('form', { name: 'Save outcome link' });
      const url = form.getByRole('textbox', { name: 'Link URL' });
      const title = form.getByRole('textbox', { name: 'Link title' });
      const draftUrl = 'https://field-guide.test/draft';
      const draftTitle = 'Survey route draft';
      await addLink();
      await url.fill(draftUrl);
      await title.fill(draftTitle);
      await activate(form.getByRole('button', { name: 'Cancel' }));
      await form.waitFor({ state: 'hidden' });
      await addLink();
      assert.equal(await url.inputValue(), draftUrl, 'closing the form keeps the new Link address');
      assert.equal(await title.inputValue(), draftTitle, 'closing the form keeps the new Link title');
      // Escape on a button closes without saving. Inside the title it submits.
      await form.getByRole('button', { name: 'Cancel' }).press('Escape');
      await form.waitFor({ state: 'hidden' });
      await addLink();
      assert.equal(await url.inputValue(), draftUrl, 'Escape keeps the address');
      assert.equal(await title.inputValue(), draftTitle, 'Escape keeps the title');
      await activate(form.getByRole('button', { name: 'Cancel' }));
      assert.equal(await links.locator('[data-outcome-link="' + draftUrl + '"]').count(), 0);
      assert.deepEqual(info.errors, []);
      info.ok = true;
    } catch (error) {
      info.failure = String(error);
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
