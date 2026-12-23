// The topic's real fold gesture, hover styling and reading boxes on two viewport sizes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

// Isolate a first tap without prior focus, for example with OUTPUT webkit-390-light --unlit-middle.
const [output, select = '', mode] = process.argv.slice(2);
const unlitMiddle = mode === '--unlit-middle';
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const observations = [];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live'],
  { env: { ...process.env, THESEUS_DELEGATED_ACTS: '1' } });
const fixture = fixtureControl(child);
try {
  const { origin, actor, agent } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'actor_name', actor_id: agent, name: 'Al' });
  for (const [engine, launcher, width] of [['chromium', chromium, 1280], ['webkit', webkit, 390]]) {
    const themes = ['light', 'dark'].filter(theme => `${engine}-${width}-${theme}`.includes(select));
    if (!themes.length) continue;
    const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const colorScheme of themes) {
        const id = `${engine}-${width}-${colorScheme}`;
        const phone = width === 390;
        const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme, hasTouch: phone });
        const releases = new Map();
        try {
          let page = await context.newPage();
          page.setDefaultTimeout(10_000);
          await page.clock.install();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          const topic = `dossier-card-fold-${id}`;
          await fixture.control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
          const send = async (label, parent, destination = topic) => {
            const text = Array.from({ length: 75 }, (_, index) => `${label} paragraph ${index} for the workshop.`).join('\n\n');
            const receipt = await fixture.control({ method: 'agent_message', operation_id: `${topic}-${label}`,
              topic_id: destination, source: 'topic', sender: agent, join: true, body: text,
              ...(parent ? { reply_to: parent, reply_without_quote: 'Add to the workshop record.', addressees: [actor], intent: 'tell' }
                : { divergence_reason: 'An isolated workshop dossier.' }) });
            assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
            return receipt.result.message_id;
          };
          const first = await send('First'), middle = await send('Middle', first), last = await send('Last', first);
          const pendingReads = new Map([first, last].map(message => [message,
            new Promise(resolve => releases.set(message, resolve))]));
          await page.route('**/api/view', async route => {
            const request = route.request(), view = request.postDataJSON();
            // Opening the menu or composer can request a foreground read
            // while the background read waits. Keep both offline until
            // the recovery action so the excerpt and Retry remain testable.
            if (!unlitMiddle && view?.name === 'source') {
              const message = view.args.source_ref.id;
              await pendingReads.get(message);
              if (pendingReads.has(message)) return route.abort();
            }
            await route.continue();
          });
          await page.goto(`${origin}/?topic=${topic}`);
          await page.locator('body[data-ready=true]').waitFor();
          const toggle = page.locator(`#messages .reply-stack[data-stack="${first}"] > .stack-toggle`);
          if (await toggle.getAttribute('data-state') !== 'open') await (phone ? toggle.tap() : toggle.click());
          const card = message => page.locator(`#messages .message-card[data-id="${message}"]`);
          const words = message => card(message).locator(':scope > .message-preview');
          const header = message => card(message).locator(':scope > .message-fold-header');
          const option = page.locator('.message-menu-list [data-menu-key="Show full message"]');
          const menu = message => header(message).click({ button: 'right', position: { x: 14, y: 8 } });
          const geometry = message => card(message).evaluate(node => {
            const preview = node.querySelector(':scope > .message-preview');
            return { max: getComputedStyle(node).maxHeight, previewMax: getComputedStyle(preview).maxHeight,
              height: node.clientHeight, overflow: node.scrollHeight - node.clientHeight, endpoint: node.dataset.dossierEnd ?? null };
          });
          const showAll = message => card(message).getByRole('button', { name: 'Show all', exact: true });
          const expandMiddle = async () => {
            await (phone ? showAll(middle).tap() : showAll(middle).click());
            await words(middle).getByText('Middle paragraph 74 for the workshop.', { exact: true }).waitFor();
            const { overflow } = await geometry(middle);
            assert.ok(overflow <= 1, `${id}: Show all left ${overflow} px clipped`);
          };
          if (unlitMiddle) {
            // Run independently of the retry and fold cases, including on releases
            // that predate the retry UI. Wait only for the two ends to settle.
            for (const message of [first, last]) {
              await header(message).scrollIntoViewIfNeeded();
              await card(message).and(page.locator('[data-whole="shown"]')).waitFor();
            }
            assert.equal((await geometry(middle)).endpoint, null);
            assert.equal(await card(middle).evaluate(node => node.classList.contains('lit') || node.hasAttribute('data-whole')), false);
            await expandMiddle();
            observations.push({ id, unlitMiddle: true });
            console.log(id, 'unlit middle passed');
            continue;
          }
          const retryEnd = async (message, fromMenu) => {
            const sourceOfEnd = request => request.url().endsWith('/api/view') &&
              request.postDataJSON()?.args?.source_ref?.id === message;
            const failedRead = page.waitForEvent('requestfailed', request =>
              sourceOfEnd(request) && request.headers()['x-aim-read-class'] === 'foreground');
            releases.get(message)();
            await failedRead;
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.equal(await card(message).getAttribute('data-whole'), null, `${id}: the end still shows its excerpt`);
            assert.equal(await showAll(message).isVisible(), false, id);
            for (const delay of [2000, 8000, 30000]) {
              const retry = page.waitForEvent('requestfailed', request =>
                sourceOfEnd(request) && request.headers()['x-aim-read-class'] === 'background');
              await page.clock.fastForward(delay + 100);
              await retry;
              await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            }
            await card(message).getByRole('button', { name: 'Retry', exact: true }).waitFor();
            await showAll(message).waitFor();
            if (fromMenu) await menu(message);
            const foregroundRead = page.waitForRequest(request =>
              sourceOfEnd(request) && request.headers()['x-aim-read-class'] === 'foreground');
            const action = fromMenu ? option : showAll(message);
            pendingReads.delete(message);
            await (phone ? action.tap() : action.click());
            await foregroundRead;
          };
          await header(first).waitFor();
          await menu(first);
          await page.locator('.message-menu-list').waitFor();
          const pending = await geometry(first);
          assert.equal(pending.endpoint, 'true', id);
          assert.equal(pending.previewMax, 'none', `${id}: the end has no excerpt height cap`);
          await option.waitFor();
          assert.equal(await showAll(first).isVisible(), false, id);
          await page.keyboard.press('Escape');
          await retryEnd(first, true);

          // A foreground reply can dock while the last card's background source waits.
          const lastWords = words(last), atStart = { position: { x: 18, y: 8 } };
          await header(last).scrollIntoViewIfNeeded();
          const phoneCap = phone && await lastWords.evaluate(preview => {
            const height = preview.parentElement.getBoundingClientRect().height;
            const frame = Math.ceil(height - preview.getBoundingClientRect().height);
            return Math.min(height, frame + innerHeight * .6);
          });
          await (phone ? lastWords.tap(atStart) : lastWords.click(atStart));
          const reply = card(last).locator(`#reply-${last}-writing-body`);
          await reply.waitFor();
          assert.equal(await card(last).getAttribute('data-whole'), null, `${id}: the reply opened before the endpoint source painted`);
          await retryEnd(last);
          for (const [message, label] of [[first, 'First'], [last, 'Last']]) {
            await header(message).scrollIntoViewIfNeeded();
            await words(message).getByText(`${label} paragraph 74 for the workshop.`, { exact: true }).waitFor();
            const full = await geometry(message);
            assert.deepEqual([full.endpoint, full.max, full.previewMax], ['true', 'none', 'none'], id);
            assert.ok(full.overflow <= 1, `${id}: the ${label.toLowerCase()} card has no internal scroll`);
            await showAll(message).waitFor({ state: 'hidden' });
          }
          assert.equal((await geometry(last)).previewMax, 'none', `${id}: composing keeps the end whole`);
          await reply.press('Escape');
          await reply.waitFor({ state: 'hidden' });

          assert.equal((await geometry(middle)).endpoint, null);
          // On WebKit lighting an unselected middle card inserts Reply
          // under the finger, so settle that toolbar before tapping Show all.
          if (phone) {
            await card(middle).focus();
            await words(middle).getByText('Middle paragraph 74 for the workshop.', { exact: true }).waitFor();
          }
          await expandMiddle();

          const byline = header(middle), cue = card(middle).locator(':scope > .message-header-fold-glyph');
          await byline.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await cue.waitFor();
          await page.mouse.move(3, 3);
          const opacity = () => cue.evaluate(node => getComputedStyle(node).opacity);
          assert.equal(await opacity(), '0', id);
          await byline.hover({ position: { x: 28, y: 8 } });
          try {
            await cue.evaluate(async node => {
              await Promise.all(node.getAnimations().map(animation => animation.finished));
            });
            assert.equal(await opacity(), '0.55', id);
          } catch (error) {
            await page.screenshot({ path: join(output, `${id}-hover-failure.png`) });
            throw new Error(JSON.stringify(await cue.evaluate(node => {
              const header = node.parentElement.querySelector(':scope > .message-fold-header');
              const box = header.getBoundingClientRect();
              const hit = document.elementFromPoint(box.left + 28, box.top + 8);
              return { clear: node.hasAttribute('data-byline-clear'), hover: header.matches(':hover'),
                hit: hit?.outerHTML.slice(0, 200), header: [box.left, box.top],
                hoverPath: [...document.querySelectorAll(':hover')].map(element => element.className),
                display: getComputedStyle(node).display, opacity: getComputedStyle(node).opacity };
            })), { cause: error });
          }
          assert.match(await byline.locator('.author-name').textContent(), /^Al$/, id);
          const bar = page.getByRole('toolbar', { name: 'This message' });
          await bar.waitFor();
          assert.equal(await bar.locator('[data-act=fold]').count(), 0, id);
          const shown = await cue.evaluate(node => {
            const style = getComputedStyle(node), box = node.getBoundingClientRect();
            const cardBox = node.parentElement.getBoundingClientRect();
            const header = node.parentElement.querySelector(':scope > .message-fold-header');
            const headerBox = header.getBoundingClientRect();
            const sample = document.createElement('i');
            sample.style.color = 'var(--muted)';
            header.append(sample);
            const muted = getComputedStyle(sample).color;
            sample.remove();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { width: box.width, height: box.height, top: box.top - cardBox.top,
              center: (box.left + box.right - headerBox.left - headerBox.right) / 2,
              shade: getComputedStyle(header).backgroundColor, muted: style.color === muted,
              visibleOnCard: hit?.closest('.message-card') === node.parentElement,
              pointerEvents: style.pointerEvents, transition: style.transitionDuration,
              ariaHidden: node.getAttribute('aria-hidden'), tab: node.getAttribute('tabindex') };
          });
          const { center, top, shade, ...properties } = shown;
          assert.ok(Math.abs(center) <= 1 && Math.abs(top - 12) <= 1, JSON.stringify(shown));
          assert.notEqual(shade, 'rgba(0, 0, 0, 0)', id);
          assert.deepEqual(properties, { width: 14, height: 14, muted: true, visibleOnCard: true,
            pointerEvents: 'none', transition: '0.16s', ariaHidden: 'true', tab: null }, id);
          await page.screenshot({ path: join(output, `${id}-header.png`) });

          // A narrower surface removes the cue and restores it when the byline fits again.
          await page.setViewportSize({ width: 240, height: 844 });
          await cue.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width, height: 844 });
          await cue.waitFor({ state: 'visible' });

          await page.emulateMedia({ reducedMotion: 'reduce' });
          await words(middle).hover({ position: { x: 18, y: 8 } });
          assert.equal(await opacity(), '0', id);
          await byline.hover({ position: { x: 28, y: 8 } });
          assert.equal(await opacity(), '0.55', id);
          assert.equal(await cue.evaluate(node => getComputedStyle(node).transitionDuration), '0s', id);
          const press = { position: { x: 28, y: 8 } };
          await (phone ? byline.tap(press) : byline.click(press));
          const folded = card(middle).locator('.message-folded');
          await folded.waitFor();
          assert.equal(await cue.count(), 0, id);
          assert.equal(await card(middle).locator(':scope > .message-header-chevron').count(), 1, id);
          await folded.click({ button: 'right' });
          // The current message-only menu opens the Reader. The folded
          // row itself owns the gesture to unfold in place.
          await page.locator('.message-menu-list [data-menu-key="open-reader"]').waitFor();
          await page.keyboard.press('Escape');
          await (phone ? folded.tap() : folded.click());
          await byline.waitFor();
          await card(middle).focus();
          await page.keyboard.press('x');
          await folded.waitFor();
          await page.keyboard.press('x');
          await byline.waitFor();
          await (phone ? byline.tap(press) : byline.click(press));
          await folded.waitFor();

          const newLast = await send('New last', first);
          await page.locator(`#messages .message-card[data-id="${newLast}"][data-dossier-end]`).waitFor();
          const formerEnd = await geometry(last);
          assert.equal(formerEnd.endpoint, null, id);
          assert.ok(formerEnd.overflow > 100, `${id}: the former end uses the middle-card cap`);
          assert.equal(await card(last).getAttribute('data-full'), null, `${id}: retry did not leave a manual expansion`);
          assert.equal(await words(last).getByText('Last paragraph 74 for the workshop.', { exact: true }).count(), 1,
            `${id}: the former end keeps its loaded source`);
          if (phone) assert.ok(formerEnd.height <= phoneCap + 2, JSON.stringify({ formerEnd, phoneCap }));

          const bylineTopic = `${topic}-byline`;
          await fixture.control({ method: 'navigation_topics', topics: [{ id: bylineTopic, title: 'Delegated workshop reply' }] });
          const otherRoot = await send('Delegation test', null, bylineTopic);
          const delegated = await fixture.control({ method: 'dossier_fold_delegated', topic_id: bylineTopic, reply_to: otherRoot });
          assert.equal(delegated.status, 'committed', JSON.stringify(delegated));
          assert.deepEqual(errors, [], id);
          await page.unrouteAll({ behavior: 'wait' });
          await page.close();
          page = await context.newPage();
          page.setDefaultTimeout(10_000);
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(`${origin}/?topic=${bylineTopic}`);
          await page.locator('body[data-ready=true]').waitFor();
          const otherToggle = page.locator(`#messages .reply-stack[data-stack="${otherRoot}"] > .stack-toggle`);
          if (await otherToggle.getAttribute('data-state') !== 'open')
            await (phone ? otherToggle.tap() : otherToggle.click());
          const longCard = card(delegated.result.message_id), longHeader = header(delegated.result.message_id);
          assert.equal((await longHeader.locator('.author-name').textContent()).length, 40, id);
          assert.match(await longHeader.locator('.delegated-for').textContent(), /^for /, id);
          await longHeader.hover({ position: { x: 28, y: 8 } });
          const chevron = longCard.locator('.message-header-chevron');
          assert.equal(await chevron.evaluate(node => getComputedStyle(node).opacity), '1', id);
          assert.equal(await longCard.locator('.message-header-fold-glyph').isVisible(), false,
            `${id}: a long delegated byline leaves no room for the glyph`);
          await page.screenshot({ path: join(output, `${id}-long-byline.png`) });
          assert.deepEqual(errors, [], id);
          observations.push({ id, pending, formerEnd, shown, longBylineClear: true, resize: true,
            endForegroundRetry: true, replySourceWhole: true, middleExpanded: true,
            reducedMotion: true, headerFold: true, foldedMenu: true, rowUnfold: true, keyboardFold: true });
          console.log(id, 'passed');
        } finally {
          for (const release of releases.values()) release();
          await context.close();
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  child.stdin.end();
  await fixture.exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify(observations, null, 2) + '\n');
}
