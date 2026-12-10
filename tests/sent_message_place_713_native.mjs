import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '.*'] = process.argv.slice(2);
const reportOnly = process.argv.includes('--report-only');
const longTrial = process.argv.includes('--long');
const keyboardTrial = process.argv.includes('--keyboard-layout');
const windowLayoutTrial = process.argv.includes('--window-layout');
await mkdir(output, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const nextPaint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const measure = locator => locator.evaluate(node => {
  const box = node.getBoundingClientRect();
  const scroller = node.closest('.message-window')?.querySelector('.message-window-body');
  const port = scroller?.getBoundingClientRect();
  return { top: box.top, height: box.height, scrollTop: scroller?.scrollTop ?? scrollY,
    portTop: port?.top ?? 0, portBottom: port?.bottom ?? innerHeight };
});
const localTop = point => point.top - point.portTop;
async function dismissKeyboard(page, target, writing, label, resizeFirst) {
  const before = await measure(target);
  const layout = await page.evaluate(async resizeFirst => {
    const start = scrollY;
    delete visualViewport.height;
    const resize = () => visualViewport.dispatchEvent(new Event('resize'));
    if (resizeFirst) resize();
    const moved = new Promise(resolve => window.addEventListener('scroll', () => {
      if (!resizeFirst) resize();
      resolve();
    }, { once: true }));
    window.scrollBy(0, start > 180 ? -180 : 180);
    const scrolled = scrollY;
    await moved;
    return { start, scrolled, height: visualViewport.height };
  }, resizeFirst);
  await nextPaint(page);
  const after = await measure(target);
  console.log(JSON.stringify({ label, action: 'keyboard layout', resizeFirst, ...layout, before, after }));
  assert.ok(Math.abs(layout.scrolled - layout.start) > 10, 'the viewport change moved the page');
  assert.ok(Math.abs(localTop(after) - localTop(writing)) <= 2, 'a keyboard layout scroll keeps the sent card in place');
  await page.screenshot({ path: join(output, label + '-after-keyboard.png') });
}
const command = (request, kind) => request.url().endsWith('/api/command') &&
  request.method() === 'POST' && request.postDataJSON()?.kind === kind;
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['bookends', 'paper']) {
    for (const surface of width === 1280 ? ['feed', 'window'] : ['feed']) {
      for (const order of ['arrivals-first', 'receipt-first']) {
        const label = [width, look, surface, order].join('-');
        if (!new RegExp(selected).test(label)) continue;
        const topic = 'sent-place-' + label;
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop planning' }] });
        let serial = 0;
        const post = async (body, { reply, arrival = false } = {}) => (await commit({
          method: 'agent_message', sender: agent, operation_id: topic + '-' + ++serial,
          topic_id: topic, source: 'topic', join: true, whole_topic: true, read: !arrival, body,
          post_args: reply ? { reply_to: reply, reply_without_quote: 'Continue the workshop notes.',
            ...(arrival ? { addressees: [actor], intent: 'tell' } : {}) } : {
            divergence_reason: 'A separate workshop note.',
          },
        })).message_id;
        const paragraphs = text => Array.from({ length: 8 }, (_, n) => text + ' ' + n).join('\n\n');
        for (let n = 0; n < 5; n++) await post(paragraphs('Another workshop note ' + n));
        const above = await post(paragraphs('Signs and direction notes'));
        await post('Previous signs discussion.', { reply: above });
        const root = await post('Plans for the workshop');
        const predecessor = await post(paragraphs('Earlier plans'), { reply: root });
        await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
          operation_id: topic + '-cover', args: { nature: 'Tracking', stands: 'The workshop has its own cover.' } });
        // The press stays in the middle of a real scroll range even if the
        // active dossier folds and loses height in the middle of publication.
        for (let n = 0; n < 3; n++) await post(paragraphs('More workshop notes ' + n));
        const context = await browser.newContext({ viewport: { width, height: 940 },
          hasTouch: width === 390, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
        const page = await context.newPage();
        page.setDefaultTimeout(9000);
        const faults = [], writes = [];
        page.on('pageerror', error => faults.push(error.message));
        page.on('request', request => {
          if (request.url().endsWith('/api/command') && request.method() === 'POST') writes.push(request.postDataJSON()?.kind);
        });
        let releaseReceipt;
        const confirmation = new Promise(resolve => { releaseReceipt = resolve; });
        try {
          await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
          await page.goto(origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          const feed = page.locator('#messages');
          const dossier = feed.locator(`.reply-stack[data-stack="${root}"]`);
          const source = dossier.locator(`.message-card[data-id="${root}"]`);
          const panel = page.locator(`.message-window[data-window-message="${root}"]`);
          if (surface === 'window') {
            await source.hover();
            await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
            const header = await panel.locator('.message-window-header').boundingBox();
            await page.mouse.move(header.x + 5, header.y + 12);
            await page.mouse.down();
            await page.mouse.move(header.x + 5, 46, { steps: 8 });
            await page.mouse.up();
            await panel.getByRole('button', { name: 'Reply', exact: true }).click();
          } else {
            await source.locator(':scope > .message-preview').click();
          }
          const field = page.locator(`#reply-${root}-writing-body`);
          const long = longTrial && surface === 'feed' && order === 'receipt-first';
          await field.fill(long
            ? Array.from({ length: 300 }, (_, index) => 'Workshop note ' + (index + 1)).join('\n')
            : 'Please keep my reply in place.');
          const send = page.locator(`#reply-${root}-send`);
          await send.locator('xpath=self::*[not(@disabled)]').waitFor();
          if (keyboardTrial) {
            assert.equal(width, 390, 'use a phone viewport for the keyboard layout check');
            // Playwright has no system keyboard. Vary the visual viewport's
            // height with the layout viewport unchanged, as on Safari.
            await page.evaluate(() => {
              Object.defineProperty(visualViewport, 'height', { configurable: true, value: innerHeight - 300 });
              visualViewport.dispatchEvent(new Event('resize'));
            });
          }
          if (long) {
            await page.locator(`#reply-${root}-save-state[data-save=saved]`).waitFor({ state: 'attached' });
            await send.click({ trial: true });
          }
          await nextPaint(page);
          const writing = field.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " field-box ")][1]');
          const before = await measure(writing);
          if (surface === 'window') await page.screenshot({ path: join(output, label + '-before-send.png') });
          let received;
          const sent = new Promise(resolve => { received = resolve; });
          await page.route('**/api/command', async route => {
            if (!command(route.request(), 'message.send')) return route.continue();
            const response = await route.fetch();
            received(await response.json());
            if (order === 'arrivals-first') await confirmation;
            await route.fulfill({ response });
          });
          const sending = page.waitForRequest(request => command(request, 'message.send'));
          if (long) await send.click();
          else await field.press('Meta+Enter');
          await sending;
          const receipt = await sent;
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          const id = receipt.result.message_id;
          const rendered = `.message-card[data-id="${id}"]:visible, [data-pending-question="${id}"]:visible`;
          const anywhere = page.locator(rendered);
          const target = (surface === 'window' ? panel : feed).locator(rendered);
          const pending = page.locator('[data-pending-send]:visible');
          const pendingHere = (surface === 'window' ? panel : feed).locator('[data-pending-send]:visible');
          if (order === 'arrivals-first') await pending.waitFor();
          const atHandoff = await pending.count() ? await measure(pending.first()) : null;
          const handoffInScope = await pendingHere.count() === 1;
          if (keyboardTrial && order === 'arrivals-first') await dismissKeyboard(page, pendingHere, before, label, false);
          if (order === 'receipt-first') {
            await anywhere.waitFor({ timeout: 4500 }).catch(error => {
              if (!reportOnly) throw error;
            });
          }
          const earlier = await post(paragraphs('Other dossier moved above Send'), { reply: above, arrival: true });
          const same = await post(paragraphs('New notes in this dossier'), { reply: predecessor, arrival: true });
          await feed.locator(`.message-card[data-id="${earlier}"]`).waitFor({ state: 'attached' });
          await page.locator(`.message-card[data-id="${same}"]`).waitFor({ state: 'attached' });
          await nextPaint(page);
          const beforeReceipt = order === 'arrivals-first' && await pendingHere.count()
            ? await measure(pendingHere) : await anywhere.count() ? await measure(anywhere) : null;
          releaseReceipt();
          await anywhere.waitFor({ timeout: 4500 }).catch(error => {
            if (!reportOnly) throw error;
          });
          await pending.waitFor({ state: 'hidden', timeout: 4500 }).catch(error => {
            if (!reportOnly) throw error;
          });
          await nextPaint(page);
          const placed = await anywhere.count() ? await measure(anywhere) : null;
          const fold = await dossier.locator(':scope > .stack-toggle').evaluateAll(nodes => nodes[0]?.dataset.state ?? null);
          const wasInScope = await target.count() === 1;
          const hidden = placed ? null : await page.evaluate(id =>
            [...document.querySelectorAll(`[data-id="${id}"]`)].map(node => ({
              className: node.className, hidden: node.hidden, text: node.innerText.slice(0, 100),
            })), id);
          const pendingAfter = await pending.count() ? await measure(pending.first()) : null;
          const result = { label, before, atHandoff, handoffInScope, beforeReceipt, placed, fold, wasInScope, hidden, pendingAfter };
          console.log(JSON.stringify(result));
          await page.screenshot({ path: join(output, label + '.png') });
          if (!reportOnly) {
            if (order === 'arrivals-first') {
              assert.ok(handoffInScope && Math.abs(localTop(atHandoff) - localTop(before)) <= 2, JSON.stringify(result));
            }
            assert.ok(wasInScope, 'the sent card belongs to the composer’s scroll surface');
            assert.ok(Math.abs(localTop(placed) - localTop(before)) <= 2, JSON.stringify(result));
            if (beforeReceipt) {
              assert.ok(Math.abs(localTop(beforeReceipt) - localTop(before)) <= 2, JSON.stringify(result));
            }
            if (surface === 'window') {
              const words = await measure(target.getByText('Please keep my reply in place.', { exact: true }));
              assert.ok(words.top + Math.min(16, words.height) <= words.portBottom, 'the text of the sent reply is visible inside its window');
            }
            if (long) {
              assert.match(await target.textContent(), /Workshop note 300/);
              await page.screenshot({ path: join(output, label + '-before-release.png') });
              await page.keyboard.press('Shift');
              await nextPaint(page);
              const released = await measure(target);
              assert.ok(Math.abs(localTop(placed) - localTop(released)) <= 2, 'releasing the long reply alone leaves its card in place');
              await page.screenshot({ path: join(output, label + '-after-release.png') });
              console.log(JSON.stringify({ label, action: 'long reply release', before: placed, after: released }));
            }

            const lateTrial = width === 1280 && look === 'bookends' && order === 'receipt-first';
            if (lateTrial) {
              // Let a later arrival and cover change paint while the writer
              // is still reading where they sent.
              await page.waitForTimeout(5000);
              const later = await post(paragraphs('A later workshop update'), { reply: root, arrival: true });
              await page.locator(`[data-id="${later}"]`).first().waitFor({ state: 'attached' });
              await nextPaint(page);
              assert.ok(Math.abs(localTop(await measure(target)) - localTop(before)) <= 2, 'a later reply leaves the sent card in place');
              if (surface === 'feed') {
                const stands = paragraphs('The workshop plan changed after Send.');
                await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
                  operation_id: topic + '-cover-refresh', args: { nature: 'Tracking', stands } });
                await dossier.locator('.dossier-cover').getByText('The workshop plan changed after Send.', { exact: true }).waitFor();
              }
              await page.waitForTimeout(5000);
              assert.ok(Math.abs(localTop(await measure(target)) - localTop(before)) <= 2, 'the hold survives ten seconds and a cover repaint');
            }
            if (keyboardTrial && order === 'receipt-first') await dismissKeyboard(page, target, before, label, true);
            if (windowLayoutTrial) {
              const body = panel.locator('.message-window-body');
              await body.evaluate(port => {
                const above = port.ownerDocument.createElement('div');
                above.dataset.testWindowRow = '';
                above.style.cssText = 'flex:none;height:320px;overflow-anchor:none';
                port.prepend(above);
              });
              await nextPaint(page);
              const layout = await body.evaluate(port => {
                const row = port.querySelector('[data-test-window-row]');
                const before = port.scrollTop;
                const anchor = getComputedStyle(port).overflowAnchor;
                row.style.height = '416px';
                return { before, after: port.scrollTop, anchor };
              });
              await nextPaint(page);
              // This second change leaves the writing hold as the only
              // positioning owner, so browser anchoring cannot hide its loss.
              await body.evaluate(port => {
                port.style.overflowAnchor = 'none';
                port.querySelector('[data-test-window-row]').style.height = '488px';
              });
              await nextPaint(page);
              const after = await measure(target);
              console.log(JSON.stringify({ label, action: 'window layout', layout, before, placed, after }));
              assert.equal(layout.anchor, 'auto');
              assert.ok(layout.after - layout.before > 80, 'Chromium anchored the window during layout');
              assert.ok(Math.abs(localTop(after) - localTop(before)) <= 2, 'window layout keeps the sent card in place');
              await page.screenshot({ path: join(output, label + '-after-layout.png') });
              await body.evaluate(port => { port.style.removeProperty('overflow-anchor'); });
              await nextPaint(page);
            }
            if (keyboardTrial || windowLayoutTrial || lateTrial || engine === 'webkit' && look === 'bookends' && order === 'receipt-first') {
              const scrollSurface = surface === 'feed' ? feed : panel.locator('.message-window-body');
              const beforeScroll = await measure(target);
              const offsets = await scrollSurface.evaluate((element, { feed, layout }) => {
                const port = feed ? element.ownerDocument.scrollingElement : element;
                const before = port.scrollTop, end = port.scrollHeight - port.clientHeight;
                port.scrollBy(0, end - before > 60 ? 120 : -60);
                // Run the repaint observer before the browser delivers scroll.
                if (layout) element.setAttribute('data-test-scroll', '');
                return { before, end, moved: port.scrollTop };
              }, { feed: surface === 'feed', layout: keyboardTrial || windowLayoutTrial });
              await nextPaint(page);
              const moved = await measure(target);
              if (keyboardTrial || windowLayoutTrial) console.log(JSON.stringify({ label, action: 'ordinary scroll', offsets, moved }));
              assert.ok(Math.abs(offsets.moved - offsets.before) > 10, 'the scroll port had room to move');
              assert.ok(Math.abs(localTop(moved) - localTop(before)) > 10, 'a scroll with no input event releases the hold');
              if (windowLayoutTrial) {
                assert.ok(Math.abs(localTop(moved) - localTop(beforeScroll) + offsets.moved - offsets.before) <= 2,
                  'removing temporary room preserves the reader’s scroll distance');
              }
              await page.screenshot({ path: join(output, label + '-after-scroll.png') });
              const changed = await post('An update after the reader scrolled.', { reply: predecessor, arrival: true });
              await page.locator(`[data-id="${changed}"]`).first().waitFor({ state: 'attached' });
              await nextPaint(page);
              if (await target.count()) {
                const after = await measure(target);
                if (keyboardTrial || windowLayoutTrial) console.log(JSON.stringify({ label, action: 'ordinary scroll after arrival', before, moved, after }));
                assert.ok(Math.abs(localTop(after) - localTop(before)) > 10, 'a later repaint cannot take back the reader’s scroll');
                if (windowLayoutTrial) assert.equal(after.scrollTop, moved.scrollTop, 'the next arrival keeps the window’s scroll offset');
              }
            }

            if (width === 1280 && look === 'paper' && surface === 'feed' && order === 'arrivals-first') {
              await target.press('Enter');
              const edit = page.locator('.message-edit-in-card textarea');
              await edit.fill('The workshop notes are complete.');
              await nextPaint(page);
              const editTop = await measure(edit);
              const saving = page.waitForResponse(response => command(response.request(), 'message.edit'));
              await edit.press('Meta+Enter');
              assert.equal((await (await saving).json()).status, 'committed');
              await target.getByText('The workshop notes are complete.', { exact: true }).waitFor();
              await nextPaint(page);
              const edited = await measure(target);
              console.log(JSON.stringify({ label, action: 'edit', before: editTop, placed: edited }));
              assert.ok(Math.abs(localTop(edited) - localTop(editTop)) <= 2, 'saving an inline edit keeps its top');

              const pencil = page.locator('#inline-writing-body');
              await pencil.fill('A new dossier for the workshop roster.');
              await nextPaint(page);
              const pencilBox = pencil.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " field-box ")][1]');
              const newTop = await measure(pencilBox);
              const sendingNew = page.waitForResponse(response => command(response.request(), 'message.send'));
              await pencil.press('Meta+Enter');
              const newReceipt = await (await sendingNew).json();
              assert.equal(newReceipt.status, 'committed');
              const newCard = feed.locator(`.message-card[data-id="${newReceipt.result.message_id}"]:visible`);
              await newCard.waitFor();
              await nextPaint(page);
              const placedNew = await measure(newCard);
              console.log(JSON.stringify({ label, action: 'new dossier', before: newTop, placed: placedNew }));
              assert.ok(Math.abs(localTop(placedNew) - localTop(newTop)) <= 2, 'the new dossier keeps the pencil’s top');
            }
          }
          assert.deepEqual(faults, []);
        } catch (error) {
          console.error(JSON.stringify({ label, faults, writes }));
          await page.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
          throw error;
        } finally {
          releaseReceipt();
          await context.close();
        }
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
