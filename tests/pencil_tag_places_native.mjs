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
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const build = pencilBuild(['pencil-search.mjs', 'search-excerpt.mjs']);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const act = async (operation_id, kind, target, args, expected = {}) => {
    const receipt = await api.command({ v: 1, instance_id: facts.instance_id, operation_id,
      kind, target, args, expected: { authority: { authority_id, authority_epoch }, ...expected } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async (operation_id, topic_id, body) => {
    const receipt = await control({ method: 'agent_message', operation_id, topic_id, sender: facts.actor,
      source: 'topic', body, divergence_reason: 'Independent synthetic garden dossier.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  await act('178-other-workspace', 'workspace.create', {}, { id: 'w-178-other', title: 'Another garden', team: [] });
  await control({ method: 'navigation_topics', topics: [
    { id: 't-178-other', workspace_id: 'w-178-other', title: 'Summer notes' },
  ] });
  const nearby = await post('178-local', 't1', 'Spring greenhouse orders');
  const distant = await post('178-distant', 't-178-other', 'Summer greenhouse orders');
  const discarded = await post('178-trash', 't1', 'Old greenhouse plans');
  for (const [i, id] of [nearby, distant].entries())
    await act('178-tag-' + i, 'stack.tag', { message_id: id }, { name: 'Seed orders', applied: true }, { tag_revision: 0 });
  await act('178-star', 'message.star', { message_id: nearby }, { starred: true }, { star_revision: 0 });
  await act('178-discard', 'stack.trash', { message_id: discarded }, { trashed: true }, { trash_revision: 0 });

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage(), calls = [], errors = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const body = request.postDataJSON();
        if (body?.name === 'search') calls.push(body.args);
      });
      await page.goto(facts.origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const served = await verifyPencilBuild(page, build);
      const activate = locator => phone ? locator.tap() : locator.click();
      await activate(page.locator('#new-message'));
      const sheet = page.locator('#new-message-sheet');
      await activate(sheet.getByRole('tab', { name: 'Search' }));
      const input = sheet.locator('#inline-search-query');
      const scope = sheet.locator('#inline-search-scope');
      const status = sheet.locator('#inline-search-status');
      const tags = sheet.getByRole('group', { name: 'Your tags in Isolated wiring', exact: true });
      const places = sheet.getByRole('group', { name: 'Places', exact: true });
      const choice = text => sheet.getByRole('option', { name: text, exact: true });
      const expectStatus = async message => {
        await status.filter({ hasText: message }).waitFor();
        assert.equal(await status.textContent(), message);
      };

      await input.fill('tag:');
      const suggested = tags.getByRole('option');
      await suggested.waitFor();
      assert.equal(await suggested.locator('small').textContent(), '1');
      assert.equal(await places.getByRole('option').count(), 3);
      assert.equal(await input.getAttribute('aria-activedescendant'), await suggested.getAttribute('id'));
      await page.screenshot({ path: join(out, label + '-suggestions.png'), animations: 'disabled' });

      await input.press('ArrowDown');
      assert.equal(await input.getAttribute('aria-activedescendant'), await choice('Starred').getAttribute('id'));
      await input.press('Enter');
      await sheet.getByRole('option').filter({ hasText: 'Spring greenhouse orders' }).waitFor();
      assert.equal(await input.inputValue(), 'tag:starred');
      assert.equal(await scope.textContent(), 'In Isolated wiring · Starred');

      await input.fill('tag:trash greenhouse');
      const trash = sheet.getByRole('group', { name: /^Trash/ });
      await trash.getByRole('option').filter({ hasText: 'Old greenhouse plans' }).waitFor();

      for (const [query, message] of [
        ['tag:archived', 'Nothing in Isolated wiring is archived.'],
        ['tag:archived fern', 'Nothing archived in Isolated wiring matches “fern”.'],
        ['tag:starred fern', 'Nothing starred in Isolated wiring matches “fern”.'],
        ['tag:trash fern', "Nothing in Isolated wiring's Trash matches “fern”."],
      ]) {
        await input.fill(query);
        await expectStatus(message);
      }
      await activate(choice('Search everywhere'));
      await expectStatus('Nothing in your Trash matches “fern”.');

      await input.fill('tag:');
      await suggested.waitFor();
      await input.press('Enter');
      assert.equal(await input.inputValue(), 'tag:"Seed orders"');
      await sheet.getByRole('option').filter({ hasText: 'Spring greenhouse orders' }).waitFor();
      assert.equal(await sheet.getByRole('option').filter({ hasText: 'Summer greenhouse orders' }).count(), 0);
      await input.press('ArrowUp');
      assert.equal(await input.getAttribute('aria-activedescendant'), await choice('Search everywhere').getAttribute('id'));
      await input.press('Enter');
      const summer = sheet.getByRole('option').filter({ hasText: 'Summer greenhouse orders' });
      await summer.waitFor();
      assert.match(await summer.textContent(), /Another garden.*Summer notes/);
      assert.equal(await scope.textContent(), 'Everywhere · tagged “Seed orders”');
      assert.equal(calls.at(-1).everywhere, true);
      await page.screenshot({ path: join(out, label + '-everywhere.png'), animations: 'disabled' });
      await input.fill('tag:');
      await suggested.waitFor();
      assert.equal(await scope.isVisible(), false);
      assert.equal(calls.at(-1).workspace_id, 'w1');
      assert.deepEqual(errors, []);
      report.cases.push({ label, served, searches: calls.length });
      console.log('PASS', label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
