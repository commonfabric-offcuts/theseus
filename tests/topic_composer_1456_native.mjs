// Run from each checkout with an evidence directory, chromium|webkit and control|src.
// A single topic and a real draft exercise both the empty and populated recipient chip.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, side = 'src'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['control', 'src'].includes(side));
const build = pencilBuild(['sheet-dense.css', 'write-touch.css', 'aim.css']);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = {}, surfaces = {};
let browser;

function measure(node) {
  const find = selector => node.querySelector(selector);
  const box = el => {
    const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  };
  const root = document.documentElement, send = find('#inline-send');
  const label = find('.who-chip-name:not(:empty)') || find('.who-chip-action');
  const sendBox = box(send);
  const to = find('#inline-writing-to'), words = to.querySelector('.to-note-words');
  const showTo = !!words && to.getClientRects().length > 0 && getComputedStyle(words).position !== 'absolute';
  const ruler = document.createElement('canvas').getContext('2d');
  ruler.font = getComputedStyle(to).font;
  const minTo = ruler.measureText(to.textContent.split(' ')[0] + '…').width;
  return {
    viewport: root.clientWidth, page: root.scrollWidth, overflow: node.scrollWidth - node.clientWidth,
    composer: box(node), modes: box(find('#inline-kind')), audience: box(find('#inline-who-chip')),
    text: find('#inline-who-chip').textContent, name: find('.who-chip-name').textContent,
    label: label.textContent, labelWidth: label.clientWidth, labelNeeded: label.scrollWidth,
    status: box(find('.save-status')), saved: find('#inline-save-state').dataset.save,
    design: box(find('#inline-design')), send: sendBox, field: box(find('#inline-writing-body')),
    touch: matchMedia('(pointer: coarse)').matches,
    showTo, minTo, toWidth: to.clientWidth, toText: to.textContent,
    columns: getComputedStyle(node).gridTemplateColumns,
    rightHit: send.contains(document.elementFromPoint(sendBox.right - 5, sendBox.top + sendBox.height / 2)),
  };
}

// Probe a warning without changing the draft or inducing a network failure.
function warningFits(node) {
  const original = node.querySelector('#inline-save-state');
  const warning = original.cloneNode(false);
  warning.dataset.save = 'attention';
  warning.textContent = 'Could not save this draft';
  original.replaceWith(warning);
  try {
    const rect = warning.getBoundingClientRect();
    const controls = ['#inline-who-chip', '#inline-send', '#inline-design', '#inline-writing-body'];
    return node.scrollWidth === node.clientWidth && warning.clientWidth > 0 &&
      warning.scrollWidth === warning.clientWidth && warning.scrollHeight === warning.clientHeight &&
      controls.every(id => {
        const other = node.querySelector(id).getBoundingClientRect();
        return rect.top >= other.bottom || rect.bottom <= other.top || rect.left >= other.right || rect.right <= other.left;
      });
  } finally { warning.replaceWith(original); }
}

