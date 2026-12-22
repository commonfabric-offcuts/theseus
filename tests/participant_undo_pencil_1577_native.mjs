// Run from the candidate or, with --before, the clean control checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['people.mjs', 'topic-agent-roster.mjs', 'toast-tray.mjs', 'inline-composer.mjs']);
await mkdir(out, { recursive: true });
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730', '--topic-agent-tiles']);
const { control, exit, errors } = fixtureControl(child);
const results = [];

async function check(origin, width, look) {
  const phone = width === 390, label = width + '-' + look;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(8000);
  const result = { label, errors: [], actions: [] };
  results.push(result);
  page.on('pageerror', error => result.errors.push(error.message));
  const press = target => phone ? target.tap() : target.click();
  const capture = name => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
  const roster = page.locator('.topic-agent-roster');
  const relay = '[data-roster-actor=relay]:not([data-departing])';
  const here = roster.locator('.topic-roster-here ' + relay);
  const team = roster.locator('.topic-roster-team ' + relay);
  const agents = page.locator('#topic-team-link');
  const openRoster = async () => {
    if (!await roster.isVisible()) await press(agents);
    await roster.getByRole('heading', { name: 'Agents and people' }).waitFor();
    const collapsed = roster.locator('.topic-roster-toggle[aria-expanded=false]');
    if (await collapsed.count()) await press(collapsed);
  };
  const notice = page.locator('.topic-participation-undo');
  const undo = notice.getByRole('button', { name: 'Undo' });
  const pencil = page.locator('#new-message-sheet[open]');
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    await openRoster();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    for (const added of [true, false]) {
      const action = added ? 'Added' : 'Removed';
      const source = added ? team : here, destination = added ? here : team;
      const change = async () => {
        const button = added ? source.locator('.topic-pin-open') : source.getByRole('button', { name: 'Remove Relay from topic' });
        await button.press('Enter');
        await destination.waitFor();
        await undo.waitFor();
        assert.ok((await notice.innerText()).startsWith(action + ' Relay'));
      };
      await change();
      await press(undo);
      await source.waitFor();
      await notice.waitFor({ state: 'detached' });
      await change();
      await capture(action + '-undo');
      assert.ok(await undo.isVisible());
      if (added) {
        const balloon = roster.locator('[data-roster-actor=agent-a] .topic-roster-talk');
        if (!phone) await balloon.locator('..').hover();
        await press(balloon);
      } else {
        const note = page.locator('#phone-note');
        await press(await note.isVisible() ? note : page.locator('#new-message'));
      }
      await pencil.waitFor();
      const count = await notice.count();
      result.actions.push({ action, count });
      await capture(action + '-open');
      if (!before) assert.equal(count, 0);
      await page.keyboard.press('Escape');
      await pencil.waitFor({ state: 'detached' });
      if (!before) assert.equal(await notice.count(), 0);
      await openRoster();
      await destination.waitFor();
    }
    assert.deepEqual(result.errors, []);
    console.log(label, JSON.stringify(result.actions));
  } finally { await page.close(); }
}

try {
  const { origin } = await control({ method: 'ready' });
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) await check(origin, width, look);
} finally {
  await browser.close();
  child.stdin.end();
  await writeFile(join(out, 'result.json'), JSON.stringify({ engine, before, results }, null, 2));
  assert.equal((await exit).code, 0, errors());
}
