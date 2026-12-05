import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const other = 'fixture-other-person';
  const member = await control({ method: 'outcome_change', operation_id: 'tag-other-reader', sender: actor,
    workspace_id: 'w1', member: other, present: true });
  assert.equal(member.status, 'committed', JSON.stringify(member));
  for (const item of ['tag-desktop-notebook', 'tag-phone-notebook']) {
    const receipt = await control({ method: 'agent_page', operation_id: 'create-' + item, topic_id: 't1',
      item_id: item, title: 'Field notes', body: 'Morning observations and reference material.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();

  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const item = phone ? 'tag-phone-notebook' : 'tag-desktop-notebook';
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    const current = { width, colorScheme, errors: [] };
    report.cases.push(current);
    try {
      page.setDefaultTimeout(8500);
      page.on('pageerror', error => current.errors.push(error.stack ?? error.message));
      const activate = element => phone ? element.tap() : element.click();
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await activate(page.locator('#things-open'));
      const section = page.locator('#things details[data-key=notebook]');
      const row = section.locator('[data-page-id="' + item + '"]');
      await section.waitFor();
      if (await section.getAttribute('open') === null) await activate(section.locator('.things-disclosure'));
      await row.waitFor();
      await row.click({ button: 'right' });
      const picker = page.locator('.dossier-tag-picker');
      const tagChoice = page.getByRole('menuitem', { name: 'Tags…', exact: true });
      await tagChoice.waitFor();
      assert.equal(await page.getByRole('group', { name: 'Marks', exact: true }).count(), 1);
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.notebookAction), 'text');
      await activate(tagChoice);
      await picker.waitFor();
      assert.equal(await page.locator('#notebook-sheet-dialog[open]').count(), 0);
      assert.ok((await picker.textContent()).includes('Field notes'));
      const input = picker.getByRole('textbox', { name: 'Find or add a tag' });
      for (const name of ['Fieldwork', 'Reference', 'Weekend']) {
        await input.fill(name);
        await picker.getByRole('button', { name: phone ? name : 'Add “' + name + '”', exact: true }).click();
        await picker.getByRole('button', { name, exact: true }).and(page.locator('[aria-pressed=true]')).waitFor();
      }
      await page.waitForFunction(() => document.activeElement?.closest('.dossier-tag-picker'));
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'detached' });
      await row.locator('.rail-notebook-tag-more').waitFor();
      assert.equal(await row.locator('.rail-notebook-tag-more').textContent(), '+1');
      assert.deepEqual(await row.locator('.rail-notebook-tag').allTextContents(), ['Fieldwork', 'Reference']);
      assert.equal(await row.locator('.rail-notebook-tags').getAttribute('title'), 'Fieldwork, Reference, Weekend');
      await page.waitForFunction(id => document.activeElement?.dataset.pageId === id, item);
      await page.screenshot({ path: join(output, label + '-notebook-tags.png'), animations: 'disabled' });
      await page.keyboard.press('Alt+t');
      await picker.waitFor();
      assert.equal(await picker.getByRole('button', { name: 'Reference', exact: true }).getAttribute('aria-pressed'), 'true');
      await page.screenshot({ path: join(output, label + '-notebook-picker.png'), animations: 'disabled' });
      const reference = picker.getByRole('button', { name: 'Reference', exact: true });
      await activate(reference);
      await picker.getByRole('button', { name: 'Reference', exact: true }).and(page.locator('[aria-pressed=false]')).waitFor();
      await row.locator('.rail-notebook-tag', { hasText: 'Weekend' }).waitFor();
      await activate(reference);
      await picker.getByRole('button', { name: 'Reference', exact: true }).and(page.locator('[aria-pressed=true]')).waitFor();
      await row.locator('.rail-notebook-tag', { hasText: 'Reference' }).waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(id => document.activeElement?.dataset.pageId === id, item);
      const args = { owner_scope: { kind: 'topic', id: 't1' } };
      const person = await control({ method: 'agent_view', actor, name: 'memory_items', args });
      const otherPerson = await control({ method: 'agent_view', actor: other, name: 'memory_items', args });
      const agent = await control({ method: 'agent_view', name: 'memory_items', args });
      assert.equal(person.items.find(row => row.id === item).tags.length, 3);
      assert.deepEqual(otherPerson.items.find(row => row.id === item).tags, []);
      assert.equal(Object.hasOwn(agent.items.find(row => row.id === item), 'tags'), false);
      if (!phone) {
        await page.keyboard.press('Alt+t');
        await picker.waitFor();
        await page.setViewportSize({ width: 980, height: 860 });
        await picker.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.id === 'things-open');
      }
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