try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: agent, name: 'Lin' });
  browser = await driver[engine].launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const touch of [true, false]) for (const look of ['black', 'paper']) {
    const variant = (touch ? 'touch' : 'mouse') + '-' + look;
    const widths = [touch ? 768 : 820, 760, 761, 800, touch ? 820 : 768, 860, 900, 930, 931, 940,
      960, 980, 1024, 1100, 1152, 1200, 1280];
    const topic = 'route-' + variant;
    const [made] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail conditions', participants: [agent] }] });
    assert.equal(made.status, 'committed');
    const context = await browser.newContext({ hasTouch: touch, isMobile: touch, reducedMotion: 'reduce',
      viewport: { width: widths[0], height: touch ? 1024 : 900 }, colorScheme: look === 'paper' ? 'light' : 'dark' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const faults = [];
    // WebKit can defer an observation during a resize or when revealing a save warning on the base.
    // Report it and require the layout to settle before taking any measurements.
    let resizing = false;
    page.on('pageerror', error => {
      if (engine === 'webkit' && resizing && error.message === 'ResizeObserver loop completed with undelivered notifications.') {
        console.log(variant, resizing, error.message);
        return;
      }
      faults.push(error.message);
    });
    const composer = page.locator('#inline-composer'), field = composer.locator('#inline-writing-body');
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      await field.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      for (const [state, message] of [['rest', ''], ['typing', 'The lower trail is clear.'], ['named', '@' + agent + ' Can we open the trail?']]) {
        if (message) {
          await field.fill(message);
          await composer.locator('#inline-save-state[data-save=saved]').waitFor({ state: 'attached' });
        }
        for (const width of widths) {
          resizing = width;
          await page.setViewportSize({ width, height: touch ? 1024 : 900 });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          resizing = false;
          const key = [variant, state, width].join('-');
          const m = results[key] = await composer.evaluate(measure);
          console.log(key, 'page', m.page, 'composer', m.composer.width, 'edge', m.composer.right,
            'send', m.send.right, 'audience', m.text, m.labelWidth, m.labelNeeded, m.saved);
          if (width === widths[0] || width === 1280) await page.screenshot({ path: join(output, key + '.png') });
          assert.equal(m.viewport, width);
          assert.equal(m.touch, touch);
          assert.equal(m.name.trim(), state === 'named' ? 'Lin' : '');
          assert.equal(m.label.trim(), state === 'named' ? 'Lin' : 'Everyone here', key);
          if (message) assert.equal(m.saved, 'saved', key);
          assert.ok(m.modes.width && m.send.width && m.field.width);
          if (state === 'typing' && width > 760) m.warningFits = await composer.evaluate(warningFits);
          if (side === 'control') continue;
          if (state === 'typing' && width > 760) assert.ok(m.warningFits, key + ' save warning');
          assert.equal(m.page, width, key);
          assert.equal(m.overflow, 0, key);
          for (const part of ['modes', 'audience', 'status', 'design', 'send', 'field']) {
            const rect = m[part];
            if (!rect.width && (part === 'status' || part === 'design')) continue;
            assert.ok(rect.left >= m.composer.left && rect.right <= m.composer.right &&
              rect.top >= m.composer.top && rect.bottom <= m.composer.bottom, key + ' ' + part);
          }
          assert.ok(m.rightHit, key);
          if (touch) assert.ok(m.send.height >= 44 && m.send.width >= 44, key);
          assert.ok(m.labelWidth >= m.labelNeeded && m.labelWidth > 0, key);
          if (m.showTo) assert.ok(m.toWidth >= m.minTo, key + ' ' + m.toText);
          if (width > 760 && width <= 900) assert.ok(m.modes.bottom <= m.send.top, key);
          if (width === 1280) assert.ok(m.modes.bottom > m.send.top && m.modes.top < m.send.bottom, key);
        }
      }
      // Switch tabs on the same topic. Only Dossier keeps the recipient chip visible.
      let width = widths[0];
      resizing = width;
      await page.setViewportSize({ width, height: touch ? 1024 : 900 });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      resizing = false;
      async function inspect(mode, tab = page) {
        await tab.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const key = [variant, mode, width].join('-');
        const m = surfaces[key] = await tab.locator('#inline-composer').evaluate(node => {
          const rect = selector => node.querySelector(selector).getBoundingClientRect().toJSON();
          const root = document.documentElement, frame = node.getBoundingClientRect();
          const parts = {
            tabs: rect('#inline-kind'), status: rect('#inline-save-state'), review: rect('#inline-review-versions'),
            send: rect('#inline-send'), choice: rect('#inline-note-page'), field: rect('#inline-writing-body'),
            search: rect('#inline-search-query'), chip: rect('#inline-who-chip'), note: rect('#inline-writing-to'),
          };
          const clipped = Object.keys(parts).filter(key => parts[key].width &&
            (parts[key].left < frame.left || parts[key].right > frame.right));
          return { ...parts, clipped, container: getComputedStyle(node.parentElement).containerName,
            width: frame.width, page: root.scrollWidth, overflow: node.scrollWidth - node.clientWidth };
        });
        console.log(key, m.container, m.width, m.page, m.overflow, m.clipped);
        await tab.screenshot({ path: join(output, key + '.png'), animations: 'disabled' });
        if (side === 'control') return;
        assert.ok(m.container.includes('pencil-sheet'), key);
        assert.equal(m.page, width, key);
        assert.equal(m.overflow, 0, key);
        assert.deepEqual(m.clipped, [], key);
        if (mode === 'note-card') assert.ok(m.choice.width > 0, key);
        if (mode === 'search') assert.ok(m.search.width > 0, key);
        else assert.ok(m.send.width > 0 && (!touch || m.send.height >= 44), key);
        if (mode === 'warning') {
          assert.ok(m.review.width && m.status.top >= m.send.bottom && m.status.bottom <= m.review.top, key);
          assert.ok(Math.abs(m.status.left - m.tabs.left) < 1, key);
        }
        if (mode.startsWith('pop')) assert.ok(m.width < 584, key);
      }
      for (const mode of ['message', 'note-card', 'search', 'conversation', 'message']) {
        const tab = composer.locator('#inline-kind-' + mode);
        if (touch) await tab.tap(); else await tab.click();
        await composer.locator('#inline-kind-' + mode + '[aria-selected=true]').waitFor();
        if (mode === 'message') await field.fill('The trail is clear.');
        if (mode === 'note-card') await composer.locator('#inline-note-page').waitFor();
        await inspect(mode);
      }
      await composer.locator('#inline-save-state[data-save=saved]').waitFor({ state: 'attached' });
      // Fill the review row so a warning cannot borrow it through auto-placement.
      resizing = 'review chips and save warning';
      await composer.evaluate(node => {
        node.querySelector('#inline-review-versions').hidden = false;
        const status = node.querySelector('#inline-save-state');
        status.dataset.save = 'attention';
        status.textContent = 'Could not save this draft';
      });
      await inspect('warning');
      resizing = false;
      if (!touch) {
        const note = 'test-note-' + variant;
        const item = await control({ method: 'agent_page', topic_id: topic, operation_id: 'notebook-page-' + variant,
          item_id: note, title: 'Creek notebook', body: 'The topic stays beside this page.' });
        assert.equal(item.status, 'committed');
        const dock = await context.newPage();
        dock.setDefaultTimeout(7000);
        dock.on('pageerror', error => faults.push(error.message));
        width = 1280;
        await dock.setViewportSize({ width, height: 960 });
        await dock.goto(origin + '/?topic=' + topic + '&page=' + note);
        const notebook = dock.locator('#notebook-sheet-dialog[open]');
        await notebook.waitFor();
        if (!await notebook.evaluate(node => node.classList.contains('notebook-docked'))) {
          await notebook.getByRole('button', { name: 'Side by side', exact: true }).click();
        }
        await dock.getByRole('tab', { name: 'Feed', exact: true }).click();
        await dock.locator('#inline-writing-body').waitFor();
        await dock.keyboard.press('Alt+KeyD');
        await dock.locator('#new-message-sheet[open][data-width-edges]').waitFor();
        await inspect('pop-wide', dock);
        // Widen the docked rail to exercise a still narrower pop-out.
        await dock.evaluate(() => {
          document.documentElement.dataset.railW = '';
          document.documentElement.style.setProperty('--rail-w', '500px');
        });
        await inspect('pop-tight', dock);
        // Force the narrow fragment case without changing the live text.
        const clipped = await dock.locator('#inline-writing-to').evaluate(node => {
          node.style.maxWidth = '2ch';
          return node.clientWidth > 0 && getComputedStyle(node.firstElementChild).position === 'absolute';
        });
        surfaces[variant + '-pop-tight-1280'].fragmentHidden = clipped;
        if (side !== 'control') assert.ok(clipped, 'narrow pop-out hides a fragment of To');
        await dock.close();
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      await page.screenshot({ path: join(output, variant + '-failure.png') });
      console.error(variant, faults, JSON.stringify(await composer.evaluate(measure)));
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, 'surfaces.json'), JSON.stringify(surfaces, null, 2));
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
