import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const measurements = [];
const failures = [];
let browser;

function measureTab(tab) {
  return tab.evaluate(node => {
    const rect = target => target.getBoundingClientRect().toJSON();
    const get = selector => rect(node.querySelector(selector));
    const title = node.querySelector('.stack-name');
    const style = getComputedStyle(node);
    const box = rect(node);
    return {
      box, title: rect(title), star: node.querySelector('.dossier-reply-star') ? get('.dossier-reply-star') : null,
      pen: get('.stack-pen'), who: get('.stack-who'), count: get('.stack-count'),
      unread: node.querySelector('.stack-new-action') ? get('.stack-new-action') : null,
      cover: rect(node.closest('.reply-stack').querySelector('.dossier-cover')),
      toggle: rect(node.closest('.reply-stack').querySelector('.stack-toggle')),
      headOpen: node.closest('.reply-stack').dataset.headOpen,
      titleHeight: parseFloat(getComputedStyle(title).lineHeight), metaHeight: parseFloat(style.lineHeight),
      contentTop: box.top + parseFloat(style.paddingTop),
      clipped: title.scrollWidth > title.clientWidth, ellipsis: getComputedStyle(title).textOverflow,
    };
  });
}

function assertRows(m) {
  assert.ok(Math.abs(m.title.top - m.contentTop) <= 1, 'title starts on the first line');
  assert.ok(Math.abs(m.title.top - m.pen.top) <= 2, 'pencil stays on the first line');
  const middle = rect => (rect.top + rect.bottom) / 2;
  assert.ok(Math.abs(middle(m.title) - middle(m.toggle)) <= 2, 'chevron aligns with the first line');
  if (m.star) assert.ok(m.star.top >= m.title.top - 1 && m.star.bottom <= m.title.bottom + 1, 'star stays on the first line');
  assert.ok(Math.abs(m.who.top - (m.contentTop + m.titleHeight)) <= 2, 'metadata immediately follows the first line');
  assert.ok(Math.abs(m.count.top - m.who.top) <= 2, 'reply count stays on the metadata line');
  if (m.unread) assert.ok(Math.abs(m.unread.top - m.who.top) <= 2 && m.unread.right <= m.box.right, 'unread stays on the line and reachable');
  assert.ok(m.pen.right <= m.box.right && m.count.right <= m.box.right, 'controls and count fit within the tab');
  assert.ok(m.box.bottom <= m.cover.top + 1 && m.title.bottom + m.metaHeight <= m.cover.top, 'the tab does not overlap the cover');
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const label = width + '-' + colorScheme;
    const topic = 'dossier-tab-' + label;
    const phone = width === 390;
    const committed = async (suffix, request) => {
      const result = await control({ operation_id: topic + '-' + suffix, topic_id: topic, ...request });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result;
    };
    const post = async (suffix, sender, body, fields = {}) => (await committed(suffix, {
      method: 'agent_message', source: 'topic', sender, body, divergence_reason: 'A distinct fixture dossier.', ...fields,
    })).message_id;
    const act = (suffix, sender, root, kind, args) => committed(suffix, {
      method: 'stack_act', sender, message_id: root, kind, args,
    });
    const reply = (suffix, root, fields = {}) => post(suffix, agent, 'A fixture reply about the restoration work.', {
      reply_to: root, reply_without_quote: 'A fixture reply about the whole dossier.', ...fields,
    });
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Restoration plans' }] });
    const longTitle = 'Restoring the community orchard with a detailed seasonal plan for volunteers and everyone working on the irrigation system';
    const long = await post('long', actor, longTitle, { read: true });
    const short = await post('short', actor, 'Orchard notes', { read: true });
    const starred = await reply('starred-reply', long, { join: true, read: true });
    const shortReply = await reply('short-reply', short, { read: true });
    await act('name', actor, long, 'stack.name', { name: longTitle });
    await act('star', actor, starred, 'message.star', { starred: true });
    for (const [key, root] of [['long', long], ['short', short]]) {
      await act(key + '-cover', actor, root, 'stack.cover', { nature: 'Tracking', stands: 'The restoration team has a plan.' });
    }
    const marked = await reply('unread-pointer', long, { addressees: [actor] });
    await control({ method: 'mark', message_ids: [marked, shortReply], marked: true, operation_id: topic + '-mark-unread' });

    const context = await browser.newContext({
      viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: 'reduce',
    });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => failures.push(label + ': ' + error.message));
      const stack = id => page.locator(`#messages > .reply-stack[data-stack="${id}"]`);
      const tab = id => stack(id).locator('.stack-head-card > .stack-head');
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await tab(long).waitFor();
      const geometry = { label, long: await measureTab(tab(long)), short: await measureTab(tab(short)) };
      measurements.push(geometry);
      await page.screenshot({ path: join(output, label + '.png') });
      try {
        assertRows(geometry.long);
        assertRows(geometry.short);
        assert.equal(geometry.long.clipped, true);
        assert.equal(geometry.long.ellipsis, 'ellipsis');
        assert.equal(geometry.short.clipped, false);
        assert.ok(geometry.long.star && geometry.long.unread);
      } catch (error) {
        failures.push(label + ': ' + error.message);
        continue;
      }

      const press = locator => phone ? locator.tap() : locator.click();
      const fold = stack(long).locator(':scope > .stack-toggle');
      const expanded = await fold.getAttribute('aria-expanded');
      await press(fold);
      await page.waitForFunction(([id, before]) =>
        document.querySelector(`[data-stack="${id}"] > .stack-toggle`).getAttribute('aria-expanded') !== before, [long, expanded]);
      await fold.press('Space');
      await page.waitForFunction(([id, before]) =>
        document.querySelector(`[data-stack="${id}"] > .stack-toggle`).getAttribute('aria-expanded') === before, [long, expanded]);

      const pen = tab(long).getByRole('button', { name: 'Rename dossier' });
      const editor = stack(long).locator('.stack-rename-input');
      if (!phone) await tab(long).hover();
      await press(pen);
      await editor.waitFor();
      assert.equal(await editor.inputValue(), longTitle);
      await editor.fill('A short-lived edit');
      await editor.press('Escape');
      await editor.waitFor({ state: 'hidden' });
      assert.equal(await tab(long).locator('.stack-name').textContent(), longTitle);
      await pen.press('Enter');
      await editor.waitFor();
      await editor.press('Escape');
      await editor.waitFor({ state: 'hidden' });

      const tools = stack(long).locator(':scope > .stack-tools');
      const pop = tools.getByRole('button', { name: 'Pop out message' });
      const window = page.locator(`#message-windows [data-window-message="${long}"]`);
      const settleClosedTab = async () => {
        if (await stack(long).getAttribute('data-head-open') === 'true')
          await press(stack(long).locator(':scope > .stack-toggle'));
        await stack(long).and(page.locator('[data-head-open=false]')).waitFor();
      };
      await settleClosedTab();
      if (phone) {
        assert.equal(await pop.isVisible(), false);
        assert.equal(await window.count(), 0);
        assertRows(await measureTab(tab(long)));
      } else {
        await tab(long).hover();
        geometry.popBefore = await measureTab(tab(long));
        assertRows(geometry.popBefore);
        assert.equal(await pop.isVisible(), true);
        assert.ok((await pop.boundingBox()).x >= geometry.popBefore.box.right, 'Pop out is beside the tab');
        assert.equal(await pop.evaluate(button => button.nextElementSibling.dataset.tool), 'menu');
        await pop.click();
        await window.locator(`.message-card[data-id="${long}"]`).waitFor();
        await window.getByRole('button', { name: 'Bring back (Esc)', exact: true }).click();
        await window.waitFor({ state: 'detached' });
        await settleClosedTab();
        await pop.waitFor();
        assertRows(await measureTab(tab(long)));
        await page.screenshot({ path: join(output, label + '-after-pop.png') });
        await page.setViewportSize({ width: 750, height: 900 });
        await pop.waitFor({ state: 'hidden' });
        await page.setViewportSize({ width, height: 900 });
        await pop.waitFor();
        await pop.press('Space');
        await window.locator(`.message-card[data-id="${long}"]`).waitFor();
        await window.getByRole('button', { name: 'Bring back (Esc)', exact: true }).click();
        await window.waitFor({ state: 'detached' });
        await settleClosedTab();
        await pop.waitFor();
        assertRows(await measureTab(tab(long)));
      }

      const unread = tab(long).locator('.stack-new-action');
      await press(unread);
      await unread.waitFor({ state: 'hidden' });
      const keyboardUnread = tab(short).locator('.stack-new-action');
      await keyboardUnread.scrollIntoViewIfNeeded();
      await keyboardUnread.press('Space');
      await keyboardUnread.waitFor({ state: 'hidden' });
      geometry.controls = { pointer: phone ? 'touch' : 'mouse', keyboard: true, popOut: phone ? 'hidden' : 'click and keyboard' };
    } catch (error) {
      failures.push(label + ': ' + error.stack);
    } finally {
      await context.close();
    }
  }
} finally {
  try {
    await browser?.close();
  } finally {
    fixture.stdin.end();
    const closed = await exit;
    await writeFile(join(output, 'result.json'), JSON.stringify({ measurements, failures, fixture: { closed, errors: errors() } }, null, 2));
    assert.equal(closed.code, 0, errors());
  }
}
assert.deepEqual(failures, []);
assert.equal(measurements.length, 4);
