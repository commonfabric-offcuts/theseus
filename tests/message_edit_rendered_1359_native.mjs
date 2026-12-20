// Run with AIM_PLAYWRIGHT_CORE, AIM_CHROME and AIM_EDIT_ENGINE=chromium|webkit.
// A real card and real Core session, including the view seen by the agent.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, filter = '.'] = process.argv.slice(2);
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_EDIT_ENGINE === 'webkit' ? webkit : chromium;
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const original = '**Trip notes** for Friday.\n\n- Pack a lunch\n- Bring a map';
const font = node => {
  const style = getComputedStyle(node);
  return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.letterSpacing, node.getBoundingClientRect().width];
};
let browser;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    const key = width + '-' + look, topic = 'edit-card-' + key;
    if (!new RegExp(filter).test(key)) continue;
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 950 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const page = await context.newPage(), problems = [], acts = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', e => problems.push(e.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/command') return;
      const command = request.postDataJSON();
      if (command.kind.startsWith('message.edit')) acts.push(command.kind);
    });
    try {
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trip planning' }] });
      const message = async (sender, body) => (await commit({ method: 'agent_message', sender,
        topic_id: topic, operation_id: topic + '-' + sender, join: true, whole_topic: true, read: true,
        body, post_args: { divergence_reason: 'Two independent notes for this trip.' } })).message_id;
      const other = await message(agent, 'The station opens early.');
      const id = await message('person', original);
      const source = who => control({ method: 'agent_view', actor: who, name: 'source',
        args: { source_ref: { kind: 'message', id } } });
      assert.equal((await source(agent)).body, original);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator('#messages .message-card[data-id="' + id + '"]');
      const words = card.locator(':scope > .message-preview');
      const field = card.getByRole('textbox', { name: 'Your message' });
      const value = () => field.evaluate(el => el.value);
      const caret = () => field.evaluate(el => [el.selectionStart, el.selectionEnd]);
      const button = name => card.getByRole('button', { name, exact: true });
      const press = target => phone ? target.tap() : target.click();
      const undo = button('Undo'), redo = button('Redo'), done = button('Done');
      const open = async () => {
        await words.click({ button: 'right' });
        await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
        await field.waitFor();
        assert.equal(await field.evaluate(el => el.isContentEditable && document.activeElement === el), true);
        assert.equal(await page.locator('#reader[open]').count(), 0);
        assert.equal(await field.locator('strong').textContent(), 'Trip notes');
        assert.equal(await field.locator('.md-item').count(), 2);
        assert.deepEqual(await field.evaluate(el => [getComputedStyle(el).outlineWidth, getComputedStyle(el).outlineStyle]), ['2px', 'solid']);
        assert.equal(await undo.isDisabled(), true);
        assert.equal(await redo.isDisabled(), true);
      };
      const bylineTools = page.locator('.reply-stack[data-unframed=true]').filter({ has: page.locator('.message-card[data-id="' + id + '"]') }).locator(':scope > .stack-tools');
      assert.equal(await bylineTools.isVisible(), true);
      const before = await words.evaluate(font);
      await open();
      assert.deepEqual(await field.evaluate(font), before);
      assert.equal(await value(), original);
      assert.equal(await card.locator('.message-edit-status').textContent(), 'Editing in place · saved as you type');
      assert.equal(await done.innerText(), phone ? 'Done' : 'Done ⌘↵');
      assert.equal(await card.locator('.message-edit-hint').isVisible(), !phone);
      assert.equal(await bylineTools.isVisible(), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (phone) for (const control of [undo, redo, done, button('Cancel')]) {
        const { width, height } = await control.boundingBox();
        assert.ok(width >= 44 && height >= 44);
      }
      const held = await source(agent);
      assert.equal(held.withheld, true);
      assert.equal(held.body, '');
      await page.screenshot({ path: join(output, key + '-open.png'), caret: 'initial' });
      // Exercise an actual composing keyboard on the integrated Chromium
      // card. WebKit has no matching protocol. Device Safari is checked separately.
      if (engine === chromium) {
        const cdp = await context.newCDPSession(page);
        for (const [preview, text] of [['とうきょう', '東京駅'], ['beijing', '北京']]) {
          await cdp.send('Input.imeSetComposition', { text: preview, selectionStart: preview.length, selectionEnd: preview.length });
          assert.equal(await value(), original);
          assert.equal(await undo.isDisabled(), true);
          await cdp.send('Input.insertText', { text });
          assert.equal(await value(), original + text);
          assert.deepEqual(await caret(), [original.length + text.length, original.length + text.length]);
          await press(undo);
          assert.equal(await value(), original);
          assert.deepEqual(await caret(), [original.length, original.length]);
        }
        await cdp.detach();
      }
      await field.press('Alt+ArrowUp');
      assert.equal(await value(), original.replace('Pack a lunch\n- Bring a map', 'Bring a map\n- Pack a lunch'));
      await field.press('Alt+ArrowDown');
      assert.equal(await value(), original);
      await page.keyboard.insertText(' @fixture-not');
      const choices = card.getByRole('listbox', { name: 'People to mention' });
      await choices.waitFor();
      await field.press('Escape');
      assert.equal(await choices.isVisible(), false);
      assert.equal(await field.isVisible(), true);
      await field.press('e');
      await choices.waitFor();
      const query = await value(), queryCaret = await caret();
      await field.press('Enter');
      const picked = original + ' @' + agent + ' ';
      assert.equal(await value(), picked);
      await press(undo);
      assert.equal(await value(), query);
      assert.deepEqual(await caret(), queryCaret);
      await press(redo);
      assert.equal(await value(), picked);
      const draft = page.waitForResponse(response => {
        if (new URL(response.url()).pathname !== '/api/command') return false;
        const command = response.request().postDataJSON();
        return command.kind === 'message.edit_draft' && command.args.body === picked + 'today';
      });
      await page.keyboard.insertText('today');
      assert.equal((await (await draft).json()).status, 'committed');
      await commit({ method: 'agent_edit', sender: agent, operation_id: topic + '-incoming',
        message_id: other, body: 'The station opens at eight.' });
      await page.locator('#messages .message-card[data-id="' + other + '"]').getByText('at eight.', { exact: false }).first().waitFor();
      assert.equal(await value(), picked + 'today');
      assert.equal((await source(agent)).withheld, true);
      assert.equal((await source(actor)).body, original);
      await page.screenshot({ path: join(output, key + '-incoming.png'), caret: 'initial' });
      await field.press('Escape');
      await field.waitFor({ state: 'detached' });
      assert.equal((await source(actor)).body, original);
      await open();
      assert.equal(await value(), picked + 'today');
      await field.press('Meta+Enter');
      await field.waitFor({ state: 'detached' });
      assert.equal((await source(agent)).body, picked + 'today');
      await words.getByText('today', { exact: false }).first().waitFor();
      await open();
      await press(done);
      await field.waitFor({ state: 'detached' });
      assert.equal(await bylineTools.isVisible(), true);
      assert.equal((await source(agent)).withheld, false);
      assert.equal((await source(actor)).revision, 2);
      assert.equal(acts.filter(kind => kind === 'message.edit_open').length, 3);
      assert.equal(acts.filter(kind => kind === 'message.edit').length, 1);
      assert.equal(acts.filter(kind => kind === 'message.edit_close').length, 1);
      // Repainting Markdown replaces the native selection. A long draft
      // must still show the caret after an insertion and after reopening.
      // At the end of a link, rule or fence the browser can expose a
      // zero-height range. Check the actual bottom of the final block too.
      const [suffix, selector] = {
        '1440-paper': ['\n\n```\n' + 'long example\n'.repeat(60) + '```', '.md-pre'],
        '1440-black': ['', null],
        '390-paper': ['\nSee [the station map](https://example.com)', '.words-link[contenteditable=false]'],
        '390-black': ['\n\n---', '.md-rule'],
      }[key];
      const checkVisibleCaret = async () => {
        if (selector) assert.equal(await field.locator(selector).count(), 1);
        const place = await field.evaluate(async el => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const caret = getSelection().getRangeAt(0).getBoundingClientRect();
          const last = el.lastElementChild.getBoundingClientRect();
          // Sample inside the final line, away from rounded block corners.
          const top = caret.height ? caret.top : last.bottom - Math.min(16, last.height);
          const bottom = caret.height ? caret.bottom : last.bottom;
          const x = caret.height ? caret.left : last.left + last.width / 2;
          const hit = document.elementFromPoint(x, (top + bottom) / 2);
          return { top, bottom, height: innerHeight, last: el.lastElementChild.className,
            visible: el.contains(hit), hit: hit?.className };
        });
        assert.ok(place.visible && place.top >= 0 && place.bottom <= place.height + 1, JSON.stringify(place));
        console.log(key, selector ?? 'text', 'caret bottom', place.bottom, 'viewport', place.height);
      };
      await open();
      const more = '\nA second stop on the way.'.repeat(38) + suffix;
      await page.keyboard.insertText(more);
      const end = (picked + 'today' + more).length;
      assert.deepEqual(await caret(), [end, end]);
      await checkVisibleCaret();
      await field.press('Escape');
      await field.waitFor({ state: 'detached' });
      await open();
      assert.equal(await value(), picked + 'today' + more);
      assert.deepEqual(await caret(), [end, end]);
      await checkVisibleCaret();
      await field.press('Escape');
      await field.waitFor({ state: 'detached' });
      assert.deepEqual(problems, []);
      console.log(key, 'passed', acts.join(' '));
    } catch (error) {
      await page.screenshot({ path: join(output, key + '-failure.png') });
      console.error(key, problems, acts);
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
