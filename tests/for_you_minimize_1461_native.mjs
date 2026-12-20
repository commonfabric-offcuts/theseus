// AIM_CHROME and AIM_PLAYWRIGHT_CORE point at the isolated browser tools.
// Pass an output directory and optionally a regular expression for the cases.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, filter = '.'] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const button = (host, name) => host.getByRole('button', { name, exact: true });
await mkdir(output, { recursive: true });

async function exercise(browser, key, width, look, other = null) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', ...(other ? ['tests/fixtures/ui_http.py', '--freshness', '--live']
    : ['tests/fixtures/team_page.py'])]);
  const { control, exit, errors } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: look === 'paper' ? 'reduce' : 'no-preference' });
  page.setDefaultTimeout(8000);
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  const shot = stage => page.screenshot({ path: join(output, key + '-' + stage + '.png') });
  const press = locator => phone ? locator.tap() : locator.click();
  try {
    const { origin, actor, agent } = await control({ method: 'ready' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const load = async id => {
      await page.goto(origin + '/?topic=' + id);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    if (other === 'message-image') {
      const topic = 'studio';
      const [root] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Studio', participants: [agent] }] });
      const receipt = await control({ method: 'agent_message', topic_id: topic, addressees: [actor],
        reply_to: root.result.message_id, reply_without_quote: 'Sharing the poster.', operation_id: 'poster', body: 'Exhibition poster',
        attachments: [{ name: 'Poster.png', png: [240, 150] }] });
      assert.equal(receipt.status, 'committed');
      await load(topic);
      const source = page.locator('#messages .message-card[data-id="' + receipt.result.message_id + '"]');
      await source.locator('.card-image img').first().click();
      const picture = page.locator('.image-window');
      await button(picture, 'Close window').click();
      await picture.waitFor({ state: 'hidden' });
      await source.locator('.message-author').hover();
      await button(source, 'Pop out message').click();
      const message = page.locator('[data-window-message="' + receipt.result.message_id + '"]');
      await button(message, 'Close (Esc)').click();
      await message.waitFor({ state: 'hidden' });
      assert.deepEqual(faults, []);
      console.log(key, 'passed');
      return;
    }
    if (other === 'notebook') {
      const note = await control({ method: 'agent_page', operation_id: 'gallery', item_id: 'gallery',
        topic_id: 't1', title: 'Gallery', body: 'Doors open at noon.' });
      assert.equal(note.status, 'committed');
      await load('t1&page=gallery');
      await button(page.locator('#notebook-sheet-dialog[open]'), 'Pop out into a window').click();
      const draft = page.locator('.notebook-window');
      await button(draft, 'Close, keeping your writing').click();
      await draft.waitFor({ state: 'hidden' });
      assert.deepEqual(faults, []);
      console.log(key, 'passed');
      return;
    }
    const ask = label => control({ method: 'for-you-auto-close-ask', label });
    const first = await ask('Saturday');
    await load('t1');
    const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
    const row = id => panel.locator('.for-you-list-row[data-dossier="' + id + '"]');
    const title = panel.locator('.floating-window-title');
    const corner = name => button(panel, name);
    const folded = async expected => {
      const mark = corner(expected ? 'Close window' : 'Minimize');
      await mark.waitFor();
      assert.equal(await mark.textContent(), expected ? '✕' : '−');
      assert.equal(await panel.getAttribute('data-folded'), String(expected));
      assert.equal(await title.getAttribute('aria-expanded'), String(!expected));
    };
    if (phone) {
      const chip = page.locator('#phone-for-you[aria-haspopup=dialog]');
      await chip.tap();
      await corner('Close For you').tap();
      await panel.waitFor({ state: 'hidden' });
      await chip.tap();
    } else {
      await folded(true);
      await title.click();
      await folded(false);
      await button(row(first), 'Yes').press('Escape');
      await folded(true);
      await title.click();
      await folded(false);
      await corner('Minimize').click();
      await folded(true);
      await shot('minimized');
      await corner('Close window').click();
      await panel.waitFor({ state: 'hidden' });
      const opener = page.locator('.topic-header-wait');
      await opener.click();
      await folded(false);
      await title.press('Escape');
      await folded(true);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await opener.click();
      await title.click();
      await folded(true);
      await title.click();
      await folded(false);
    }
    await row(first).waitFor();
    if (phone) await panel.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
    await shot('open');
    if (!phone) {
      const declineChoice = route => {
        const command = route.request().postDataJSON();
        if (command?.kind !== 'message.choose') return route.continue();
        return route.fulfill({ status: 409, json: {
          instance_id: command.instance_id, operation_id: command.operation_id,
          kind: command.kind, status: 'rejected', recorded: false, result: null, affected: [],
          error: { code: 'REVISION_CONFLICT', message: 'Fixture refusal', retryable: false },
        } });
      };
      await page.route('**/api/command', declineChoice);
      await button(row(first), 'Yes').click();
      await button(row(first), 'Try again').press('Escape');
      await folded(true);
      await page.unroute('**/api/command', declineChoice);
      await title.click();
      await folded(false);
    }
    const answer = async id => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'message.choose'),
        press(button(row(id), 'Yes')),
      ]);
      assert.equal((await response.json()).status, 'committed');
    };
    // The saved mark remains during the receipt hold. A new wait that
    // arrives in that interval must keep the surface open.
    await answer(first);
    const second = await ask('Sunday');
    await row(second).waitFor();
    await page.waitForTimeout(800);
    assert.ok(await row(second).isVisible());
    await panel.evaluate((el, phone) => {
      window.times = {};
      const observer = new MutationObserver(() => {
        if (el.querySelector('[data-answer-mark=saved], [data-answer-status=saved]')) window.times.saved ??= performance.now();
        if (phone ? !el.open : el.dataset.folded === 'true') {
          window.times.finished = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(el, { attributes: true, subtree: true, childList: true });
    }, phone);
    await answer(second);
    await page.waitForFunction(() => window.times.saved);
    await shot('last-answer');
    if (phone) await panel.waitFor({ state: 'hidden' });
    else await folded(true);
    const elapsed = await page.evaluate(() => Math.round(window.times.finished - window.times.saved));
    assert.ok(elapsed >= 500 && elapsed < 1150, 'receipt to fold or return took ' + elapsed + ' ms');
    await shot(phone ? 'returned' : 'empty-bar');
    if (!phone) {
      assert.match(await title.textContent(), /Nothing needs you/);
      await title.click();
      await page.waitForTimeout(800);
      await folded(false);
      await corner('Minimize').click();
      await corner('Close window').click();
    }
    // An active draft survives an incoming answer from another surface.
    const [, third] = await Promise.all([
      page.waitForResponse(async response => response.url().endsWith('/api/view') && response.ok() &&
        response.request().postDataJSON()?.name === 'for_you' && (await response.text()).includes('Check the plan for Monday?')),
      ask('Monday'),
    ]);
    if (phone) await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
    else await page.locator('.topic-header-wait').click();
    await press(button(row(third), 'Reply…'));
    const field = row(third).getByRole('textbox', { name: 'Reply', exact: true });
    await field.fill('I can help after lunch.');
    await control({ method: 'outcome-team-answer', first: third });
    await row(third).getByText('Close this reply to update the wait.').waitFor();
    await page.waitForTimeout(800);
    assert.ok(await field.isVisible());
    assert.equal(await field.inputValue(), 'I can help after lunch.');
    await field.press('Escape');
    await field.waitFor({ state: 'hidden' });
    await page.waitForTimeout(800);
    if (phone) assert.ok(await panel.isVisible(), 'ending the draft must not close the sheet');
    else await folded(false);
    assert.deepEqual(faults, []);
    console.log(key, 'passed', elapsed, 'ms');
  } catch (error) {
    console.error(key, faults, await page.evaluate(() => window.times));
    await shot('failed');
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

for (const engine of ['chromium', 'webkit']) {
  const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
      const key = [engine, width, look].join('-');
      if (new RegExp(filter).test(key)) await exercise(browser, key, width, look);
    }
    for (const other of ['message-image', 'notebook']) {
      const key = engine + '-other-' + other;
      if (new RegExp(filter).test(key)) await exercise(browser, key, 1280, 'paper', other);
    }
  } finally { await browser.close(); }
}
