import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ringWidths } from './visible_return_784_native.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', look = 'black', colorScheme = 'dark'] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser, page;
const states = { errors: [] };
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'message-menu.mjs']);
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
  // Leave space below the tall folder so its last edge can scroll clear of the footer.
  for (let i = 0; i < 4; i++) await fixtureMessage('Earlier trail log ' + (i + 1));
  const older = await fixtureMessage('Trail conditions for the morning');
  for (const place of ['Trailhead', 'Creek', 'Ridge', 'Lookout', 'Lake', 'Camp']) {
    await fixtureMessage(place + '\n\n' + 'The trail is clear. Watch for loose stones near the water. '.repeat(9), older);
  }
  const solo = await fixtureMessage('A standalone trail notice');
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme, reducedMotion: 'reduce' });
  await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  const openMode = async enabled => {
    // Finish the old document before switching views so its outstanding
    // reads cannot be cancelled by a navigation in the new test.
    await page?.close();
    await setMode(enabled);
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', error => states.errors.push(error.message));
    const single = page.locator('#messages[data-single-dossier-view]');
    await page.goto(topicUrl);
    await page.locator('body[data-ready=true]').waitFor();
    await single.waitFor({ state: enabled ? 'attached' : 'detached' });
    return single;
  };
  const dossier = root => page.locator('#messages .reply-stack[data-dossier="' + root + '"]:visible');
  const wholeSelection = async (label, section, keyboard = false) => {
    await section.waitFor();
    const state = await section.evaluate(node => {
      const active = document.activeElement;
      const folder = getComputedStyle(node), probe = getComputedStyle(active);
      const tab = node.querySelector('.stack-head-card > .stack-head');
      const sample = document.createElement('span');
      sample.style.cssText = 'position:absolute;color:var(--line)';
      node.append(sample);
      const line = getComputedStyle(sample).color;
      sample.remove();
      return { line, shadow: folder.boxShadow, tab: getComputedStyle(tab, '::before').boxShadow,
        fillet: getComputedStyle(tab, '::after').backgroundImage,
        focusWithin: node.contains(active),
        focusClass: active.className, focusedOutline: probe.outlineStyle,
        litMessage: Boolean(node.querySelector('.message-card.lit')) };
    });
    states[label] = state;
    const widths = shadow => ringWidths({ outline: { style: 'none' }, shadow });
    assert.deepEqual(widths(state.shadow), keyboard ? [1, 2] : [], label + ': folder gap and hairline');
    if (keyboard) {
      assert.ok(state.shadow.startsWith(state.tab + ','), label + ': the tab and body have the same ring');
      assert.ok(state.tab.includes(state.line + ' 0px 0px 0px 2px'), label + ': card line color');
    } else assert.equal(state.tab, 'none', label + ': no tab shadow');
    assert.equal(state.fillet.includes(state.line), keyboard, label + ': fillet follows the ring');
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
    await wholeSelection(label + '-keyboard', section, true);
    await message.hover();
    await wholeSelection(label + '-keyboard-hover', section, true);
  };

  const single = await openMode(true);
  states.assets = await verifyPencilBuild(page, build);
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
  // On desktop the shelf in the right rail has its own curved lower edge,
  // independent of the dossier ring. Only light Paper gets a bright inset.
  if (look === 'paper' || look === 'black') {
    const shelf = page.locator('#things .things-sec[data-key=dossiers]');
    await shelf.waitFor();
    states.shelf = await shelf.evaluate((node, opacity) => {
      const probe = document.createElement('span');
      probe.style.cssText = `position:absolute;box-shadow:inset 0 -1px 0 rgb(255 255 255 / ${opacity})`;
      node.append(probe);
      const expected = getComputedStyle(probe).boxShadow;
      probe.remove();
      return { shadow: getComputedStyle(node).boxShadow, expected };
    }, look === 'paper' && colorScheme === 'light' ? .9 : .05);
    assert.ok(states.shelf.shadow.includes(states.shelf.expected), JSON.stringify(states.shelf));
  }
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
  await wholeSelection('feed-standalone-keyboard', standalone, true);

  // A click and Tab select the same expanded folder. Scroll without moving
  // focus, including when only the bottom edge is left in the viewport.
  const section = dossier(older), toggle = section.locator(':scope > .stack-toggle');
  const title = section.locator('.stack-head .stack-name').first();
  const frame = async (label, keyboard, bottom) => {
    const rect = await section.evaluate(async (node, bottom) => {
      const box = node.getBoundingClientRect();
      window.scrollBy({ top: bottom ? box.bottom - 410 : box.top - 245, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { top, bottom: edge } = node.getBoundingClientRect();
      return { top, edge, height: innerHeight, look: document.documentElement.dataset.look };
    }, bottom);
    assert.equal(rect.look, look);
    if (bottom) assert.ok(rect.top < -100 && rect.edge > 100 && rect.edge < rect.height - 100, JSON.stringify(rect));
    else assert.ok(rect.top > 0 && rect.top < rect.height, JSON.stringify(rect));
    await wholeSelection(label, section, keyboard);
    states[label].rect = rect;
    await page.screenshot({ path: join(output, label + '.png') });
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (let n = 0; n < 3 && await toggle.getAttribute('data-state') !== 'open'; n++) await toggle.click();
    assert.equal(await toggle.getAttribute('data-state'), 'open');
    const earlier = section.locator('.stack-run[aria-expanded=false]').first();
    if (await earlier.isVisible()) await earlier.click();
    await section.locator('.stack-run[aria-expanded=true]').first().waitFor();
    await title.click();
    await frame(width + '-clicked', false, false);
    await frame(width + '-clicked-bottom', false, true);
    await toggle.focus();
    // WebKit on macOS uses Option-Tab to include buttons in the tab order.
    const tabKey = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
    await page.keyboard.press(tabKey);
    await page.keyboard.press('Shift+' + tabKey);
    await section.locator(':scope > .stack-toggle:focus').waitFor();
    await frame(width + '-tabbed', true, false);
    await frame(width + '-tabbed-bottom', true, true);
    await toggle.click();
    await wholeSelection(width + '-clicked-after-keys', section);
  }
  assert.deepEqual(states.errors, []);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await writeFile(join(output, 'selection.json'), JSON.stringify(states, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0);
}
