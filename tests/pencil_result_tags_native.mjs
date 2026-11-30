import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['pencil-search.mjs', 'sheet-dense.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  let sequence = 0;
  const commit = async (kind, message_id, args, expected) => {
    const result = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: 'result-tag-' + ++sequence,
      kind, target: { message_id }, args, expected: { authority, ...expected } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  };
  const topic = 't1';
  const post = async (title, body, tags = []) => {
    const result = await control({ method: 'agent_message', operation_id: 'search-result-' + ++sequence, topic_id: topic,
      sender: facts.actor, source: 'topic', body, divergence_reason: 'Independent fixture dossier.' });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    const id = result.result.message_id;
    await commit('stack.name', id, { name: title }, { name_revision: 0 });
    for (const name of tags) await commit('stack.tag', id, { name, applied: true }, { tag_revision: 0 });
    return id;
  };
  const inspection = await post('Greenhouse inspection', 'The greenhouse glass is ready for inspection.',
    ['Summer', 'Inspection', 'Glass panes']);
  await post('Greenhouse supply check', 'The greenhouse supplies need a count.', ['Planning']);
  await post('Greenhouse schedule', 'The greenhouse visit is on Friday.');

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage(), pageErrors = [], searches = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const body = request.postDataJSON();
        if (body?.name === 'search') searches.push(body.args.query);
      });
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const served = await verifyPencilBuild(page, build);
      const activate = locator => phone ? locator.tap() : locator.click();
      await activate(page.locator('#new-message'));
      const sheet = page.locator('#new-message-sheet');
      await activate(sheet.getByRole('tab', { name: 'Search' }));
      const input = sheet.locator('#inline-search-query');
      await input.fill('greenhouse');
      const options = sheet.getByRole('group', { name: /^Dossiers/ }).getByRole('option');
      const result = title => options.filter({ has: page.locator('strong', { hasText: title }) });
      const tagged = result('Greenhouse inspection');
      await tagged.waitFor();
      assert.equal(await options.count(), 3);
      const line = tagged.locator('.pencil-search-tagged-title');
      const tags = line.locator('.pencil-search-tags');
      assert.equal(await line.locator('strong').textContent(), 'Greenhouse inspection');
      assert.equal(await tags.locator('svg[data-glyph=tag][aria-hidden=true]').count(), 1);
      assert.equal(await tags.locator('span').first().textContent(), 'Glass panes, Inspection');
      assert.equal(await tags.locator('[aria-label="1 more tag"]').textContent(), '+1');
      assert.equal(await result('Greenhouse supply check').locator('.pencil-search-tags span').textContent(), 'Planning');
      assert.equal(await result('Greenhouse schedule').locator('.pencil-search-tags').count(), 0);
      const geometry = await line.evaluate(row => {
        const [title, tags] = row.children;
        return { title: title.getBoundingClientRect().right, tags: tags.getBoundingClientRect().left,
          tagEnd: tags.getBoundingClientRect().right, rowEnd: row.getBoundingClientRect().right,
          color: getComputedStyle(tags).color, ink: getComputedStyle(title).color };
      });
      assert.ok(geometry.tags >= geometry.title && geometry.tagEnd <= geometry.rowEnd + 1, JSON.stringify(geometry));
      assert.notEqual(geometry.color, geometry.ink);
      assert.deepEqual(searches, ['greenhouse']);
      if (!phone) await page.mouse.move(0, 0);
      await page.screenshot({ path: join(output, label + '-search-tags.png') });
      await activate(tagged);
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, inspection);
      assert.deepEqual(pageErrors, []);
      report.cases.push({ width, colorScheme, served, geometry });
    } finally {
      await context.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixture: await exit, errors: errors() };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
