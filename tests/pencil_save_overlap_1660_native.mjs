// From either checkout: node path/to/pencil_save_overlap_1660_native.mjs OUT chromium|webkit [WIDTH]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'write-touch.css', 'sheet-dense.css', 'inline-composer.mjs']);
const warning = 'Saved on this device — not yet saved to Theseus';
const words = 'Keep these notes on this device until the server is available.';
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), cases: [] };

async function check(width, look, medium = false) {
  const label = [engine, width, look].join('-') + (medium ? '-recipient' : ''), mobile = width <= 760;
  const result = { label, errors: [], checks: [] };
  report.cases.push(result);
  // A fresh fixture keeps each server copy and each local draft independent.
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 940 },
    hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce' });
  const press = node => mobile ? node.tap() : node.click();
  page.setDefaultTimeout(9000);
  page.on('pageerror', e => result.errors.push(e.message));
  try {
    const { origin, agent } = await control({ method: 'ready' });
    const recipient = medium ? 'Casey Bloom' : 'Alexandria Montclair and the Exhibition Team';
    if (mobile) await control({ method: 'actor_name', actor_id: agent, name: recipient });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    let refused = false;
    const refuseSave = () => page.route('**/api/command', route => {
      if (route.request().postDataJSON().kind !== 'draft.save') return route.continue();
      refused = true;
      return route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY', message: 'Busy' } } });
    });
    await page.keyboard.press('Alt+d');
    const sheet = page.locator('#new-message-sheet[open]');
    const field = sheet.locator('#inline-writing-body'), chip = sheet.locator('#inline-who-chip');
    const status = sheet.locator('#inline-save-state[data-save=device]');
    const measure = async phase => {
      const fit = await sheet.evaluate(async node => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = el => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
          return { left, right, top, bottom, reachable: el.contains(hit), clipped: el.scrollWidth > el.clientWidth + 1,
            ellipsis: getComputedStyle(el).textOverflow === 'ellipsis' && getComputedStyle(el).overflowX === 'hidden' };
        };
        const chip = node.querySelector('#inline-who-chip'), sign = node.querySelector('#inline-save-state');
        const text = document.createRange();
        text.selectNodeContents(sign);
        const r = text.getBoundingClientRect();
        return { chip: box(chip), label: box(chip.querySelector('.who-chip-action')), status: box(sign),
          name: box(chip.querySelector('.who-chip-name')), audience: box(chip.querySelector('.who-chip-audience')),
          words: { left: r.left, right: r.right, bottom: r.bottom, top: r.top }, field: box(node.querySelector('#inline-writing-body')) };
      });
      result[phase] = fit;
      await (medium || phase === 'named' ? sheet : page).screenshot({ path: join(out, label + '-' + phase + '.png') });
      return fit;
    };
    const expect = (ok, name) => { if (!ok) result.checks.push(name); };
    const checkRow = (phase, { chip, label, status, field }) => {
      expect(chip.reachable && status.reachable, phase + ' both centers reachable');
      expect(chip.right <= status.left + 1 && status.right <= width && status.right > status.left, phase + ' separate controls');
      expect(Math.max(chip.top, status.top) < Math.min(chip.bottom, status.bottom), phase + ' shared row');
      // The chip's ::after extends its hit target. Check its text against the button bounds.
      expect(!label.clipped && label.left >= chip.left && label.right <= chip.right, phase + ' audience fits');
      expect(field.top >= Math.max(chip.bottom, status.bottom) - 1, phase + ' field below');
    };
    const expanded = (fit, phase) => {
      checkRow(phase, fit);
      const { status: area, words: text } = fit;
      expect(!area.clipped && text.left >= area.left - 1 && text.right <= area.right + 1 &&
        text.top >= area.top - 1 && text.bottom <= area.bottom + 1, phase + ' reveals all status text');
    };
    if (medium) {
      const sign = sheet.locator('#inline-save-state');
      const row = async phase => {
        const fit = await measure(phase);
        checkRow(phase, fit);
        expect(fit.name.right - fit.name.left > 40 && !fit.name.clipped && !fit.audience.clipped, phase + ' keeps the recipient');
        if (phase === 'saved') expect(fit.status.right - fit.status.left <= 12, 'saved stays a dot until pressed');
        else expect(fit.status.clipped && fit.status.ellipsis, phase + ' shortens the status');
        const { left, right, top, bottom, reachable } = fit.status;
        if (reachable && left >= fit.chip.right) {
          // Tap once where the sign was. Retrying a moving target can mask a lost tap.
          await page.touchscreen.tap((left + right) / 2, (top + bottom) / 2);
          expanded(await measure(phase + '-pressed'), phase + ' pressed');
          expect(await sign.evaluate(node => node.matches(':focus')), phase + ' receives the tap');
          await field.focus();
        }
      };
      // Hold a real remote save through the compact-dot delay, then let it finish.
      const text = '@' + agent + ' Please check the date.';
      const held = Promise.withResolvers();
      const arrival = page.waitForRequest(req => req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'draft.save');
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON().kind === 'draft.save') await held.promise;
        return route.continue();
      });
      try {
        await field.fill(text);
        await arrival;
        assert.equal((await chip.locator('.who-chip-name').textContent()).trim(), recipient);
        assert.equal(await sign.textContent(), 'Saved on this device — saving to Theseus…');
        await sign.evaluate(node => node.getAnimations().find(a => a.animationName === 'sheet-say-saving')?.finished);
        await row('saving');
      } finally {
        held.resolve();
        await page.unrouteAll({ behavior: 'wait' });
      }
      await sheet.locator('#inline-save-state[data-save=saved]').waitFor();
      assert.equal(await sign.textContent(), 'Saved to Theseus');
      await row('saved');
      await refuseSave();
      await field.fill(text + ' Tomorrow?');
      await status.waitFor();
      await row('medium');
      // Exercise recovery when the local journal cannot open a write transaction.
      await page.evaluate(() => {
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function(stores, mode, options) {
          if (this.name === 'aim-next-pending' && mode === 'readwrite') throw new DOMException('Full', 'QuotaExceededError');
          return transaction.call(this, stores, mode, options);
        };
      });
      await field.fill(text + ' Friday?');
      await sheet.locator('#inline-save-state[data-save=attention]').waitFor();
      assert.match(await sign.textContent(), /Recovery copy unavailable/);
      await row('attention');
      assert.deepEqual(result.errors, []);
      console.log(label, result.checks.length ? result.checks.join(', ') : 'passed');
      return;
    }
    await refuseSave();
    await field.fill(words);
    await status.waitFor();
    assert.ok(refused);
    assert.equal(await status.textContent(), warning);
    assert.equal((await chip.textContent()).trim(), 'Everyone here');
    const normal = await measure('device');
    checkRow('normal', normal);
    if (mobile) expect(normal.status.clipped && normal.status.ellipsis, 'shorten the save notice first');
    if (result.checks.length) {
      // Do not force a press through another control. Collect failures across themes.
      console.log(label, result.checks.join(', '));
      return;
    }
    await press(status);
    const shown = await measure('pressed');
    expanded(shown, 'pressed');
    await press(chip);
    await sheet.locator('#inline-who-panel').waitFor();
    result.audience = await sheet.locator('#inline-who-sentence').innerText();
    await page.screenshot({ path: join(out, label + '-audience.png'), animations: 'disabled' });
    assert.equal(await field.inputValue(), words);
    expect(/everyone/i.test(result.audience), 'press reveals the audience');
    if (mobile) {
      await press(sheet.locator('#inline-recipient-open'));
      await press(page.locator('#inline-recipient-chips button[data-name="' + agent + '"]'));
      await press(page.locator('#inline-recipient-done'));
      await press(sheet.locator('#inline-who-done'));
      await status.waitFor();
      const named = await measure('named');
      checkRow('named', named);
      const name = chip.locator('.who-chip-name');
      assert.equal((await name.textContent()).trim(), recipient);
      expect(await name.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth &&
        getComputedStyle(el).textOverflow === 'ellipsis'), 'long recipient has an ellipsis');
      await press(status);
      await status.and(page.locator(':focus')).waitFor();
      await press(chip);
      await sheet.locator('#inline-who-panel').waitFor();
      result.namedAudience = await sheet.locator('#inline-who-sentence').innerText();
      expect(result.namedAudience.includes(recipient), 'press reveals the long name');
      await sheet.screenshot({ path: join(out, label + '-named-audience.png'), animations: 'disabled' });
      assert.equal(await field.inputValue(), words);
    }
    assert.deepEqual(result.errors, []);
    console.log(label, result.checks.length ? result.checks.join(', ') : 'passed');
  } finally {
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const width of only ? [Number(only)] : [390, 1280]) {
    for (const look of ['paper', 'black']) {
      await check(width, look);
      if (width <= 760) await check(width, look, true);
    }
  }
  assert.deepEqual(report.cases.filter(c => c.checks.length).map(c => c.label), []);
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
}
