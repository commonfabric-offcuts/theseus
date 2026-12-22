// Run the same driver from each checkout. Use --before for the unmodified control.
// Add --conversation when that header includes the outcome menu.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const surfaces = flags.includes('--conversation') ? ['conversation'] : ['topic', 'workspace'];
const build = pencilBuild(['aim.css', 'team-page.css', 'topic-state.mjs', 'outcome-title.mjs']);
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const longTitle = 'Orchard '.repeat(37) + 'plan';
assert.equal(longTitle.length, 300);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [], faults = [];
let browser;

// Measure the controls themselves. A one-line input can still be on a second row.
function geometry() {
  const box = selector => {
    const element = document.querySelector(selector);
    if (!element?.getClientRects().length) return null;
    const { left, right, top, height } = element.getBoundingClientRect();
    return { left, right, top, height, center: top + height / 2 };
  };
  const field = box('#topic-title-edit input'), menu = box('.title-row > .message-menu:not([hidden])');
  return { field, menu, count: box('#open-dossiers-count'), row: box('.title-row'),
    overflow: document.documentElement.scrollWidth - innerWidth,
    menuHit: document.elementFromPoint((menu.left + menu.right) / 2, menu.center)?.closest('button')?.id };
}

try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) for (const surface of surfaces) {
    const phone = width === 390, topic = surface === 'topic', conversation = surface === 'conversation';
    const key = [engine, width, look, surface].join('-');
    const workspace = key + '-w';
    if (topic) {
      await control({ method: 'agent_topic', operation_id: key, team: true, title: longTitle, body: 'Garden notes' });
    } else {
      const created = await api.command({ v: 1, instance_id, operation_id: key, kind: 'workspace.create', target: {},
        args: { id: workspace, title: longTitle, team: [agent], ...(conversation ? { coordinator: agent } : {}) },
        expected: { authority: { authority_id, authority_epoch } } });
      assert.equal(created.status, 'committed');
    }
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 920 },
      colorScheme: look === 'black' ? 'dark' : 'light', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => faults.push([key, error.message]));
    const title = page.locator('#topic-title'), count = page.locator('#open-dossiers-count');
    const field = page.locator('#topic-title-edit input');
    const menu = topic ? 'topic-menu' : 'outcome-menu';
    const press = locator => phone ? locator.tap() : locator.click();
    const capture = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
    const restored = async words => {
      await field.waitFor({ state: 'hidden' });
      await title.filter({ hasText: words }).waitFor();
      assert.equal(await title.textContent(), words);
      if (surface === 'workspace') assert.equal(await count.count(), 0);
      else await count.waitFor();
    };
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?' + surface + '=' + (topic ? key + '-t' : workspace));
      await page.locator('body[data-ready=true]').waitFor();
      if (!cases.length) await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      await restored(longTitle);
      const original = await count.allTextContents();
      const edits = [];
      for (const [action, words] of [['escape', longTitle], ['save', longTitle], ['save-again', 'Garden notes'], ['permission', longTitle]]) {
        await page.evaluate(() => scrollTo(0, 0));
        if (conversation) {
          await press(page.locator('#outcome-menu'));
          await press(page.locator('[role=menu] [data-menu-key=rename]'));
        } else if (phone) await title.tap();
        else { await title.hover(); await page.locator('#topic-title-rename').click(); }
        await field.waitFor();
        assert.equal(await field.inputValue(), words);
        assert.ok(await field.evaluate(node => document.activeElement === node));
        const layout = await page.evaluate(geometry);
        edits.push({ action, ...layout });
        if (action === 'escape') await capture('editing');
        const { menuHit, count: chip, field: input, menu: button, row } = layout;
        assert.equal(menuHit, menu, key);
        assert.equal(layout.overflow, 0, key);
        assert.ok(input.left >= 0 && input.right <= button.left && button.right <= width, key);
        if (before && surface !== 'workspace') {
          assert.ok(chip && chip.top + chip.height <= input.top, 'reproduce the stray count on the control');
        } else if (!before) {
          assert.equal(chip, null, key + ' count must leave the layout during rename');
          assert.ok(Math.abs(button.center - input.center) <= 1 && row.height <= input.height + 1, JSON.stringify(layout));
        }
        let expected = words;
        if (action === 'permission') {
          const result = await control({ method: 'outcome_change', operation_id: 'revoke-' + key, workspace_id: workspace,
            ...(topic ? { sender: agent, member: actor, present: false } : { sender: actor, owner: agent }) });
          assert.equal(result.status, 'committed');
          if (conversation) {
            // The Conversation refreshes workspace permissions when the menu opens.
            await press(page.locator('#outcome-menu'));
            const current = page.getByRole('menu', { name: 'This outcome', exact: true });
            await current.waitFor();
            assert.equal(await current.locator('[data-menu-key=rename]').count(), 0);
            await page.keyboard.press('Escape');
          }
        } else if (action === 'escape') await field.press('Escape');
        else {
          expected = action === 'save' ? 'Garden notes' : longTitle;
          await field.fill(expected);
          const receipt = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON()?.kind === (topic ? 'topic.update' : 'workspace.update'));
          await field.press('Enter');
          assert.equal((await (await receipt).json()).status, 'committed');
        }
        await restored(expected);
        assert.deepEqual(await count.allTextContents(), original);
        if (action === 'save') await capture('saved');
        if (action === 'permission') assert.ok(await page.locator('#topic-title-rename').isHidden());
      }
      cases.push({ key, original, edits });
      console.log('passed', key);
    } catch (error) {
      await capture('failure');
      console.error(key, JSON.stringify(await page.evaluate(geometry).catch(() => null)));
      throw error;
    } finally { await page.close(); }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(out, engine + '.json'), JSON.stringify({ build, before, cases, faults, status }, null, 2) + '\n');
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
