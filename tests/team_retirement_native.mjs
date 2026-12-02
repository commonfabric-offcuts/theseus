import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, {recursive: true});
const browser = await chromium.launch({executablePath: process.env.AIM_CHROME, headless: true});
const evidence = [];
try {
  for (const [width, height, colorScheme] of [[1280, 900, 'light'], [390, 844, 'dark']]) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/retirement_page.py']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({viewport: {width, height}, colorScheme, hasTouch: width === 390,
      isMobile: width === 390, locale: 'en-US', reducedMotion: 'reduce'});
    try {
      const {origin} = await fixture.control({method: 'ready'});
      const page = await context.newPage();
      if (width === 390) await page.addInitScript(() => {
        const now = Date.now;
        Date.now = () => now() + 120000;
      });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/?team=w1');
      await page.locator('body[data-ready=true]').waitFor();
      const activate = locator => width === 390 ? locator.tap() : locator.click();
      await activate(page.getByRole('button', {name: 'More for Review Lead'}));
      await activate(page.getByRole('button', {name: 'Retire Review Lead', exact: true}));
      const sheet = page.locator('.team-management-sheet');
      await sheet.getByRole('group', {name: 'Its 1 waiting message'}).waitFor();
      await sheet.getByText('1 request or answer closes either way.').waitFor();
      await sheet.locator('footer').getByRole('button', {name: 'Retire Review Lead'}).waitFor();
      await sheet.getByRole('radio', { name: 'Hand it to' }).waitFor();
      await sheet.getByRole('radio', { name: 'Close it' }).waitFor();
      const picker = sheet.getByLabel('Successor');
      await picker.selectOption('agent-b');
      assert.ok((await picker.boundingBox()).height <= 56, 'The successor picker keeps its normal control height');
      await page.screenshot({path: join(output, `retire-${width}-${colorScheme}.png`)});
      await activate(sheet.getByRole('button', {name: 'Retire Review Lead'}));
      await page.getByText('Review Lead retired.', {exact: false}).waitFor();
      assert.equal((await fixture.control({method: 'actors'})).find(row => row[0] === 'review-lead')[2], 0);
      await activate(page.getByRole('button', {name: 'Undo', exact: true}));
      await page.getByText('Review Lead restored.').waitFor();
      await page.locator('.team-grid').getByRole('heading', {name: 'Review Lead', exact: true}).waitFor();
      assert.equal((await fixture.control({method: 'actors'})).find(row => row[0] === 'review-lead')[2], 1);

      await activate(page.getByRole('button', {name: 'Retired', exact: true}));
      await page.locator('.team-grid').getByRole('heading', {name: 'Scribe (retired)', exact: true}).waitFor();
      await page.getByText('Retired Nov 24 · its 1 waiting message went to Release helper · its name is free', {exact: true}).waitFor();
      await page.screenshot({path: join(output, `retired-${width}-${colorScheme}.png`)});
      await activate(page.getByRole('button', {name: 'Add agent', exact: true}));
      await sheet.getByLabel('Name', {exact: true}).fill('Scribe');
      await activate(sheet.getByRole('button', {name: 'Build', exact: true}));
      assert.equal(await sheet.getByRole('button', {name: 'Build', exact: true}).getAttribute('aria-pressed'), 'true');
      assert.match(await sheet.getByLabel('Where it runs').textContent(), /On Tony's Mac, in Codex/);
      assert.match(await sheet.getByLabel('Where it runs').textContent(), /Hosted here, on Codex · \d of 8 hosted seats in use/);
      await sheet.getByLabel('Prompt', {exact: true}).fill('Check the release notes and record the result.');
      await sheet.getByText('Scribe belonged to an agent retired Nov 24. This makes a new one with that name.').waitFor();
      await page.screenshot({path: join(output, `add-${width}-${colorScheme}.png`)});
      await activate(sheet.locator('footer').getByRole('button', {name: 'Add Scribe', exact: true}));
      const setup = sheet.getByRole('textbox', {name: 'Agent setup prompt'});
      await setup.waitFor();
      assert.match(await setup.inputValue(), /Check the release notes and record the result/);
      const records = await fixture.control({method: 'actors'});
      assert.deepEqual(records.filter(row => row[1] === 'Scribe'), [['scribe', 'Scribe', 0], ['scribe-2', 'Scribe', 1]]);
      await page.getByText('Retired Nov 24 · its 1 waiting message went to Release helper', {exact: true}).waitFor({state: 'attached'});
      assert.deepEqual(errors, []);
      evidence.push({width, colorScheme, retired: true, undo: true, reused: 'scribe-2', errors});
    } finally {
      await context.close();
      child.stdin.end();
      const exited = await fixture.exit;
      assert.equal(exited.code, 0, fixture.errors());
    }
  }
  await writeFile(join(output, 'result.json'), JSON.stringify(evidence, null, 2) + '\n');
} finally {
  await browser.close();
}
