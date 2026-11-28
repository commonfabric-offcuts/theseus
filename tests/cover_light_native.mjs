// Item 1390. Light on a production dossier cover's authored words: stands, the payload, a wait and its default. Adapted
// from the new board's item 44 check (tests/cover_light_native.mjs at 87daf069) to production's existing cover model:
// no sections, peeks, footer or done_when line. Every cell is recorded on its own, so the same fixed file can run against
// live (where hover Light is absent: its Light cells are the expected reds) and the candidate. Setup must succeed on both:
// the four fields must show with their existing quote bindings before any Light cell runs; a failure there is SETUP.
// Run: node tests/cover_light_native.mjs OUT   (cwd = the tree under test; the fixture serves that tree's web/).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cells = [];
let browser, setup = null;
const cell = async (name, fn) => {
  try { await fn(); cells.push({ name, ok: true }); console.log('PASS', name); }
  catch (error) { cells.push({ name, ok: false, error: String(error?.message ?? error).slice(0, 600) }); console.log('FAIL', name, String(error?.message ?? error).split('\n')[0]); }
};
try {
  const { origin, actor } = await control({ method: 'ready' });
  const topic = 'cover-light-1390';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field guide' }] });
  const post = async (name, body, extra = {}) => {
    const result = await control({ method: 'agent_message', source: 'topic', sender: 'aim-core', join: true,
      operation_id: 'light-1390-' + name, topic_id: topic, body, addressees: [actor], intent: 'tell',
      divergence_reason: 'Independent cover Light sample.', ...extra });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const root = await post('root', 'Field guide dossier.');
  const reply = await post('reply', 'The field guide is ready for review.', { reply_to: root, reply_without_quote: 'Fixture reply.' });
  const stands = '👋 The **trail map** is ready. The handout is with the team.';
  const standsLit = '👋 The trail map is ready.', standsExcerpt = '👋 The **trail map** is ready.';
  const act = async (operation, args) => {
    const result = await control({ method: 'stack_act', kind: 'stack.cover', sender: 'aim-core', message_id: root,
      operation_id: 'light-1390-' + operation, args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  const cover = await act('cover', { stands, payload: { text: 'Field guide preview. Printed copies follow.', message_id: reply },
    waiting: [{ text: 'Print the handout today? The shop closes at five.', default: 'Print tomorrow morning. Nobody waits.' }] });
  const fields = { stands: 'stands', payload: 'payload', wait: 'wait.0', default: 'default.0' };
  const firstSentence = { stands: standsLit, payload: 'Field guide preview.', wait: 'Print the handout today?', default: 'Print tomorrow morning.' };
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const width of [1280, 390]) for (const scheme of ['light', 'dark']) {
    const phone = width < 760, tag = `${width} ${scheme}`;
    // A 390 px window with a fine pointer: the pointer-hover cells. Touch is checked in its own context below.
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
    const page = await context.newPage(), pageErrors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
      if (scheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const sheet = page.locator(`#messages > .reply-stack[data-stack="${root}"] > .dossier-cover`);
      const part = name => sheet.locator(`[data-cover-quote-part="${fields[name]}"]`).first();
      try {
        for (const name of Object.keys(fields)) await part(name).waitFor();
      } catch (error) { setup = `SETUP ${tag}: a cover field with its quote binding did not show: ${error.message}`; throw error; }
      const lit = () => page.evaluate(() => [...(globalThis.CSS?.highlights?.get('cover-lit-passage') ?? [])].map(range => range.toString().trim()));
      const hoverFirstWord = async locator => {
        await locator.scrollIntoViewIfNeeded();
        const point = await locator.evaluate(node => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let text;
          while ((text = walker.nextNode()) && !text.data.trim()) { /* the first authored text node */ }
          const range = document.createRange();
          range.setStart(text, 0); range.setEnd(text, Math.min(2, text.length));
          const box = range.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
        await page.mouse.move(point.x, point.y);
      };
      const rest = async () => { await page.mouse.move(1, 1); await page.evaluate(() => document.activeElement?.blur?.()); };
      await cell(`${tag}: nothing is lit before a pointer moves`, async () => assert.deepEqual(await lit(), []));
      for (const name of (phone ? ['stands'] : Object.keys(fields))) {
        await cell(`${tag}: ${phone ? '390 pointer hover' : 'hover'} lights the first sentence of ${name}`, async () => {
          await hoverFirstWord(part(name));
          assert.deepEqual(await lit(), [firstSentence[name]]);
        });
      }
      await cell(`${tag}: Light Off lights nothing`, async () => {
        await page.evaluate(() => { document.documentElement.dataset.pointerLight = 'off'; });
        await hoverFirstWord(part('stands'));
        assert.deepEqual(await lit(), []);
        await page.evaluate(() => { document.documentElement.dataset.pointerLight = 'on'; });
      });
      await cell(`${tag}: the cover Light uses the message Light colours`, async () => {
        const colors = await sheet.evaluate(node => {
          const read = () => getComputedStyle(node).getPropertyValue('--pointer-lit-field').trim() || getComputedStyle(node).getPropertyValue('--lit-field').trim();
          const root = document.documentElement, original = root.dataset.lightColour, out = {};
          for (const choice of ['lighter', 'middle', 'darker']) { root.dataset.lightColour = choice; out[choice] = read(); }
          if (original === undefined) delete root.dataset.lightColour; else root.dataset.lightColour = original;
          return out;
        });
        assert.equal(colors.middle, '#000');
        assert.notEqual(colors.lighter, colors.middle);
        assert.notEqual(colors.darker, colors.middle);
      });
      if (width === 1280) {
        await cell(`${tag}: Command/Control+C copies the lit passage exactly`, async () => {
          await rest();
          await hoverFirstWord(part('wait'));
          assert.deepEqual(await lit(), [firstSentence.wait]);
          const copy = await page.evaluate(() => /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform || navigator.platform)) ? 'Meta+c' : 'Control+c';
          await page.evaluate(() => navigator.clipboard.writeText(''));
          await page.keyboard.press(copy);
          await page.waitForFunction(text => navigator.clipboard.readText().then(got => got === text), firstSentence.wait, { timeout: 3000 });
        });
        await cell(`${tag}: a focused link keeps Return`, async () => {
          await rest();
          const control = sheet.locator('a[href],button').first();
          if (!await control.count()) throw Error('no focusable control on the cover');
          await control.focus();
          await hoverFirstWord(part('stands'));
          const before = await page.locator(`#reply-${root}-composer`).isVisible().catch(() => false);
          await page.keyboard.press('Enter');
          assert.equal(before, false);
          assert.equal(await page.locator('.cover-quote-attribution:visible').count(), 0, 'no cover quote opened from a focused control');
          await page.keyboard.press('Escape').catch(() => {});
          await page.goto(origin + '/?topic=' + topic); await page.locator('body[data-ready=true]').waitFor();
        });
        await cell(`${tag}: a native selection wins over the lit passage`, async () => {
          await rest();
          const words = part('payload');
          await words.evaluate(node => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let text;
            while ((text = walker.nextNode()) && !text.data.includes('Printed')) { /* the second sentence */ }
            const at = text.data.indexOf('Printed'), range = document.createRange();
            range.setStart(text, at); range.setEnd(text, at + 'Printed copies'.length);
            getSelection().removeAllRanges(); getSelection().addRange(range);
          });
          assert.deepEqual(await lit(), [], 'a native selection turns the Light out');
          await page.keyboard.press('Enter');
          const field = page.locator(`#reply-${root}-composer textarea`).first();
          await field.waitFor();
          assert.equal(await field.inputValue(), '> Printed copies\n\n');
          await page.goto(origin + '/?topic=' + topic); await page.locator('body[data-ready=true]').waitFor();
        });
        if (scheme === 'light') await cell(`${tag}: Return quotes the lit passage with its root, field, revision and Unicode offsets`, async () => {
          await rest();
          await hoverFirstWord(part('stands'));
          assert.deepEqual(await lit(), [standsLit]);
          await page.keyboard.press('Enter');
          const composer = page.locator(`#reply-${root}-composer`), field = composer.locator('textarea').first();
          await field.waitFor();
          assert.equal(await field.inputValue(), '> ' + standsExcerpt + '\n\n');
          await field.press('End');
          await field.pressSequentially('Ready to print.');
          await composer.locator(`#reply-${root}-send`).click();
          let sent;
          for (let check = 0; check < 60 && !sent; check++) {
            const read = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: topic, direction: 'before', limit: 50 } });
            sent = read.items.find(item => item.body?.includes('Ready to print.'));
            if (!sent) await page.waitForTimeout(100);
          }
          assert.ok(sent, 'the inline reply committed in Core');
          assert.equal(sent.reply_to, root);
          const source = await control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id: sent.id } } });
          assert.equal(source.quotes.length, 1);
          const [quote] = source.quotes;
          assert.deepEqual(quote.source, { kind: 'cover', id: root, revision: cover.cover_revision, part: 'stands' });
          assert.equal(quote.start, 0);
          assert.equal(quote.end, Array.from(standsExcerpt).length, 'offsets count Unicode code points (the emoji is one)');
          assert.equal(quote.excerpt, standsExcerpt);
        });
      }
      await cell(`${tag}: scrolling turns the Light out`, async () => {
        await rest();
        await hoverFirstWord(part('stands'));
        await page.mouse.wheel(0, 40); await page.waitForTimeout(150);
        assert.deepEqual(await lit(), []);
      });
      if (width === 390 && scheme === 'dark') await cell(`${tag}: a new cover revision leaves no stale lit passage`, async () => {
        await rest();
        await hoverFirstWord(part('stands'));
        const next = await act('refresh', { stands: stands + ' Updated.' });
        await page.locator(`[data-cover-quote-revision="${next.cover_revision}"]`).waitFor({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
        assert.deepEqual(await lit(), [], 'a new revision turns the Light out');
      });
      await sheet.screenshot({ path: join(output, `cover-${width}-${scheme}.png`) }).catch(() => {});
      await cell(`${tag}: no page errors`, async () => assert.deepEqual(pageErrors, []));
    } catch (error) {
      await page.screenshot({ path: join(output, `failure-${width}-${scheme}.png`) }).catch(() => {});
      if (!setup) setup = `SETUP ${tag}: ${error.message}`;
    } finally { await context.close(); }
    if (setup) break;
  }
  if (!setup) {
    // Touch negative: a phone context taps and swipes over the cover words; Light never shows for touch.
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const words = page.locator(`#messages > .reply-stack[data-stack="${root}"] > .dossier-cover [data-cover-quote-part="stands"]`).first();
      await words.waitFor();
      await cell('390 touch: a tap on the cover words lights nothing', async () => {
        await words.tap();
        assert.deepEqual(await page.evaluate(() => [...(globalThis.CSS?.highlights?.get('cover-lit-passage') ?? [])].length), 0);
      });
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(output, 'cells.json'), JSON.stringify({ setup, cells, fixture: result }, null, 2) + '\n');
  console.log(setup ? setup : `cells ${cells.filter(c => c.ok).length} pass, ${cells.filter(c => !c.ok).length} fail`);
  assert.deepEqual(result, { code: 0, signal: null });
  assert.equal(errors(), '');
  if (setup) process.exit(3);
  if (cells.some(c => !c.ok)) process.exit(1);
}
