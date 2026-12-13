import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['pencil-search.mjs', 'sheet-dense.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init?.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const commit = async receipt => {
    const result = await receipt;
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  let serial = 0;
  const send = (kind, target, args, revision) => commit(api.command({ v: 1, instance_id: facts.instance_id,
    operation_id: 'tag-search-262-' + ++serial, kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, ...revision } }));
  const topic_id = 't1', source = 'topic', sender = 'person';
  const { message_id: dossier } = await commit(control({ method: 'agent_message', operation_id: 'field-outing',
    topic_id, source, sender, body: 'Violet survey itinerary', divergence_reason: 'Independent field survey.' }));
  await commit(control({ method: 'agent_page', operation_id: 'field-notebook', topic_id,
    item_id: 'survey-notebook', title: 'Trail notes', body: 'Violet plants along the ridge.' }));
  const { message_id: carrier } = await commit(control({ method: 'agent_message', operation_id: 'field-photos',
    topic_id, source, sender, body: 'Survey images from Friday', divergence_reason: 'Independent field photographs.',
    attachments: [{ name: 'Violet habitat.png', png: [64, 40] }] }));
  const saved = 'https://field-guide.test/species/violet';
  const { link } = await send('workspace.link_set', { workspace_id: 'w1' },
    { url: saved, title: 'Field guide', removed: false }, { link_revision: 0 });
  for (const target of [
    { message_id: dossier }, { page_id: 'survey-notebook', topic_id },
    { media_id: 'field-photos-media-0', topic_id }, { workspace_id: 'w1', link_seq: link.seq },
  ]) await send('stack.tag', target, { name: 'Field kit', applied: true }, { tag_revision: 0 });

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === facts.origin ? route.continue() : route.abort());
    const page = await context.newPage(), run = { label, errors: [] };
    report.cases.push(run);
    page.on('pageerror', error => run.errors.push(error.message));
    try {
      page.setDefaultTimeout(10000);
      await page.goto(facts.origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      run.served = await verifyPencilBuild(page, build);
      const activate = target => phone ? target.tap() : target.click();
      const sheet = page.locator('#new-message-sheet');
      const open = async () => {
        await activate(page.locator('#new-message'));
        await activate(sheet.getByRole('tab', { name: 'Search' }));
        await activate(sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }));
      };
      await open();
      const query = sheet.getByRole('combobox', { name: 'Search this outcome' });
      const search = 'tag:"Field kit" violet';
      await query.fill(search);
      const labels = ['Dossiers 1', 'Notebook pages 1', 'Files 1', 'Links 1'];
      const groups = labels.map(name => sheet.getByRole('group', { name, exact: true }));
      for (const [index, match] of ['Violet survey itinerary', 'Trail notes', 'Violet habitat.png', 'Field guide'].entries()) {
        const row = groups[index].getByRole('option');
        await row.filter({ hasText: match }).waitFor({ state: 'attached' });
        assert.equal(await row.count(), 1);
      }
      assert.deepEqual(await sheet.getByRole('heading', { level: 3 }).allTextContents(), labels);
      assert.equal(await groups[1].locator('mark').textContent(), 'Violet');
      assert.equal(await groups[3].getByText('field-guide.test').count(), 1);
      await page.screenshot({ path: join(out, label + '-search.png'), animations: 'disabled' });

      // Capture the existing tab opener so a real gesture verifies the target without leaving the fixture.
      await page.evaluate(() => { window.open = url => { window.fixtureLinkOpened = url; }; });
      await activate(groups[3].getByRole('option'));
      await page.waitForFunction(url => window.fixtureLinkOpened === url, saved);
      await open();
      await query.fill(search);
      await activate(groups[2].getByRole('option'));
      await page.locator('[data-id="' + carrier + '"]:focus').waitFor();
      assert.deepEqual(run.errors, []);
      run.ok = true;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ ...report, fixture: stopped }, null, 2) + '\n');
}
