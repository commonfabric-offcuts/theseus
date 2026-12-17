import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', look = 'black', colorScheme = 'dark'] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser, page;
const states = {};
try {
  const { origin, agent, token, instance_id } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const setMode = async enabled => {
    const bootstrap = await (await fetch(origin + '/api/bootstrap', { headers })).json();
    const { authority: { authority_id, authority_epoch }, steady_dossier_order } = bootstrap;
    if (steady_dossier_order.enabled === enabled) return;
    const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: 'selection-fixture-mode-' + enabled, kind: 'dossier_order.set',
      target: {}, args: { enabled }, expected: {
        order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch },
      },
    }) })).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    assert.equal(receipt.result.enabled, enabled);
  };
  const topic = 'dossier-selection-1331';
  const topicUrl = origin + '/?topic=' + topic;
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail log' }] });
  let seed = 0;
  const fixtureMessage = async (body, reply_to) => {
    const receipt = await control({ method: 'agent_message', topic_id: topic, sender: agent, source: 'topic',
      operation_id: 'selection-fixture-' + ++seed, read: true, join: true, body,
      divergence_reason: 'Separate dossier for the selection fixture.',
      ...(reply_to && { reply_to, reply_without_quote: 'A fixture update.' }) });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const older = await fixtureMessage('Trail conditions for the morning');
  await fixtureMessage('Another observation on the trail', older);
  const solo = await fixtureMessage('A standalone trail notice');
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme, reducedMotion: 'reduce' });
  await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const single = page.locator('#messages[data-single-dossier-view]');
  const openMode = async enabled => {
    await setMode(enabled);
    await page.goto(topicUrl);
    await page.locator('body[data-ready=true]').waitFor();
    await single.waitFor({ state: enabled ? 'attached' : 'detached' });
  };
  const dossier = root => page.locator('#messages .reply-stack[data-dossier="' + root + '"]:visible');
  const wholeSelection = async (label, section) => {
    await section.waitFor();
    const state = await section.evaluate(node => {
      const active = document.activeElement;
      const ring = getComputedStyle(node).boxShadow;
      const probe = getComputedStyle(active);
      return { wholeRing: ring.includes('0px 0px 0px 4px'), focusWithin: node.contains(active),
        focusClass: active.className, focusedOutline: probe.outlineStyle,
        litMessage: Boolean(node.querySelector('.message-card.lit')) };
    });
    states[label] = state;
    assert.equal(state.wholeRing, true, label + ': the dossier has the full outline');
    assert.equal(state.focusWithin, true, label + ': keys stay in the dossier');
    assert.equal(state.focusedOutline, 'none', label + ': the tab has no separate focus outline');
    assert.equal(state.litMessage, false, label + ': no individual message takes the outline');
  };
  const exercise = async (label, section, { keyboard = true } = {}) => {
    const title = section.locator('.stack-head .stack-name').first();
    const message = section.locator('.message-preview:visible').first();
    await title.click();
    await wholeSelection(label + '-title', section);
    await message.hover();
    await wholeSelection(label + '-title-hover', section);
    await title.click({ modifiers: ['Shift'] });
    await wholeSelection(label + '-shift-click', section);
    if (!keyboard) return;
    const head = section.locator(':scope > [data-id]').first();
    await head.focus();
    await page.keyboard.press(await section.getAttribute('data-head-open') === 'true' ? 'ArrowUp' : 'ArrowDown');
    await section.locator(':scope > .stack-toggle:focus').waitFor();
    await wholeSelection(label + '-keyboard', section);
    await message.hover();
    await wholeSelection(label + '-keyboard-hover', section);
  };

  await openMode(true);
  await page.locator('#new-message').click();
  await page.locator('#inline-kind-message').click();
  const words = 'A new dossier about the south trail';
  await page.locator('#inline-writing-body').fill(words);
  await page.locator('#inline-send').click();
  const fresh = single.locator('.reply-stack[data-center-dossier]').filter({
    has: page.locator('.stack-name').filter({ hasText: words }),
  });
  await fresh.locator('.stack-head:focus').waitFor();
  const freshRoot = await fresh.getAttribute('data-dossier');
  await wholeSelection('after-send', fresh);
  await fresh.locator('.message-preview:visible').first().hover();
  await wholeSelection('after-send-hover', fresh);
  await page.screenshot({ path: join(output, 'single-dossier.png') });
  await exercise('single-new', fresh, { keyboard: false });
  await page.locator('button[data-open-dossier="' + older + '"]:visible').click();
  await exercise('single-existing', dossier(older));

  await openMode(false);
  await exercise('feed', dossier(older));
  await dossier(older).locator('.stack-count:visible').click();
  await wholeSelection('feed-tab-metadata', dossier(older));
  await page.screenshot({ path: join(output, 'feed-dossier.png') });

  const standalone = dossier(solo);
  const name = standalone.locator(':scope > .stack-frame-head .stack-name');
  assert.equal(await standalone.locator(':scope > .stack-toggle:visible').count(), 0);
  await dossier(older).locator(':scope > [data-id]').first().focus();
  assert.equal(await page.locator('#messages').getAttribute('data-last-message'), older);
  await name.click();
  await wholeSelection('feed-standalone', standalone);
  assert.equal(await page.locator('#messages').getAttribute('data-last-message'), older);
  await page.keyboard.press('ArrowUp');
  await dossier(freshRoot).locator(':focus').waitFor({ state: 'attached' });
  await name.click();
  await page.keyboard.press('ArrowDown');
  await dossier(older).locator(':focus').waitFor({ state: 'attached' });
  states['feed-standalone-arrows'] = { up: freshRoot, down: older };

  await name.evaluate(node => {
    node.dataset.dossierFocus = 'keyboard';
    node.focus();
  });
  await wholeSelection('feed-standalone-keyboard', standalone);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await writeFile(join(output, 'selection.json'), JSON.stringify(states, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0);
}
