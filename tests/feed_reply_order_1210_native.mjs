import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const headerOnly = process.env.AIM_FEED_HEADER_ONLY === '1';
const { [engine]: launcher } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;
await mkdir(output, { recursive: true });

const paragraphs = count => Array.from({ length: count }, (_, index) =>
  'Dispatch line ' + (index + 1) + ': the night crew checks the board.').join('\n\n');

async function fixtureWrite(request) {
  for (let attempt = 1; ; attempt++) {
    try { return await control(request); }
    catch (error) {
      if (attempt === 4 || error.message !== 'The selected instance is busy') throw error;
      await delay(attempt * 200);
    }
  }
}

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= 2, `${label}: ${actual} instead of ${expected}`);
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390, 320]) {
    const height = width === 1280 ? 960 : 844;
    const scenarios = ['pointer', 'typing', 'first', 'passive', 'offscreen', 'new-above'];
    if (width === 1280) scenarios.push('dock', 'header-cold-reply', 'header-cold-scroll', 'header-picture');
    if (width !== 320) scenarios.push('home-above', 'home-scroll', 'top-dossier');
    if (width !== 320) scenarios.push('header-away', 'header-hover', 'header-held-focus');
    if (width === 390) scenarios.push('new-line-scroll', 'new-line-above');
    for (const scenario of scenarios) {
      if (headerOnly && !scenario.startsWith('header-')) continue;
      const lineCase = scenario.startsWith('new-line');
      const coldCase = scenario.startsWith('header-cold-');
      const topic = `feed-order-${width}-${scenario}`;
      const observations = { width, scenario, errors: [] };
      report.cases.push(observations);
      const participants = [agent];
      if (scenario === 'first' || scenario === 'header-picture') participants.push('fixture-other-person');
      await fixtureWrite({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station transfer', participants }] });
      const post = async (tag, body, reply, sender = agent, read = false, attachments) => {
        const result = await fixtureWrite({ method: 'agent_message', operation_id: `${topic}-${tag}`,
          topic_id: topic, source: 'topic', addressees: [actor], body, sender, read, attachments,
          ...(reply ? { reply_to: reply, reply_without_quote: 'Fixture reply.' } : { divergence_reason: 'Separate dossier.' }) });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      const tail = await post('tail', paragraphs(16));
      if (coldCase) {
        for (let index = 0; index < 43; index++) await post('history-' + index, 'Earlier shift ' + index);
      }
      const low = await post('low', 'Night crew routine', null, scenario === 'first' ? 'fixture-other-person' : agent);
      if (scenario !== 'first') await post('low-reply', 'The crew reads the board first.', low, agent, lineCase);
      const high = await post('high', 'Overnight debrief');
      await post('high-reply', paragraphs(scenario === 'header-picture' ? 1 : 15), high, agent, coldCase);
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 761 && scenario !== 'header-hover',
        colorScheme: width === 390 ? 'dark' : 'light' });
      page.setDefaultTimeout(12000);
      page.on('pageerror', error => observations.errors.push(error.message));
      const dossier = id => page.locator(`#messages > .reply-stack[data-stack="${id}"]`);
      const measure = () => page.evaluate(([low, high]) => {
        const feed = document.querySelector('#messages');
        const sections = [...feed.querySelectorAll(':scope > .reply-stack')];
        const position = id => sections.find(section => section.dataset.stack === id).getBoundingClientRect().top;
        return { low: position(low), high: position(high), y: scrollY, order: sections.map(section => section.dataset.stack),
          padding: parseFloat(getComputedStyle(feed).paddingTop) };
      }, [low, high]);
      const position = async (id, top) => page.evaluate(([root, desired]) => {
        const section = [...document.querySelectorAll('#messages > .reply-stack')].find(node => node.dataset.stack === root);
        window.scrollBy({ top: section.getBoundingClientRect().top - desired, behavior: 'instant' });
      }, [id, top]);
      const newAboveLanding = async id => {
        const card = page.locator(`#messages [data-id="${id}"]`).first();
        await card.waitFor({ state: 'visible' });
        const landed = await card.evaluate(node => {
          const box = node.getBoundingClientRect();
          const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
          const viewport = window.visualViewport;
          const header = (viewport?.offsetTop ?? 0) + padding;
          const viewportBottom = viewport ? viewport.offsetTop + viewport.height : innerHeight;
          return { top: box.top, bottom: box.bottom, y: scrollY, header, viewportBottom,
            focused: node.contains(document.activeElement) };
        });
        assert.equal(landed.focused, true, 'New above focuses the new message');
        if (landed.top + landed.y >= landed.header && landed.bottom + landed.y <= landed.viewportBottom)
          assert.equal(landed.y, 0, 'New above stops at the top when the message fits there');
        else near(landed.top, landed.header + 12, 'New above brings a clipped message just below the header');
      };
      try {
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        await dossier(high).waitFor();
        await dossier(low).waitFor();
        if (scenario === 'header-picture') {
          let releaseImage;
          const imageGate = new Promise(resolve => { releaseImage = resolve; });
          await page.route('**/api/media/read', async route => {
            if (route.request().postDataJSON().media_id === `${topic}-photo-media-0`) await imageGate;
            await route.continue();
          });
          try {
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
            const lastCard = dossier(low).locator('.message-card:visible').first();
            await lastCard.evaluate(node => node.focus({ preventScroll: true }));
            assert.equal(await lastCard.evaluate(node => node === document.activeElement), true);
            const before = observations.before = await measure();
            const photo = await post('photo', 'The gate today.', high, 'fixture-other-person', false,
              [{ name: 'gate.png', png: [600, 630] }]);
            const tile = dossier(high).locator(`[data-id="${photo}"] .card-image`).first();
            await tile.waitFor({ state: 'visible' });
            const pending = await tile.boundingBox();
            releaseImage();
            await tile.and(page.locator('[data-picture-loaded]')).waitFor();
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.ok((await tile.boundingBox()).height > pending.height + 150, 'the delayed bytes expanded their real feed card');
            const after = observations.after = await measure();
            assert.equal(after.y, before.y, 'decoding an arriving reply picture leaves the header in place');
            assert.deepEqual(after.order, before.order);
            assert.equal(await lastCard.evaluate(node => node === document.activeElement), true);
            assert.deepEqual(observations.errors, []);
          } finally {
            releaseImage();
            await page.unrouteAll({ behavior: 'wait' });
          }
          continue;
        }
        if (scenario.startsWith('header-')) {
          const header = page.locator('#main > .topic-header');
          const offer = count => page.getByRole('button', { name: new RegExp(`^Read ${count} new messages? above`) });
          let heldReply;
          if (scenario === 'header-held-focus') {
            await position(low, height - 200);
            heldReply = await post('held-reply', 'A reply to the visible dossier.', low);
            await dossier(low).locator(`[data-id="${heldReply}"]`).first().waitFor({ state: 'attached' });
            assert.equal((await measure()).order[0], high, 'the reply was held before Home');
            if (width === 1280 && engine === 'chromium') await page.keyboard.press('Home');
            else await page.getByRole('button', { name: 'Back to top: Station transfer' }).click();
            await page.waitForFunction(() => scrollY === 0);
            await offer(1).waitFor();
          } else {
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          }
          const topCard = dossier(high).locator('.message-card').first();
          if (scenario === 'header-hover') {
            const point = await dossier(high).evaluate(section => {
              const selector = '.message-card, .dossier-cover';
              for (const card of section.querySelectorAll(selector)) {
                const rect = card.getBoundingClientRect();
                const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
                if (bottom - top < 12 || rect.width < 40) continue;
                for (const x of [rect.left + 22, rect.left + rect.width / 2]) {
                  const y = top + (bottom - top) / 3;
                  if (document.elementFromPoint(x, y)?.closest(selector) === card) return { x, y };
                }
              }
              return null;
            });
            assert.ok(point, 'the visible dossier has a pointer target outside its action toolbar');
            await page.mouse.move(point.x, point.y);
            // The feed only treats a pointer as a reading hold once it rests.
            await page.waitForTimeout(550);
            assert.equal(await page.evaluate(({ x, y, root }) =>
              document.elementFromPoint(x, y)?.closest('.message-card, .dossier-cover')
                ?.closest('.reply-stack')?.dataset.stack === root, { ...point, root: high }), true);
          } else {
            await page.mouse.move(2, 2);
          }
          if (heldReply) {
            assert.equal(await topCard.evaluate(node => {
              node.focus({ preventScroll: true });
              return node === document.activeElement;
            }), true);
            // Keep part of the prefix on screen while exercising the same
            // rule away from the exact document origin.
            const partial = await header.evaluate(node => Math.floor(node.getBoundingClientRect().bottom / 2));
            await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), partial);
            await page.waitForFunction(top => Math.abs(scrollY - top) <= 1, partial);
          }
          const before = observations.before = await measure();
          const prefix = await header.boundingBox();
          assert.ok(prefix.y + prefix.height > 0, 'the fixture leaves part of the header visible');
          if (coldCase) assert.equal(await dossier(tail).count(), 0, 'the old dossier was outside the initial feed');
          else assert.ok((await dossier(tail).boundingBox()).y >= height, 'the receiving dossier begins below the viewport');
          let count = heldReply ? 1 : 0;
          const expectHeld = async id => {
            await page.locator(`#messages [data-id="${id}"]`).first().waitFor({ state: 'attached' });
            const held = await measure();
            observations.held ??= [];
            observations.held.push({ ...held, count });
            assert.deepEqual(held.order, before.order, 'an arrival cannot reorder the header-visible feed');
            near(held.y, before.y, 'the reader stays at the same scroll position');
            near(held.high, before.high, 'the first dossier stays at the same screen position');
            await offer(count).waitFor();
          };
          if (coldCase) {
            const cold = await post('cold-reply', 'A reply to a dossier outside the loaded Record.', tail);
            count++;
            await expectHeld(cold);
            if (scenario === 'header-cold-scroll') {
              const delta = await page.locator('#messages').evaluate(node => Math.ceil(node.getBoundingClientRect().top) + 90);
              await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), delta);
              try {
                await page.waitForFunction(id => document.querySelector('#messages > .reply-stack')?.dataset.stack === id, tail);
              } catch (error) {
                observations.afterScroll = await measure();
                observations.headerAfterScroll = await page.evaluate(() =>
                  [...document.querySelectorAll('#main > .topic-header, #topic-target, .topic-header-bar')].map(node => ({
                    label: node.id || node.className, hidden: node.hidden, pinned: node.hasAttribute('data-pinned'),
                    top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom,
                  })));
                throw error;
              }
              const released = observations.released = await measure();
              near(released.high, before.high - delta, 'the cold dossier release keeps the reading position');
            } else {
              await offer(count).click();
              await newAboveLanding(cold);
            }
            assert.equal((await measure()).order[0], tail);
            assert.deepEqual(observations.errors, []);
            continue;
          }
          const kinds = scenario === 'header-hover' ? ['new', 'below', 'new', 'below']
            : heldReply ? ['new', 'its reply', 'its reply', 'below'] : ['below', 'new', 'its reply', 'its reply'];
          let heldRoot, tailReply;
          for (const [index, kind] of kinds.entries()) {
            const arrival = await post(`arrival-${index}`, 'Board update ' + index,
              kind === 'below' ? tail : kind === 'its reply' ? heldRoot : null);
            if (kind === 'new') heldRoot = arrival;
            if (kind === 'below') tailReply = arrival;
            count++;
            await expectHeld(arrival);
          }
          if (scenario === 'header-hover') {
            await page.mouse.move(2, 2);
            const delta = await page.locator('#messages').evaluate(node => Math.ceil(node.getBoundingClientRect().top) + 90);
            await page.mouse.wheel(0, delta);
            await page.waitForFunction(id => document.querySelector('#messages > .reply-stack')?.dataset.stack === id, tail);
            const released = observations.released = await measure();
            near(released.high, before.high - delta, 'scrolling past the header preserves the visible dossier');
          } else {
            await offer(count).click();
            const released = observations.released = await measure();
            assert.equal(released.order[0], heldReply ? tail : heldRoot, 'New above applies the saved order');
            await newAboveLanding(heldReply ? tailReply : heldRoot);
            assert.equal(released.padding, 0);
            if (scenario === 'header-away') {
              const remaining = page.getByRole('button', { name: /^Read \d+ new messages? below$/ });
              await remaining.waitFor();
              await page.locator('button.new-above:visible').waitFor({ state: 'hidden' });
              const top = (await measure()).y;
              await remaining.click();
              await page.waitForFunction(y => scrollY > y, top);
            }
          }
          assert.deepEqual(observations.errors, []);
          continue;
        }
        if (scenario === 'top-dossier') {
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await page.waitForFunction(() => scrollY === 0);
          const before = observations.before = await measure();
          const latest = await post('new-dossier', 'A new dossier at the top of the feed.');
          const offer = page.getByRole('button', { name: 'Read 1 new message above' });
          await offer.waitFor();
          const held = observations.held = await measure();
          assert.equal(held.y, 0);
          assert.deepEqual(held.order, before.order);
          near(held.high, before.high, 'a new dossier leaves the first dossier in place');
          await offer.click();
          await newAboveLanding(latest);
          assert.deepEqual(observations.errors, []);
          continue;
        }
        if (scenario === 'dock') {
          await page.locator('#open-dossiers-count').click();
          const dock = page.locator('#open-dossiers-popup[open]');
          const row = id => dock.locator(`button[data-open-dossier="${id}"]`);
          const firstRow = () => dock.locator('button[data-open-dossier]').first().getAttribute('data-open-dossier');
          const refresh = id => page.waitForResponse(async response =>
            new URL(response.url()).pathname === '/api/view' &&
            response.request().postDataJSON()?.name === 'topic_open_dossiers' &&
            (await response.json()).items?.[0]?.root_id === id);
          await row(low).waitFor();
          assert.equal(await firstRow(), high);
          await row(low).hover();
          await page.waitForFunction(id => document.querySelector(`#open-dossiers-popup button[data-open-dossier="${id}"]`)?.matches(':hover'), low);
          const dockTop = (await dock.boundingBox()).y;
          const hoverRefresh = refresh(low);
          await post('hover-reply', 'The Dock hovered over this row.', low);
          await hoverRefresh;
          await row(low).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await firstRow(), high, 'the Dock does not move a row under the pointer');
          near((await dock.boundingBox()).y, dockTop, 'the Dock keeps its screen position under the pointer');
          await dock.getByRole('heading', { name: 'Dock' }).hover();
          await row(low).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await firstRow(), high, 'the Dock also holds while the pointer is over its heading');
          await page.mouse.move(3, 3);
          await dock.locator('button[data-open-dossier]').first().and(row(low)).waitFor();
          const rowFocused = () => page.evaluate(() =>
            document.activeElement.matches('#open-dossiers-popup button[data-open-dossier]:focus-visible'));
          // Start at a known row so the check does not depend on the
          // engine's setting for including buttons in sequential Tab order.
          await row(low).evaluate(button => button.focus({ preventScroll: true, focusVisible: true }));
          await page.keyboard.press('ArrowDown');
          assert.equal(await rowFocused(), true, 'a Dock row has keyboard focus before the reply');
          const focusRefresh = refresh(high);
          await post('focus-reply', 'The Dock has a keyboard-focused row.', high);
          await focusRefresh;
          await row(high).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await firstRow(), low, 'the Dock holds its order while a row has the keyboard');
          await dock.getByRole('heading', { name: 'Dock' }).focus();
          assert.equal(await rowFocused(), false, 'keyboard focus left the Dock rows');
          await dock.locator('button[data-open-dossier]').first().and(row(high)).waitFor();
          assert.deepEqual(observations.errors, []);
          continue;
        }
        if (lineCase) {
          const line = page.locator('#messages > [data-line="new"]:not([inert])');
          const linePlace = () => line.evaluate(node => ({
            top: node.getBoundingClientRect().top, after: node.previousElementSibling?.dataset.stack,
          }));
          await line.waitFor();
          const lineTarget = scenario === 'new-line-scroll' ? 120 : height - 170;
          await line.evaluate((node, y) => window.scrollBy({ top: node.getBoundingClientRect().top - y, behavior: 'instant' }), lineTarget);
          const before = observations.beforeLine = await linePlace();
          assert.equal(before.after, high, 'the visible New line starts below the one unread dossier');
          near(before.top, lineTarget, 'the New line starts inside the screen');
          const beforeReading = await measure();
          assert.ok(beforeReading.low < height, 'the dossier below the New line is also visible');
          const reply = await post('arrival', 'The reply has its own unread mark.', low);
          await dossier(low).locator(`[data-id="${reply}"]`).first().waitFor({ state: 'attached' });
          const held = observations.heldLine = await linePlace();
          observations.afterReading = await measure();
          near(held.top, before.top, 'a live reply does not move the visible New line');
          assert.equal(held.after, high, 'the New line remains above the held dossier');
          near(observations.afterReading.low, beforeReading.low, 'the text beneath the visible New line holds');
          if (scenario === 'new-line-scroll') {
            const amount = await line.evaluate(node => node.getBoundingClientRect().bottom + 32);
            await page.mouse.move(width / 2, height / 2);
            await page.mouse.wheel(0, amount);
            await page.waitForFunction(id => document.querySelector('#messages > [data-line="new"]')?.previousElementSibling?.dataset.stack === id, low);
          } else {
            const arrival = await post('more-news', 'A reply to another dossier.', tail);
            const offer = page.getByRole('button', { name: /new messages? above/i });
            await offer.waitFor();
            await offer.click();
            const released = await measure();
            assert.deepEqual(released.order.slice(0, 3), [tail, low, high], 'New above releases the feed and line together');
            await newAboveLanding(arrival);
            assert.equal((await linePlace()).after, high, 'the New line follows the lowest unread dossier in saved order');
          }
          assert.deepEqual(observations.errors, []);
          continue;
        }
        const target = height + (scenario === 'offscreen' ? 80 : -70);
        await position(low, target);
        if (scenario === 'pointer' && width === 1280) {
          const box = await dossier(low).boundingBox();
          await page.mouse.move(box.x + 30, Math.max(box.y + 8, 0));
        }
        if (scenario === 'typing') {
          const field = dossier(low).locator('.cover-ask-field:enabled').first();
          await field.click();
          await field.pressSequentially('Draft stays put');
          await field.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          assert.equal(await field.inputValue(), 'Draft stays put');
        }
        const before = observations.before = await measure();
        const part = await dossier(low).boundingBox();
        const startsUnframed = scenario === 'first' && await dossier(low).getAttribute('data-unframed') === 'true';
        assert.ok(scenario === 'offscreen' ? part.y >= height : part.y < height && part.y + part.height > 0, 'the fixture establishes visibility before arrival');
        if (scenario === 'passive' && width === 390) await page.screenshot({ path: join(output, 'phone-before.png') });
        const reply = await post('arrival', 'Read the board at every start.', low);
        const entry = dossier(low).locator(`[data-id="${reply}"]`).first();
        await entry.waitFor({ state: 'attached' });
        const after = observations.after = await measure();
        if (scenario === 'passive' && width === 390) await page.screenshot({ path: join(output, 'phone-after.png') });
        assert.equal(after.padding, 0, 'a live reply leaves no top padding');
        if (scenario === 'offscreen') {
          assert.equal(after.order[0], low, 'the off-screen reply advances the dossier');
          near(after.high, before.high, 'the visible dossier holds while the off-screen dossier advances');
          await page.getByRole('button', { name: /new messages? above/i }).waitFor();
        } else {
          assert.deepEqual(after.order, before.order, 'the visible dossier keeps its order');
          if (startsUnframed) {
            await dossier(low).and(page.locator('[data-unframed=false]')).waitFor({ state: 'attached' });
            // The tab takes room above a peeking message. The current reading
            // dossier above it keeps its position while the frame appears.
            near(after.high, before.high, 'the reading dossier stays put when the peeking message gets a frame');
            near(after.y, before.y, 'the framed peeking message does not scroll the feed');
          } else {
            near(after.low, before.low, 'the visible dossier keeps its top');
          }
          if (scenario === 'typing') {
            const field = dossier(low).locator('.cover-ask-field:enabled').first();
            assert.equal(await field.inputValue(), 'Draft stays put');
            assert.equal(await field.evaluate(node => node === document.activeElement), true);
          }
        }
        if (scenario === 'new-above') {
          const latest = await post('more-news', 'A reply to an off-screen dossier.', tail);
          const offer = page.getByRole('button', { name: /new messages? above/i });
          await offer.waitFor();
          await offer.click();
          await dossier(tail).locator(`[data-id="${latest}"]`).first().waitFor({ state: 'attached' });
          const cleared = await measure();
          assert.deepEqual(cleared.order.slice(0, 3), [tail, low, high], 'New above restores the saved order');
          await newAboveLanding(latest);
          assert.equal(cleared.padding, 0);
        }
        if (scenario.startsWith('home-')) {
          assert.ok(after.y > 0, 'the held reply arrives partway down the feed');
          if (width === 1280 && engine === 'chromium') await page.keyboard.press('Home');
          else await page.getByRole('button', { name: 'Back to top: Station transfer' }).click();
          const offer = page.getByRole('button', { name: 'Read 1 new message above' });
          await page.waitForFunction(() => scrollY === 0);
          await offer.waitFor();
          const atHome = observations.atHome = await measure();
          assert.equal(atHome.y, 0, 'the topic header stays in view after Home');
          assert.deepEqual(atHome.order, before.order, 'the first dossier stays in place at Home');
          assert.equal(atHome.padding, 0);

          if (scenario === 'home-above') {
            await offer.click();
            assert.equal((await measure()).order[0], low, 'New above advances the held dossier');
            await newAboveLanding(reply);
          } else {
            const header = page.locator('#main > .topic-header');
            const partial = await header.evaluate(node => Math.floor(node.getBoundingClientRect().bottom / 2));
            await page.mouse.wheel(0, partial);
            await page.waitForFunction(y => Math.abs(scrollY - y) <= 1, partial);
            await page.waitForTimeout(300);
            const atHeader = observations.atHeader = await measure();
            near(atHeader.y, partial, 'stopping partway through the header leaves the page there');
            assert.deepEqual(atHeader.order, before.order);
            const clearHeader = await page.locator('#messages').evaluate(node => Math.ceil(node.getBoundingClientRect().top));
            await page.mouse.wheel(0, clearHeader + 90);
            await page.waitForFunction(id => {
              const first = document.querySelector('#messages > .reply-stack');
              return first?.dataset.stack === id;
            }, low);
            const settled = observations.afterHeader = await measure();
            near(settled.high, atHeader.high - clearHeader - 90,
              'the first dossier under the header stays in the same screen position when order settles');
            assert.equal(settled.padding, 0);
          }
        }
        if (scenario === 'passive') {
          // Scroll away and let the scroll settle, with no second message.
          await position(low, height + 80);
          const beforeRelease = await measure();
          assert.equal(beforeRelease.order[0], high, 'a scroll does not release the hold mid-gesture');
          await page.waitForFunction(id => document.querySelector('#messages > .reply-stack')?.dataset.stack === id, low);
          near((await measure()).high, beforeRelease.high, 'the reader keeps the same place after the held dossier goes off screen');
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          assert.equal((await measure()).padding, 0);
        }
        assert.deepEqual(observations.errors, []);
      } finally { await page.close(); }
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
