import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [engine, output] = process.argv.slice(2);
const controlRun = process.argv.includes('--control');
const widths = process.env.AIM_WIKI_COMPOSER_WIDTH ? [Number(process.env.AIM_WIKI_COMPOSER_WIDTH)] : [320, 375, 390];
const { [engine]: browserType } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-frame-fixture', '--wiki-keeper-fixture', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki } = await control({ method: 'wiki_frame_setup', discussions: true, records: true });
  const { page_id: project, fact_id: fact } = await control({ method: 'wiki_frame_unread_start', wiki });
  await control({ method: 'wiki_keeper_setup' });
  const { name: keeper } = await control({ method: 'wiki_keeper_long_name', wiki_id: wiki });

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of widths) for (const look of ['paper', 'black']) {
    const result = { engine, width, look, controlRun };
    cases.push(result);
    const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: true, isMobile: true,
      reducedMotion: 'reduce' });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.setDefaultTimeout(10000);
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=t1&wiki=' + wiki + '&page=' + project);
      const frame = page.locator('.wiki-page-frame');
      const fields = frame.getByRole('button', { name: 'Fields', exact: true });
      await fields.tap();
      const opener = frame.locator(`.wiki-fields-row [data-subject="fact:${fact}"]`);
      await opener.tap();
      const discussion = frame.getByRole('region', { name: /^Discussion about/ });
      const composer = discussion.locator('.wiki-data-reply');
      const who = composer.locator('.who-chip').filter({ hasText: keeper });
      const field = composer.getByRole('textbox', { name: /^Reply about/ });
      const send = composer.locator('.compose-send');
      await who.waitFor();
      await field.waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);

      // Check the offered recipient while the status has its normal saved text.
      const words = `Survey reply from ${engine} at ${width} in ${look}.`;
      await field.fill(words);
      await composer.locator('.save-status [data-save="saved"]').waitFor();
      const measure = () => composer.evaluate(root => {
        const box = element => {
          const { left, right, top, bottom, width } = element.getBoundingClientRect();
          return { left, right, top, bottom, width };
        };
        const chip = root.querySelector('.who-chip');
        const head = root.querySelector('.compose-head');
        const actions = head.querySelector('.compose-actions');
        const status = head.querySelector('.save-status');
        const statusText = document.createRange();
        statusText.selectNodeContents(status.firstElementChild);
        const statusStyle = getComputedStyle(status);
        const textRight = statusStyle.overflowX === 'hidden' ?
          Math.min(box(status).right, box(statusText).right) : box(statusText).right;
        const thread = root.closest('.wiki-discussion');
        return {
          chip: box(chip), send: box(root.querySelector('.compose-send')), head: box(head),
          actions: box(actions), status: box(status), statusTextRight: textRight,
          field: box(root.querySelector('.field-box')), chipWidth: chip.clientWidth, chipScroll: chip.scrollWidth,
          viewport: document.documentElement.clientWidth, pageScroll: document.documentElement.scrollWidth,
          headWidth: head.clientWidth, headScroll: head.scrollWidth,
          composerWidth: root.clientWidth, composerScroll: root.scrollWidth,
          threadWidth: thread.clientWidth, threadScroll: thread.scrollWidth,
        };
      });
      result.table = await measure();
      const screenshot = surface => composer.screenshot({
        path: join(output, `${engine}-${width}-${look}-${surface}.png`), animations: 'disabled',
      });
      await screenshot('fields');

      // Exercise the alternate field row's CSS with the same live composer.
      // The fixture's Fields tab uses the table, so mount the open thread in a dd as well.
      await discussion.evaluate(thread => {
        const tableRow = thread.parentElement;
        const row = document.createElement('div');
        row.className = 'wiki-field-row';
        row.dataset.testFieldRow = '';
        const label = document.createElement('dt');
        label.textContent = tableRow.dataset.fieldName;
        const value = document.createElement('dd');
        value.append(thread);
        row.append(label, value);
        tableRow.after(row);
      });
      result.fieldRow = await measure();
      await screenshot('field-row');
      await discussion.evaluate(thread => {
        const row = thread.closest('[data-test-field-row]');
        row.previousElementSibling.append(thread);
        row.remove();
      });

      const check = ({ chip, send, head, actions, status, statusTextRight, field, chipWidth, chipScroll, viewport, pageScroll,
        headWidth, headScroll, composerWidth, composerScroll, threadWidth, threadScroll }, surface, longRecipient) => {
        const label = `${engine} ${width} ${look} ${surface}`;
        assert.ok(Math.abs((chip.top + chip.bottom) - (send.top + send.bottom)) <= 2,
          `${label}: recipient and Send must share a row`);
        assert.ok(chip.width >= 44 && chip.bottom - chip.top >= 44 && send.width >= 44 &&
          send.bottom - send.top >= 44, `${label}: both controls need 44 px targets`);
        assert.ok(chip.left >= head.left - 1 && chip.right <= send.left && send.right <= head.right + 1 &&
          head.right - send.right <= 6, `${label}: controls fit and Send sits at the row end`);
        assert.ok(field.top >= send.bottom, `${label}: writing goes below Send`);
        assert.ok(status.top >= actions.bottom || status.bottom <= actions.top || statusTextRight <= actions.left,
          `${label}: save status words do not overlap the action`);
        if (longRecipient) assert.ok(chipScroll > chipWidth, `${label}: the long recipient name truncates`);
        assert.ok(head.left >= 0 && head.right <= viewport && viewport === width && pageScroll <= viewport &&
          headScroll <= headWidth + 1 && composerScroll <= composerWidth + 1 && threadScroll <= threadWidth + 1,
          `${label}: no horizontal overflow`);
      };
      if (!controlRun) {
        check(result.table, 'Fields', true);
        check(result.fieldRow, 'Field row', true);
      }

      await who.tap();
      const panel = composer.getByRole('dialog', { name: /^Who sees/ });
      await panel.waitFor();
      assert.ok((await panel.textContent()).includes(keeper), 'opening the recipient control shows the full name');
      await panel.locator('.recipient-everyone').tap();
      await panel.getByRole('button', { name: 'Close', exact: true }).tap();
      await composer.locator('.who-chip').filter({ hasText: 'Everyone here' }).waitFor();
      assert.equal(await send.locator('.send-word').textContent(), 'Send');
      result.everyone = await measure();
      await screenshot('everyone');
      if (!controlRun) check(result.everyone, 'Everyone here', false);
      await send.tap();
      await discussion.getByText(words, { exact: true }).waitFor();
      await field.press('Escape');
      await composer.waitFor({ state: 'detached' });
      await opener.tap();
      await field.waitFor();
      assert.equal(await field.inputValue(), '');
      await field.fill(words + ' Follow-up.');
      await send.tap();
      await discussion.getByText(words + ' Follow-up.', { exact: true }).waitFor();
      assert.deepEqual(pageErrors, []);
      result.sent = true;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, engine + '.json'), JSON.stringify(cases, null, 2) + '\n');
}
if (controlRun) {
  const wraps = ({ chip, send }) => Math.abs((chip.top + chip.bottom) - (send.top + send.bottom)) > 2;
  assert.ok(cases.some(result => result.width === 320 && [result.table, result.everyone].some(wraps)),
    'the control should reproduce the wrap at 320 px');
}
console.log(`${engine}: ${cases.length} Wiki phone composer cases ${controlRun ? 'measured on control' : 'passed'}`);
