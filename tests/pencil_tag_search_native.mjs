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
const types = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['pencil-search.mjs', 'sheet-dense.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority } = await api.bootstrap();
  const topic = 't1';
  const post = async (operation_id, body) => {
    const receipt = await control({ method: 'agent_message', operation_id, topic_id: topic, sender: facts.actor, source: 'topic',
      body, divergence_reason: 'Independent synthetic garden dossier.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const tagged = await post('177-tagged', 'Spring greenhouse orders');
  const taggedToo = await post('177-tagged-too', 'Sow sweet peas');
  await post('177-untagged', 'Autumn greenhouse orders');
  await post('192-word-match', 'Seed orders arrived');
  for (const [index, id] of [tagged, taggedToo].entries()) {
    const receipt = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: '177-tag-' + index,
      kind: 'stack.tag', target: { message_id: id }, args: { name: 'Seed orders', applied: true },
      expected: { authority: { authority_id: authority.authority_id, authority_epoch: authority.authority_epoch }, tag_revision: 0 } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }

  browser = await types[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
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
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const served = await verifyPencilBuild(page, build);
      const activate = locator => phone ? locator.tap() : locator.click();
      await activate(page.locator('#new-message'));
      const sheet = page.locator('#new-message-sheet');
      await activate(sheet.getByRole('tab', { name: 'Search' }));
      const input = sheet.locator('#inline-search-query');
      const status = sheet.locator('#inline-search-status');
      const scopeLine = sheet.locator('#inline-search-scope');
      const options = sheet.getByRole('group', { name: /^Dossiers/ }).getByRole('option');
      await input.fill('tag:fern');
      await status.filter({ hasText: 'Nothing in Isolated wiring is tagged “fern”.' }).waitFor();
      assert.equal(await options.count(), 0);
      await page.screenshot({ path: join(out, label + '-unused.png'), animations: 'disabled' });

      await input.fill('tag:"Seed orders" fern');
      await status.filter({ hasText: 'Nothing tagged “Seed orders” in Isolated wiring matches “fern”.' }).waitFor();
      assert.equal(await options.count(), 0);
      await page.screenshot({ path: join(out, label + '-empty.png'), animations: 'disabled' });

      await input.fill('tag:"Seed orders" greenhouse');
      const result = options.filter({ hasText: 'Spring greenhouse orders' });
      await result.waitFor();
      assert.equal(await scopeLine.textContent(), 'In Isolated wiring · tagged “Seed orders” · matching “greenhouse”');
      assert.equal(await scopeLine.isVisible(), true);
      assert.equal(await options.count(), 1);
      assert.equal(await options.filter({ hasText: 'Autumn greenhouse orders' }).count(), 0);
      assert.equal(await result.locator('mark', { hasText: 'greenhouse' }).count(), 1);
      assert.deepEqual(calls.map(call => [call.query, call.workspace_id]), [
        ['tag:fern', 'w1'],
        ['tag:"Seed orders" fern', 'w1'],
        ['tag:"Seed orders" greenhouse', 'w1'],
      ]);
      await page.screenshot({ path: join(out, label + '-result.png'), animations: 'disabled' });
      await input.fill('seed or');
      const suggestion = sheet.getByRole('option', { name: 'tag: Seed orders · 2', exact: true });
      const wordMatch = options.filter({ hasText: 'Seed orders arrived' });
      await suggestion.waitFor();
      await wordMatch.waitFor();
      assert.equal(await options.count(), 1);
      assert.equal(await suggestion.getAttribute('data-index'), '0');
      assert.equal(await input.getAttribute('aria-activedescendant'), await wordMatch.getAttribute('id'));
      assert.equal(await suggestion.locator('[data-glyph="tag"][aria-hidden="true"]').count(), 1);
      assert.equal(await suggestion.locator('span').textContent(), 'tag: Seed orders');
      assert.equal((await suggestion.locator('small').textContent()).trim(), '· 2');
      const chip = await suggestion.evaluate(node => {
        const { width, height } = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return { width, height, rem, listWidth: node.parentElement.clientWidth,
          border: style.borderTopWidth, radius: parseFloat(style.borderTopLeftRadius),
          inset: parseFloat(style.paddingTop), inlineInset: parseFloat(style.paddingLeft),
          muted: getComputedStyle(node.querySelector('small')).color !== getComputedStyle(node.querySelector('span')).color };
      });
      assert.equal(chip.border, '1px');
      assert.equal(chip.radius, chip.rem * 0.5);
      assert.equal(chip.inset, chip.rem * 0.25);
      assert.ok(Math.abs(chip.inlineInset - chip.rem * 0.65) < 0.02);
      assert.ok(chip.muted && chip.width < chip.listWidth);
      if (phone) assert.ok(chip.height >= 44);
      await page.screenshot({ path: join(out, label + '-word-suggestion.png'), animations: 'disabled' });
      if (phone) await suggestion.tap();
      else {
        await input.press('Tab');
        assert.equal(await suggestion.evaluate(node => node === document.activeElement), true);
        assert.equal(await suggestion.getAttribute('aria-selected'), 'true');
        assert.equal(await suggestion.evaluate(node => getComputedStyle(node).outlineWidth), '2px');
        await page.keyboard.press('Enter');
      }
      assert.equal(await input.inputValue(), 'tag:"Seed orders"');
      const peas = options.filter({ hasText: 'Sow sweet peas' });
      await peas.waitFor();
      await result.waitFor();
      assert.equal(await options.count(), 2);
      assert.equal(await result.locator('mark').count(), 0);
      assert.equal(await peas.locator('mark').count(), 0);
      assert.equal(await input.getAttribute('aria-activedescendant'), await peas.getAttribute('id'));
      await input.press('ArrowDown');
      assert.equal(await input.getAttribute('aria-activedescendant'), await result.getAttribute('id'));
      await input.press('Enter');
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, tagged);
      assert.deepEqual(errors, []);
      report.cases.push({ label, served, searches: calls.length, chip });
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
