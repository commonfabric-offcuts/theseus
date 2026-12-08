import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
const roles = ['Intake', 'Build', 'Design', 'Audit', 'Operate'];
const details = [
  ['Intake', 'triage and filing'],
  ['Design', 'design and preview review'],
  ['Operate', 'the Mac, releases and seats'],
];
const guide = details.map(([name, words]) => `${name}: ${words}`).join(' · ');
await mkdir(output, { recursive: true });
const report = [];
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
try {
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width, height: 980 }, colorScheme: theme, hasTouch: width === 390,
    });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--role-catalog']);
    const fixture = fixtureControl(child);
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const press = locator => width === 390 ? locator.tap() : locator.click();
      const { origin } = await fixture.control({ method: 'ready' });
      await page.goto(origin + '/?team=w1');
      const card = page.locator('[data-team-actor="role-fixture"]');
      const setup = card.getByRole('button', { name: 'Setup for Role fixture', exact: true });
      const openEditor = async () => {
        await press(setup);
        await press(card.getByRole('button', { name: 'Edit role and prompt…', exact: true }));
      };
      await openEditor();
      const choices = page.getByRole('group', { name: 'Roles', exact: true });
      await choices.waitFor();
      assert.deepEqual(await choices.getByRole('button').allTextContents(), roles);
      const role = name => choices.getByRole('button', { name, exact: true });
      assert.equal(await role('Design').getAttribute('aria-pressed'), 'true');
      assert.equal(await role('Intake').getAttribute('aria-pressed'), 'true');
      assert.equal(await role('Operate').getAttribute('aria-pressed'), 'false');
      await page.getByText(guide, { exact: true }).waitFor();
      for (const [name, words] of details) {
        assert.equal(await role(name).getAttribute('title'), words);
      }
      await press(role('Operate'));
      await press(page.getByRole('button', { name: 'Save roles', exact: true }));
      await page.getByText('Roles saved.', { exact: true }).waitFor();
      await role('Operate').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, `${width}-${theme}-saved-roles.png`) });
      await page.reload();
      await openEditor();
      assert.equal(await role('Operate').getAttribute('aria-pressed'), 'true');
      await page.reload();
      await press(page.locator('.team-management-controls').getByRole('button', { name: 'Add agent', exact: true }));
      const inviteChoices = page.locator('.team-add-roles');
      assert.deepEqual(await inviteChoices.getByRole('button').allTextContents(), roles);
      await inviteChoices.getByText(guide, { exact: true }).waitFor();
      for (const [name, words] of details) {
        assert.equal(await inviteChoices.getByRole('button', { name, exact: true }).getAttribute('title'), words);
      }
      await inviteChoices.getByRole('button', { name: 'Operate', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, `${width}-${theme}-invite-roles.png`) });
      assert.deepEqual(errors, []);
      report.push({ width, theme, choices: roles, saved: ['Intake', 'Design', 'Operate'] });
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
