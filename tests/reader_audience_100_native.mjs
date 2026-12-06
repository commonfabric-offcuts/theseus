import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [evidence, phase] = process.argv.slice(2);
const baseline = phase === 'before';
const checkSaveFit = phase === 'recipient-fit';
const actorName = 'Research and Editorial Coordination Assistant';
const body = 'Can you review the next edition of the field guide?';
const draft = 'I’ll review the next edition and send notes.';
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [];
let browser, browserClosed = false;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: agent, name: actorName });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const width of [390, 1280]) {
    for (const colorScheme of ['light', 'dark']) {
      const source = await control({ method: 'agent_message', operation_id: `reader-audience-${width}-${colorScheme}`,
        sender: agent, body, whole_topic: true,
        post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'Independent fixture subject' } });
      const touch = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: touch, hasTouch: touch, colorScheme });
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      let releaseSave;
      if (checkSaveFit) {
        if (colorScheme === 'light') await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
        const saveGate = new Promise(resolve => { releaseSave = resolve; });
        await page.route('**/api/command', async route => {
          if (route.request().postDataJSON()?.kind === 'draft.save') await saveGate;
          await route.continue();
        });
      }
      await page.goto(origin + '/?topic=t1&message=' + source.result.message_id);
      await page.locator('#reader[open] #source-body', { hasText: body }).waitFor({ timeout: 10000 });
      if (checkSaveFit) {
        assert.equal(await page.locator('html').getAttribute('data-look'), colorScheme === 'light' ? 'paper' : null);
      }
      const field = page.locator('#writing-body');
      if (touch) await field.tap(); else await field.click();
      await page.keyboard.insertText(draft);
      assert.equal(await field.inputValue(), draft);
      await page.locator('#reader-composer[data-compose=writing]').waitFor();
      if (checkSaveFit) {
        try {
          const pending = page.locator('#save-state[data-save=saving]', { hasText: 'Saved on this device' });
          await pending.waitFor();
          await page.waitForFunction(() => document.querySelector('#save-state')?.getAnimations()
            .every(animation => animation.effect.getTiming().iterations === Infinity || animation.playState === 'finished'));
          const save = await pending.evaluate(el => {
            const style = getComputedStyle(el);
            const bounds = el.getBoundingClientRect();
            const row = el.closest('.compose-head').getBoundingClientRect();
            return { display: style.display, overflow: style.textOverflow, text: el.textContent,
              clipped: el.scrollWidth > el.clientWidth, fitsRow: bounds.right <= row.right + 1 };
          });
          await page.locator('#reader-composer').screenshot({ path: join(evidence, width + '-' + colorScheme + '-pending.png') });
          observations.push({ viewport: width, colorScheme, save });
          assert.equal(save.display, 'block', 'A plain text box paints the ellipsis on device-save text');
          assert.equal(save.overflow, 'ellipsis');
          assert.ok(save.fitsRow, 'The save status stays inside the recipient row');
        } finally {
          releaseSave();
        }
      }
      await page.locator('#save-state[data-save=saved]').waitFor({ state: 'attached', timeout: 10000 });
      const chip = page.locator('#who-chip');
      assert.equal((await chip.textContent()).trim(), 'Ask ' + actorName + ' · everyone here');
      await page.getByRole('button', { name: 'Ask ' + actorName + ' · everyone here', exact: true }).waitFor();
      const measured = await chip.evaluate(el => {
        const name = el.querySelector('.who-chip-name');
        const suffix = el.querySelector('.who-chip-audience');
        const range = new Range();
        if (suffix) range.selectNodeContents(suffix);
        else {
          range.setStart(el.firstChild, el.textContent.lastIndexOf(' · '));
          range.setEndAfter(el.firstChild);
        }
        const edge = el.getBoundingClientRect();
        const hint = document.querySelector('#writing-to');
        return {
          hintVisible: Boolean(hint.getClientRects().length),
          suffixFits: range.getBoundingClientRect().right <= edge.right,
          width: edge.width, height: edge.height,
          nameEllipsis: Boolean(name && getComputedStyle(name).textOverflow === 'ellipsis' && name.scrollWidth > name.clientWidth),
          label: el.textContent,
        };
      });
      await page.screenshot({ path: join(evidence, width + '-' + colorScheme + '.png'), animations: 'disabled' });
      if (!touch) {
        await chip.screenshot({ path: join(evidence, width + '-' + colorScheme + '-chip.png'), animations: 'disabled' });
      }
      observations.push({ viewport: width, colorScheme, ...measured });
      if (touch) {
        assert.equal(measured.hintVisible, baseline, 'The duplicate hint is only present before the fix');
        assert.equal(measured.suffixFits, !baseline, 'The complete audience fits in the phone chip');
        assert.equal(measured.nameEllipsis, !baseline, 'Only the long name is ellipsized');
        await chip.tap();
        await page.locator('#who-panel').waitFor();
        assert.match(await page.locator('#who-sentence').textContent(), new RegExp(actorName));
      }
      if (checkSaveFit) {
        assert.ok(measured.suffixFits, 'The complete audience fits in the chip at both widths');
        assert.ok(measured.nameEllipsis, 'Only the long recipient name is ellipsized at both widths');
      }
      assert.deepEqual(pageErrors, []);
      await page.close();
    }
  }
} finally {
  if (browser) { await browser.close(); browserClosed = !browser.isConnected(); }
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(evidence, 'observations.json'), JSON.stringify({ observations, fixtureExit, fixtureErrors: errors(), browserClosed }, null, 2));
  assert.equal(fixtureExit.code, 0);
}
