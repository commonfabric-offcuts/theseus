// Item 1390. Light on a production dossier cover's authored words: stands, the payload, a wait and its default. Adapted
// from the new board's item 44 check (tests/cover_light_native.mjs at 87daf069) to production's existing cover model:
// no sections, peeks, footer or done_when line. The same fixed file runs against live (hover Light absent there: its Light
// cells are the expected reds) and the candidate. Every cell runs on a fresh page and is recorded on its own; a cell that
// asserts something is NOT lit first proves it was lit (positive precursor), so live records those as reds rather than
// passing them vacuously. Setup (fixture, Core writes, browser, the four fields with their existing quote bindings) must
// succeed first; any failure there is SETUP (exit 3), never a behavioural result.
// Run: node <this file> OUT   (cwd = the tree under test; the fixture serves that tree's web/).
// Limits (not claimed here): finger drag selection (390 Quote-tap flows are cover_quote_native's mouse-drag + tap); Return
// quotes at 390 use a fine pointer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const cells = [];
let setup = null, browser, fixture, control, exit, errors;
const diagnostics = [];
// light: true marks a cell that needs the new hover Light, so a reader of cells.json can label live's reds there as the
// expected absent-Light result and keep them apart from candidate regressions and setup.
const record = (name, ok, error, light) => {
  cells.push(ok ? { name, ok, light } : { name, ok, light, error: String(error?.stack ?? error) });
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : String(error?.stack ?? error));
};
try {
  const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
  fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  ({ control, exit, errors } = fixtureControl(fixture));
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
  const coverAct = async (root, operation, args) => {
    const result = await control({ method: 'stack_act', kind: 'stack.cover', sender: 'aim-core', message_id: root,
      operation_id: 'light-1390-' + operation, args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  // Dossier A: the four authored fields. Dossier B: a stands with a section heading, for the focused-summary cell.
  const root = await post('root', 'Field guide dossier.');
  const reply = await post('reply', 'The field guide is ready for review.', { reply_to: root, reply_without_quote: 'Fixture reply.' });
  const stands = '👋 The **trail map** is ready. The handout is with the team.';
  const text = {
    stands: { lit: '👋 The trail map is ready.', excerpt: '👋 The **trail map** is ready.', part: 'stands' },
    payload: { lit: 'Field guide preview.', excerpt: 'Field guide preview.', part: 'payload' },
    wait: { lit: 'Print the handout today?', excerpt: 'Print the handout today?', part: 'wait.0' },
    default: { lit: 'Print tomorrow morning.', excerpt: 'Print tomorrow morning.', part: 'default.0' },
  };
  let cover = await coverAct(root, 'cover', { stands, payload: { text: 'Field guide preview. Printed copies follow.', message_id: reply },
    waiting: [{ text: 'Print the handout today? The shop closes at five.', default: 'Print tomorrow morning. Nobody waits.' }] });
  const rootB = await post('root-b', 'Second dossier.');
  await post('reply-b', 'A reply under the second dossier.', { reply_to: rootB, reply_without_quote: 'Fixture reply.' });
  await coverAct(rootB, 'cover-b', { stands: '## Plan\n\nKeep these exact words.' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });

  const openPage = async (context, setupTag) => {
    const page = await context.newPage(), pageErrors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => pageErrors.push(String(error?.stack ?? error)));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const sheet = page.locator(`#messages > .reply-stack[data-stack="${root}"] > .dossier-cover`);
    const field = name => sheet.locator(`[data-cover-quote-part="${text[name].part}"]`).first();
    try { for (const name of Object.keys(text)) await field(name).waitFor(); }
    catch (error) { setup = `SETUP ${setupTag}: a cover field with its existing quote binding did not show: ${error?.stack ?? error}`; throw error; }
    const lit = () => page.evaluate(() => [...(globalThis.CSS?.highlights?.get('cover-lit-passage') ?? [])].map(range => range.toString().trim()));
    const hover = async locator => {
      await locator.scrollIntoViewIfNeeded();
      const point = await locator.evaluate(node => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let t; while ((t = walker.nextNode()) && !t.data.trim()) { /* the first authored text node */ }
        const range = document.createRange(); range.setStart(t, 0); range.setEnd(t, Math.min(2, t.length));
        const box = range.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      await page.mouse.move(point.x, point.y);
    };
    const lights = async name => { await hover(field(name)); assert.deepEqual(await lit(), [text[name].lit], `${name} is lit`); };
    return { page, pageErrors, sheet, field, lit, hover, lights };
  };
  const quoteSent = async (page, rootId, marker) => {
    let sent;
    for (let check = 0; check < 60 && !sent; check++) {
      const read = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: topic, direction: 'before', limit: 80 } });
      sent = read.items.find(item => item.body?.includes(marker));
      if (!sent) await page.waitForTimeout(100);
    }
    assert.ok(sent, 'the inline reply committed in Core');
    assert.equal(sent.reply_to, rootId);
    const source = await control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id: sent.id } } });
    assert.equal(source.quotes.length, 1);
    return source.quotes[0];
  };

  for (const width of [1280, 390]) for (const scheme of ['light', 'dark']) {
    const tag = `${width} ${scheme}`;
    // 390 here is a narrow window with a fine pointer: the pointer-hover cells. Touch has its own context below.
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
    if (scheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const cell = async (name, fn, light = true) => {
      let view;
      try { view = await openPage(context, tag); }
      catch (error) { if (!setup) setup = `SETUP ${tag} ${name}: ${error?.stack ?? error}`; throw error; }
      try { await fn(view); assert.deepEqual(view.pageErrors, [], 'no page errors'); record(`${tag}: ${name}`, true, null, light); }
      catch (error) { record(`${tag}: ${name}`, false, error, light); await view.page.screenshot({ path: join(output, `fail-${width}-${scheme}-${cells.length}.png`) }).catch(() => {}); }
      finally { await view.page.close().catch(error => diagnostics.push({ at: `page.close ${tag} ${name}`, error: String(error?.stack ?? error) })); }
    };
    try {
      await cell('nothing is lit before a pointer moves', async ({ lit }) => assert.deepEqual(await lit(), []), false);
      for (const name of (width === 390 ? ['stands'] : Object.keys(text)))
        await cell(`${width === 390 ? '390 pointer hover' : 'hover'} lights the first sentence of ${name}`, ({ lights }) => lights(name));
      await cell('Light Off: lit with Light on, then nothing lit with Light off', async ({ page, lights, hover, field, lit }) => {
        await lights('stands');
        await page.evaluate(() => { document.documentElement.dataset.pointerLight = 'off'; });
        await page.mouse.move(1, 1); await hover(field('stands'));
        assert.deepEqual(await lit(), []);
      });
      await cell('scrolling turns an existing Light out', async ({ page, lights, lit }) => {
        await lights('stands'); await page.mouse.wheel(0, 40); await page.waitForTimeout(150);
        assert.deepEqual(await lit(), []);
      });
      await cell('a modeled window blur event (dispatched, not native focus loss) turns an existing Light out', async ({ page, lights, lit }) => {
        await lights('payload'); await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        assert.deepEqual(await lit(), []);
      });
      await cell('the cover Light uses the message Light colours', async ({ sheet, lights }) => {
        await lights('stands');
        const colors = await sheet.evaluate(node => {
          const read = () => getComputedStyle(node).getPropertyValue('--pointer-lit-field').trim() || getComputedStyle(node).getPropertyValue('--lit-field').trim();
          const r = document.documentElement, out = {};
          for (const choice of ['lighter', 'middle', 'darker']) { r.dataset.lightColour = choice; out[choice] = read(); }
          return out;
        });
        assert.equal(colors.middle, '#000');
        assert.notEqual(colors.lighter, colors.middle);
        assert.notEqual(colors.darker, colors.middle);
      });
      if (width === 1280) {
        for (const name of Object.keys(text)) await cell(`Command/Control+C copies a lit ${name} exactly`, async ({ page, lights }) => {
          await lights(name);
          const copy = await page.evaluate(() => /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform || navigator.platform)) ? 'Meta+c' : 'Control+c';
          await page.evaluate(() => navigator.clipboard.writeText(''));
          await page.keyboard.press(copy);
          // Copy writes the authored excerpt (Markdown kept), not the painted text.
          await page.waitForFunction(t => navigator.clipboard.readText().then(got => got === t), text[name].excerpt, { timeout: 3000 });
        });
        await cell('baseline: a native mouse-drag selection + Return quotes exactly the selection', async ({ page, field, lit }) => {
          const [a, b] = await field('payload').evaluate(node => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let t;
            while ((t = walker.nextNode()) && !t.data.includes('Printed')) { /* the second sentence */ }
            const at = t.data.indexOf('Printed'), box = (from, to) => { const r = document.createRange(); r.setStart(t, from); r.setEnd(t, to); return r.getBoundingClientRect(); };
            const first = box(at, at + 1), last = box(at + 'Printed copies'.length - 1, at + 'Printed copies'.length);
            return [{ x: first.left + 1, y: first.top + first.height / 2 }, { x: last.right - 1, y: last.top + last.height / 2 }];
          });
          await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
          assert.equal(await page.evaluate(() => getSelection().toString()), 'Printed copies', 'the native drag selected the words');
          assert.deepEqual(await lit(), [], 'nothing lit during a selection');
          await page.keyboard.press('Enter');
          const textarea = page.locator(`#reply-${root}-composer textarea`).first();
          await textarea.waitFor();
          assert.equal(await textarea.inputValue(), '> Printed copies\n\n');
        }, false);
        await cell('baseline: a focused section heading keeps Return (it toggles; no cover quote opens)', async ({ page, lit }) => {
          const section = page.locator(`#messages > .reply-stack[data-stack="${rootB}"] > .dossier-cover .cover-section`).first();
          await section.waitFor();
          const summary = section.locator('summary');
          await summary.focus();
          const before = await section.evaluate(node => node.open);
          await page.keyboard.press('Enter');
          assert.equal(await section.evaluate(node => node.open), !before, 'Return toggled the focused heading');
          assert.equal(await page.locator('.cover-quote-attribution:visible').count(), 0, 'no cover quote opened');
          void lit;
        }, false);
        await cell('with Light: a native mouse-drag selection wins over a lit passage', async ({ page, lights, field, lit }) => {
          await lights('payload');
          const [a, b] = await field('payload').evaluate(node => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let t;
            while ((t = walker.nextNode()) && !t.data.includes('Printed')) { /* the second sentence */ }
            const at = t.data.indexOf('Printed'), box = (from, to) => { const r = document.createRange(); r.setStart(t, from); r.setEnd(t, to); return r.getBoundingClientRect(); };
            const first = box(at, at + 1), last = box(at + 'Printed copies'.length - 1, at + 'Printed copies'.length);
            return [{ x: first.left + 1, y: first.top + first.height / 2 }, { x: last.right - 1, y: last.top + last.height / 2 }];
          });
          await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
          assert.equal(await page.evaluate(() => getSelection().toString()), 'Printed copies', 'the native drag selected the words');
          assert.deepEqual(await lit(), [], 'the native selection turns the Light out');
          await page.keyboard.press('Enter');
          const textarea = page.locator(`#reply-${root}-composer textarea`).first();
          await textarea.waitFor();
          assert.equal(await textarea.inputValue(), '> Printed copies\n\n');
        });
        await cell('with Light: a focused section heading keeps Return over a lit passage', async ({ page, lights, lit }) => {
          const section = page.locator(`#messages > .reply-stack[data-stack="${rootB}"] > .dossier-cover .cover-section`).first();
          await section.waitFor();
          const summary = section.locator('summary');
          await lights('stands');
          await summary.focus();
          const before = await section.evaluate(node => node.open);
          await page.keyboard.press('Enter');
          assert.equal(await section.evaluate(node => node.open), !before, 'Return toggled the focused heading');
          assert.equal(await page.locator('.cover-quote-attribution:visible').count(), 0, 'no cover quote opened');
          void lit;
        });
        const bodies = { stands, payload: 'Field guide preview. Printed copies follow.',
          wait: 'Print the handout today? The shop closes at five.', default: 'Print tomorrow morning. Nobody waits.' };
        for (const name of Object.keys(text)) await cell(`Return quotes a lit ${name} with its root, field, revision and Unicode offsets`, async ({ page, lights }) => {
          await lights(name);
          await page.keyboard.press('Enter');
          const composer = page.locator(`#reply-${root}-composer`), textarea = composer.locator('textarea').first();
          await textarea.waitFor();
          assert.equal(await textarea.inputValue(), '> ' + text[name].excerpt + '\n\n');
          const marker = `Ready ${width} ${scheme} ${name}.`;
          await textarea.press('End'); await textarea.pressSequentially(marker);
          await composer.locator(`#reply-${root}-send`).click();
          const quote = await quoteSent(page, root, marker);
          assert.deepEqual(quote.source, { kind: 'cover', id: root, revision: cover.cover_revision, part: text[name].part });
          const body = bodies[name], start = Array.from(body.slice(0, body.indexOf(text[name].excerpt))).length;
          assert.equal(quote.start, start);
          assert.equal(quote.end, start + Array.from(text[name].excerpt).length, 'offsets count Unicode code points');
          assert.equal(quote.excerpt, text[name].excerpt);
        });
      }
      if (width === 390 && scheme === 'light') await cell('390 pointer: Return quotes a lit payload with its revision', async ({ page, lights }) => {
        await lights('payload');
        await page.keyboard.press('Enter');
        const composer = page.locator(`#reply-${root}-composer`), textarea = composer.locator('textarea').first();
        await textarea.waitFor();
        await textarea.press('End'); await textarea.pressSequentially('Ready 390.');
        await composer.locator(`#reply-${root}-send`).click();
        const quote = await quoteSent(page, root, 'Ready 390.');
        assert.deepEqual(quote.source, { kind: 'cover', id: root, revision: cover.cover_revision, part: 'payload' });
        assert.equal(quote.excerpt, text.payload.excerpt);
      });
      if (width === 390 && scheme === 'dark') await cell('a delivered new cover revision turns an existing Light out', async ({ page, lights, lit }) => {
        await lights('stands');
        const next = await coverAct(root, 'refresh', { stands: stands + ' Updated.' });
        await page.locator(`[data-cover-quote-revision="${next.cover_revision}"]`).waitFor({ timeout: 5000 });
        assert.deepEqual(await lit(), [], 'the new revision turned the Light out');
        cover = next;
      });
    } finally { await context.close(); }
    if (setup) break;
  }
  if (!setup) {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const words = page.locator(`#messages > .reply-stack[data-stack="${root}"] > .dossier-cover [data-cover-quote-part="stands"]`).first();
      try { await words.waitFor(); } catch (error) { setup = `SETUP touch: ${error?.stack ?? error}`; throw error; }
      const litCount = () => page.evaluate(() => [...(globalThis.CSS?.highlights?.get('cover-lit-passage') ?? [])].length);
      try {
        await words.tap();
        assert.equal(await litCount(), 0);
        record('390 touch: a tap on the cover words lights nothing', true, null, false);
      } catch (error) { record('390 touch: a tap on the cover words lights nothing', false, error, false); }
      try {
        const box = await words.boundingBox(), cdp = await context.newCDPSession(page);
        const at = (x, y) => [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }];
        const y = box.y + Math.min(10, box.height / 2);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(box.x + 4, y) });
        for (let step = 1; step <= 6; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(box.x + 4 + step * 6, y) });
        assert.equal(await litCount(), 0, 'no Light while a finger moves over the words');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.equal(await litCount(), 0);
        record('390 touch: a finger moving over the cover words lights nothing', true, null, false);
      } catch (error) { record('390 touch: a finger moving over the cover words lights nothing', false, error, false); }
    } finally { await context.close(); }
  }
} catch (error) {
  if (!setup) setup = `SETUP: ${String(error?.stack ?? error)}`;
} finally {
  await browser?.close().catch(error => diagnostics.push({ at: 'browser.close', error: String(error?.stack ?? error) }));
  let result = null;
  if (fixture) { fixture.stdin.end(); result = await exit; }
  const fixtureErrors = errors ? errors() : null;
  await writeFile(join(output, 'cells.json'), JSON.stringify({ setup, cells, fixture: result, fixtureErrors, diagnostics }, null, 2) + '\n');
  console.log(setup ?? `cells ${cells.filter(c => c.ok).length} pass, ${cells.filter(c => !c.ok).length} fail`);
  const fixtureClean = result && result.code === 0 && result.signal === null && fixtureErrors === '';
  if (setup || !fixtureClean) process.exit(3);
  process.exit(cells.some(c => !c.ok) ? 1 : 0);
}
