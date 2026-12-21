// Run the candidate driver from each checkout. Pass --control on the base.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const control = process.argv.includes('--control');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['team-page.mjs', 'team-page.css', 'team-inline-setup.js', 'team-agent-editor.mjs']);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { head, engine, control, version: browser.version(), errors: [], runs: [] };
try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const child = spawn('/usr/bin/python3', ['-IB',
      fileURLToPath(new URL('./fixtures/team_cited_prompt_1494.py', import.meta.url))]);
    const fixture = fixtureControl(child);
    const run = { width, look, writes: [], frames: [] };
    report.runs.push(run);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
      hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => report.errors.push([width, look, error.message]));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') {
        const { kind, target, expected } = request.postDataJSON();
        if (/^agent_(roles|prompt)/.test(kind)) run.writes.push({ kind, target, expected });
      }
    });
    try {
      const ready = await fixture.control({ method: 'ready' });
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(ready.owner + '/?team=w1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      run.served = await verifyPencilBuild(page, build);
      const card = page.locator(`[data-team-actor="${ready.agent}"]`);
      const setup = card.locator('.team-inline-setup');
      const prompt = setup.locator('textarea');
      const versions = setup.locator('details.team-editor-section');
      const history = versions.locator('.team-editor-history');
      const comparison = versions.locator('.team-prompt-compare');
      const button = name => setup.getByRole('button', { name, exact: true });
      const frame = async (node, name) => {
        const file = `${engine}-${width}-${look}-${name}.png`;
        await node.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await page.screenshot({ path: `${out}/${file}`, animations: 'disabled' });
        run.frames.push(file);
        assert.ok(await setup.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'setup fits the card');
      };
      // On the control only the owner can save the equivalent second version.
      if (control) await fixture.control({ method: 'edit', control });
      await card.getByRole('button', { name: /^Setup for / }).press('Enter');
      await prompt.waitFor();
      if (!control) assert.equal(await prompt.inputValue(), 'Check the release notes.');
      await versions.locator('summary').first().click();
      await history.getByText(/v1 · Morgan/).waitFor();
      if (!control) {
        const edit = await fixture.control({ method: 'edit', control });
        run.message = edit.word;
        await history.getByText(/v2 · Alex/).waitFor();
        const link = history.getByRole('link', { name: 'Morgan’s message for v2' });
        assert.equal(await link.getAttribute('href'), '?topic=t1&message=' + edit.word);
      }
      assert.equal(await prompt.inputValue(), 'Check every date and link.');
      await frame(history, 'history');
      await versions.getByRole('link', { name: 'Compare v1 with the saved prompt' }).click();
      await comparison.getByText('Check every date and link.', { exact: true }).waitFor();
      await comparison.getByText('Check the release notes.', { exact: true }).waitFor();
      await frame(comparison, 'compare');
      if (control) {
        assert.equal(await button('Restore prompt v1').count(), 0);
        continue;
      }
      await comparison.getByText(/v2 · Alex/).waitFor();
      assert.equal(await comparison.getByRole('link', { name: 'Morgan’s message for v2' }).getAttribute('href'),
        '?topic=t1&message=' + run.message);
      await button('Restore prompt v1').click();
      await button('Save as v3').waitFor();
      assert.equal(await prompt.inputValue(), 'Check the release notes.');
      assert.equal(run.writes.length, 0);
      await frame(prompt, 'draft');
      const [source] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 12000 }),
        history.getByRole('link', { name: 'Morgan’s message for v2' }).click(),
      ]);
      try {
        await source.getByText('Please update the Copy editor prompt to check every date and link.',
          { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 12000 });
        assert.equal(await source.evaluate(() => window.opener), null);
      } finally { await source.close(); }
      assert.equal(await prompt.inputValue(), 'Check the release notes.');
      assert.equal(run.writes.length, 0);
      await button('Save as v3').click();
      await history.getByText(/v3 · Morgan/).waitFor();
      await frame(history, 'restored');
      run.actions = await history.locator('.team-history-actions').evaluateAll(groups => groups.map(group => {
        const [compare, restore] = group.children;
        const style = node => {
          const s = getComputedStyle(node);
          return [s.color, s.textDecorationLine, s.textUnderlineOffset];
        };
        const rect = node => node.getBoundingClientRect();
        const label = document.createRange();
        label.selectNodeContents(group.previousElementSibling.firstChild);
        const start = label.getClientRects()[0];
        const center = r => r.top + r.height / 2;
        return { compare: style(compare), restore: style(restore),
          aligned: Math.abs(center(rect(compare)) - center(rect(restore))) < 2,
          besideVersion: Math.abs(center(start) - center(rect(compare))) < 4,
          tapHeight: Math.min(rect(compare).height, rect(restore).height) };
      }));
      assert.equal(run.actions.length, 2);
      for (const action of run.actions) {
        assert.deepEqual(action.restore, action.compare);
        assert.equal(action.restore[1], 'underline');
        assert.ok(action.aligned && action.besideVersion && action.tapHeight >= 44, JSON.stringify(action));
      }
      run.versions = await fixture.control({ method: 'state' });
      assert.deepEqual(run.versions.map(row => [row.version, row.editor_id, row.body]), [
        [3, 'owner', 'Check the release notes.'], [2, 'agent-b', 'Check every date and link.'],
        [1, 'owner', 'Check the release notes.']]);
      assert.equal(run.versions[1].because_message_id, run.message);
      assert.equal(run.writes.length, 1);
      assert.equal(run.writes[0].expected.prompt_revision, 2);
      await button('Restore prompt v2').click();
      await button('Save as v4').click();
      await history.getByText(/v4 · Morgan/).waitFor();
      run.repeated = await fixture.control({ method: 'state' });
      assert.deepEqual(run.repeated.slice(1), run.versions);
      assert.equal(run.repeated[0].body, run.versions[1].body);
      assert.equal(run.repeated[0].because_message_id, undefined);
      assert.deepEqual(run.writes.map(write => write.expected.prompt_revision), [2, 3]);
    } catch (error) {
      await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
      console.error(fixture.errors(), run.writes, report.errors);
      throw error;
    } finally {
      await page.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally { await browser.close(); }
assert.deepEqual(report.errors, []);
await writeFile(`${out}/result.json`, JSON.stringify(report, null, 2) + '\n');
