// Run with OUT chromium|webkit [--previous-web=ABSOLUTE_DIR].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, ...fixtureArgs] = process.argv.slice(2);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(output, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];

try {
  for (const width of [1440, 390]) {
    const phone = width === 390;
    const press = control => phone ? control.tap() : control.click();
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/outside_agent_1226.py',
      '--topic-roster', ...fixtureArgs]);
    const { control, exit } = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width, height: 920 }, isMobile: phone, hasTouch: phone });
    const result = { engine, browser: browser.version(), width, errors: [] };
    results.push(result);
    try {
      const { origin } = await control({ method: 'ready' });
      const readerOrigin = await control({ method: 'reader_origin' });
      const { id: agent, name } = await control({ method: 'outside_invite', serial: 1 });
      const state = () => control({ method: 'roster_state', agent_id: agent });
      assert.deepEqual(await state(), { reader_manages: true, receiving: true });
      const openRoster = async address => {
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => result.errors.push(error.message));
        await page.goto(address + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        const roster = page.locator('.topic-agent-roster');
        if (!await roster.isVisible()) await press(page.locator('#topic-team-link'));
        const tile = roster.locator(`.topic-roster-here [data-roster-actor="${agent}"]:not([data-departing])`);
        const first = roster.locator('.topic-first-message');
        await tile.waitFor();
        await first.filter({ hasText: name }).waitFor();
        return { page, roster, tile, first, remove: tile.locator('.topic-roster-remove') };
      };
      const owner = await openRoster(origin);
      const manager = await openRoster(readerOrigin);
      await manager.roster.locator('[data-roster-actor=fixture-person] .topic-roster-remove').waitFor();
      result.managerRemoveVisible = await manager.remove.isVisible();

      if (!phone) await owner.tile.hover();
      await press(owner.remove);
      const undo = owner.page.locator('.topic-participation-undo');
      await undo.getByText(`Removed ${name} from this topic`).waitFor();
      await owner.tile.waitFor({ state: 'hidden' });
      assert.equal((await state()).receiving, null);
      await press(undo.getByRole('button', { name: 'Undo' }));
      await owner.tile.waitFor();
      assert.equal((await state()).receiving, true);
      result.inviterUndo = true;

      await control({ method: 'outside_revoke', agent_id: agent });
      assert.deepEqual(await state(), { reader_manages: true, receiving: false });
      for (const view of [owner, manager]) {
        await view.tile.waitFor();
        await view.tile.locator('.topic-roster-talk[hidden]').waitFor({ state: 'attached' });
      }
      result.revokedOfferVisible = await Promise.all([owner.first.isVisible(), manager.first.isVisible()]);

      await press(owner.roster.getByRole('button', { name: 'Add Local helper', exact: true }));
      await owner.roster.locator('.topic-roster-here [data-roster-actor=fixture-agent]').waitFor();
      await owner.first.filter({ hasText: 'Local helper' }).waitFor();
      result.mixedHint = await owner.first.locator('.first-message-hint').textContent();
      await press(owner.first);
      const addressing = owner.page.locator('#new-message-sheet[open] #inline-who-chip');
      await addressing.filter({ hasText: 'Local helper' }).waitFor();
      result.mixedRecipients = await addressing.textContent();
      assert.equal(result.managerRemoveVisible, false, 'a manager cannot undo removal of someone else’s outside agent');
      assert.deepEqual(result.revokedOfferVisible, [false, false], 'the only agent is no longer receiving');
      assert.match(result.mixedHint, /^to Local helper · /);
      assert.ok(!result.mixedRecipients.includes(name), 'the pencil excludes the nonreceiving agent');
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = error.stack;
    } finally {
      await context.close();
      child.stdin.end();
      await exit;
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
for (const result of results) console.log(result.width, result.failure || 'passed');
if (results.some(result => result.failure)) process.exitCode = 1;
