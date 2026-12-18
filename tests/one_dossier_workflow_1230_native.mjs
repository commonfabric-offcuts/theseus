import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { DONE_GAP, GAP } from '../web/message-fold-swipe.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
assert.ok(out);
const hidden = flags.includes('--hidden');
const quick = flags.includes('--quick');
const commandBeforeWheel = flags.includes('--command-before-wheel');
const onlyDelayedClear = flags.includes('--delayed-clear');
const onlyWidth = Number(flags.find(flag => flag.startsWith('--width='))?.slice('--width='.length));
const minWidth = Number(flags.find(flag => flag.startsWith('--min-width='))?.slice('--min-width='.length));
const onlyLook = flags.find(flag => flag.startsWith('--look='))?.slice('--look='.length);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
await mkdir(out, { recursive: true });
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cells = quick ? [[1440, 'black', 'dark'], [390, 'paper', 'light']] :
    [390, 1024, 1440].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(theme => [width, look, theme])));
  for (const [width, look, colorScheme] of cells) {
    if ((onlyWidth && onlyWidth !== width) || (minWidth && width < minWidth) || (onlyLook && onlyLook !== look)) continue;
    const key = `one-${width}-${look}-${colorScheme}`;
    const topic = key + '-main', otherTopic = key + '-other';
    const phone = width === 390;
    const delayClear = !hidden && (width === 1440 && look === 'black' && colorScheme === 'dark' ||
      phone && look === 'paper' && colorScheme === 'light');
    if (onlyDelayedClear && !delayClear) continue;
    const rich = !hidden && width === 1024 && look === 'black' && colorScheme === 'light';
    const restoredDraft = rich || phone && look === 'paper' && colorScheme === 'dark';
    const draft = 'A draft that stays with the first dossier. '.repeat(12).trim();
    if ((flags.includes('--rich-only') && !rich) || (flags.includes('--skip-rich') && rich)) continue;
    const context = await browser.newContext({ viewport: { width, height: 890 }, colorScheme,
      reducedMotion: width === 1024 ? 'no-preference' : 'reduce', hasTouch: phone, isMobile: phone });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await context.addInitScript(delayClear => {
      const send = window.fetch.bind(window);
      window.fetch = (url, options) => {
        const timing = window.dossierPaint;
        if (!timing || (timing.dispatched != null && !delayClear) ||
            url !== '/api/command' || typeof options?.body !== 'string')
          return send(url, options);
        const command = JSON.parse(options.body);
        if (command.kind !== 'stack.clear_new') return send(url, options);
        const first = timing.dispatched == null;
        if (first) timing.dispatched = performance.now();
        const order = delayClear ? (timing.clearOrder ??= []) : null;
        order?.push(['request', command.target.message_id]);
        return send(url, options).then(response => {
          if (first) timing.headers = performance.now();
          order?.push(['response', command.target.message_id]);
          return response;
        });
      };
    }, delayClear);
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const errors = [];
    let reloadArmed = false, leavingForReload = false;
    const navigationCancellations = [];
    const cancelledRead = new Set(['view', 'bootstrap'].map(name =>
      `Fetch API cannot load ${origin}/api/${name} due to access control checks.`));
    const mainNavigation = request => request.isNavigationRequest() && request.frame() === page.mainFrame();
    page.on('request', request => { if (reloadArmed && mainNavigation(request)) leavingForReload = true; });
    page.on('requestfailed', request => { if (mainNavigation(request)) leavingForReload = false; });
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) leavingForReload = false; });
    page.on('pageerror', error => {
      const first = error.stack?.split('\n', 1)[0];
      // WebKit reports leaving-document reads as page errors. Keep the
      // explicit reload boundary and exact fixture read URLs (device-evidence.md).
      if (engine === 'webkit' && leavingForReload && cancelledRead.has(first))
        navigationCancellations.push(first);
      else errors.push(error.message);
    });
    let id = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${key}-${++id}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, options = {}) => commit({
      method: 'agent_message', topic_id: topic, sender: agent, source: 'topic', read: true,
      divergence_reason: 'Independent native test dossier.', body, ...options,
    });
    await control({ method: 'navigation_topics',
      topics: [{ id: topic, title: 'Field work' }, { id: otherTopic, title: 'Other field work' }] });
    const tallNext = !hidden && width === 1024 && look === 'paper' && colorScheme === 'dark';
    const nextAtDepth = await post(tallNext
      ? 'Baseline ticket\n\n' + 'A full trail observation stays visible at the end of its dossier.\n\n'.repeat(40)
      : 'Baseline ticket', { join: true });
    let ask;
    if (!hidden) {
      ask = await post('Which trail opens first?', {
        join: true, whole_topic: true,
        post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'One waiting fixture dossier.',
          ask_wait: { root_id: null, cover_revision: 0,
            questions: [{ actor_id: actor, text: 'Which trail opens first?', options: ['North trail', 'South trail'],
              default: 'North trail', reason: null }] } },
      });
    }
    let late, folded;
    let table, picture, middle;
    if (ask) {
      folded = await post('Folded note on the trail case', { reply_to: ask.message_id,
        addressees: [actor], reply_without_quote: 'Another observation in the same test dossier.' });
      await commit({ method: 'stack_act', kind: 'message.fold', sender: actor,
        message_id: folded.message_id, args: { folded: true } });
      if (rich) {
        const cells = Array.from({ length: 12 }, (_, index) => `Column ${index + 1}`);
        const wideTable = [cells, cells.map(() => '---'), cells.map((_, index) => `LongTrailIdentifier${index + 1}`)]
          .map(row => `| ${row.join(' | ')} |`).join('\n');
        // Open the target replies by New in this large dossier so the test can
        // gesture on its actual cards without expanding unrelated runs.
        for (let index = 0; index < 78; ++index) {
          const reply = await post(index === 70 ? wideTable : `Trail observation ${index + 1}`, {
            reply_to: ask.message_id, reply_without_quote: 'Another observation in the long test dossier.',
            ...(index === 73 && { attachments: [{ name: 'Trail map.png', png: [640, 220] }] }),
          });
          if (index === 38) middle = reply.message_id;
          if (index === 70) table = reply.message_id;
          if (index === 73) picture = reply.message_id;
        }
      }
    }
    // Keep the swiped dossier and the depth fixtures out of the grouped Notices row.
    await post('Trail conditions', { reply_to: nextAtDepth.message_id,
      reply_without_quote: 'A second observation in the baseline dossier.' });
    for (let n = 0; n < (hidden ? 2 : 59); ++n) await post(`Quiet dossier ${n + 1}`, { sender: 'person' });
    if (ask) await control({ method: 'mark', operation_id: `${key}-new-on-old`,
      message_ids: [nextAtDepth.message_id, folded.message_id, table, picture, middle].filter(Boolean), marked: true });
    if (ask && restoredDraft) await commit({ method: 'private_writing', kind: 'reply', message_id: ask.message_id,
      topic_id: topic, body: draft });
    const section = root => page.locator(`#messages .reply-stack[data-dossier="${root}"]:visible`);
    const center = page.locator('#messages .reply-stack:visible');
    const put = () => page.locator('#messages button[data-center-put-away]:visible');
    const dockRow = root => page.locator(`button[data-open-dossier="${root}"]:visible`);
    const off = page.getByRole('button', { name: 'Every dossier in the feed' });
    const on = page.getByRole('button', { name: 'One dossier at a time' });
    const press = locator => phone ? locator.tap() : locator.click();
    const swipeBand = page.locator('.one-dossier-swipe-band');
    const cdp = phone && engine === 'chromium' ? await context.newCDPSession(page) : null;
    async function swipeRight(surface, { archive = false, showDock = false, preheld = false } = {}) {
      if (phone) {
        await surface.scrollIntoViewIfNeeded();
        const box = await surface.boundingBox();
        const x = Math.round(box.x + 10), y = Math.round(box.y + box.height / 2);
        const send = async (type, dx) => {
          const point = { x: x + dx, y };
          if (cdp) {
            await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [point] });
          } else {
            // WebKit exposes taps through Playwright. Dispatch touch events for its drag.
            await surface.evaluate((target, { type, x, y }) => {
              const touch = { identifier: 1, target, clientX: x, clientY: y };
              const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
              Object.defineProperties(event, { touches: { value: type === 'touchEnd' ? [] : [touch] },
                changedTouches: { value: [touch] } });
              target.dispatchEvent(event);
            }, { type, ...point });
          }
        };
        await send('touchStart', 0);
        await send('touchMove', 40);
        assert.match(await swipeBand.textContent(), /Dock/);
        await send('touchMove', 91);
        await send('touchEnd', 91);
        return;
      }
      await surface.hover();
      if (!archive && !showDock) {
        await page.mouse.wheel(-91, 0);
        return;
      }
      await page.evaluate(() => {
        document.addEventListener('wheel', event => {
          const identify = element => [element?.tagName, element?.id, element?.getAttribute('class')];
          window.lastArchiveWheel = {
            x: event.deltaX, y: event.deltaY, target: identify(event.target),
            root: event.target.closest('[data-center-dossier]')?.dataset.dossier,
            active: identify(document.activeElement), meta: event.metaKey,
            selecting: !getSelection()?.isCollapsed,
          };
        }, { capture: true, once: true });
      });
      if (preheld) await page.keyboard.down('Meta');
      await page.mouse.wheel(-45, 0);
      try {
        assert.match(await swipeBand.textContent(), preheld ? /Archive/ : /Dock/);
      } catch (error) {
        await page.screenshot({ path: join(out, `${key}-archive-input.png`), animations: 'disabled' });
        throw new Error(`The swipe did not start. ${JSON.stringify(await page.evaluate(() => window.lastArchiveWheel))}`, { cause: error });
      }
      if (archive && !preheld) {
        await page.keyboard.down('Meta');
        assert.match(await swipeBand.textContent(), /Archive/);
        await page.keyboard.up('Meta');
        assert.match(await swipeBand.textContent(), /Dock/);
        await page.keyboard.down('Meta');
      }
      await page.mouse.wheel(-46, 0);
    }
    const exposeDock = async control => {
      if (await control.isVisible()) return;
      const button = page.locator('#things-open');
      if (await button.isVisible()) await press(button);
      await control.waitFor();
    };
    const closeDockOverlay = async () => {
      const popup = page.locator('#open-dossiers-popup');
      if (await popup.isVisible()) await page.keyboard.press('Escape');
      const close = page.locator('#things-close:visible');
      if (await close.isVisible()) await press(close);
    };
    const open = async target => {
      await page.goto(`${origin}/?topic=${target}`);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const moveInPage = async (target, back = false) => {
      const marker = await page.evaluate(() => (window.dossierFixtureMarker ??= Math.random()));
      if (back) await page.evaluate(() => history.back());
      else await page.locator(`#rail a[href$="topic=${target}"]`).first().evaluate(node => node.click());
      await page.waitForURL(url => url.searchParams.get('topic') === target);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.evaluate(() => window.dossierFixtureMarker), marker, 'the topic changes within the page');
    };
    await open(topic);
    if (hidden) {
      assert.equal(await on.count(), 0, 'one Web slice must leave the switch hidden');
      assert.ok(await center.count() > 1, 'the ordinary feed still shows several dossiers');
      assert.equal(await page.locator('#inline-kind-dossier-reply').isVisible(), false);
      assert.deepEqual(errors, []);
      results.push({ key, hidden: true });
      await context.close();
      continue;
    }
    await exposeDock(on);
    const switchResult = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'dossier_order.set', { timeout: 7000 }).then(response => response.json());
    switchResult.catch(() => {});
    try {
      await press(on);
      const receipt = await switchResult;
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      assert.equal(receipt.result.enabled, true);
      await section(ask.message_id).waitFor({ timeout: 20000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        view: Array.from(document.querySelectorAll('button[data-view]')).map(button => [
          button.dataset.view, button.getAttribute('aria-pressed'), button.getAttribute('aria-disabled'),
        ]),
        center: document.querySelector('#messages [data-center-dossier]')?.dataset.dossier,
        caughtUp: document.querySelector('.one-dossier-caught-up')?.textContent,
        status: document.querySelector('#app-status')?.textContent,
      }));
      throw new Error(`Could not open the waiting dossier. ${JSON.stringify({ state, errors })}`, { cause: error });
    }
    await closeDockOverlay();
    assert.equal(await center.count(), 1);
    if (!phone && (commandBeforeWheel || (width === 1440 && look === 'black' && colorScheme === 'dark'))) {
      await page.evaluate(() => document.activeElement?.blur());
      const archived = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON()?.kind === 'stack.aside').then(response => response.json());
      archived.catch(() => {});
      try {
        await swipeRight(section(ask.message_id).locator('.message-preview').first(), { archive: true, preheld: true });
        const receipt = await archived;
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        assert.equal(receipt.result.message_id, ask.message_id);
        assert.equal(receipt.result.changed, true);
      } finally { await page.keyboard.up('Meta'); }
      const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Archived' }).getByRole('button', { name: 'Undo' });
      const restored = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON()?.kind === 'stack.aside').then(response => response.json());
      restored.catch(() => {});
      await press(undo);
      assert.equal((await restored).result.through, null);
      await section(ask.message_id).waitFor();
      if (commandBeforeWheel) {
        assert.deepEqual(errors, []);
        results.push({ key, commandBeforeWheel: true, wheel: await page.evaluate(() => window.lastArchiveWheel) });
        await context.close();
        continue;
      }
    }
    const reply = page.locator('#inline-center-dossier-reply textarea:visible');
    await reply.waitFor();
    assert.equal(await page.locator('#inline-kind-dossier-reply').getAttribute('aria-selected'), 'true');
    assert.match(await reply.getAttribute('placeholder'), /Which trail opens first/);
    const replyBox = page.locator('#inline-center-dossier-reply');
    const whoChip = replyBox.locator('.who-chip');
    const plusButton = replyBox.locator('button[id$="-plus-button"]');
    const whoPanel = replyBox.locator('.who-panel');
    const plusPanel = replyBox.locator('[id$="-plus-panel"]');
    await press(whoChip);
    await whoPanel.waitFor();
    const namingField = replyBox.locator('input[id$="-recipient-input"]');
    if (phone) await press(replyBox.locator('button[id$="-recipient-open"]'));
    await namingField.fill('draft-recipient');
    await namingField.press('End');
    assert.equal(await namingField.inputValue(), 'draft-recipient');
    assert.equal(await whoChip.getAttribute('aria-expanded'), 'true');
    await namingField.fill('');
    await page.keyboard.press('Escape');
    if (phone) await page.keyboard.press('Escape');
    await whoPanel.waitFor({ state: 'hidden' });
    await press(plusButton);
    await plusPanel.waitFor();
    await plusPanel.getByRole('button').first().focus();
    await page.keyboard.press('End');
    assert.equal(await plusButton.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await plusPanel.waitFor({ state: 'hidden' });
    if (restoredDraft) assert.equal(await reply.inputValue(), draft);
    const idleReplyHeight = await page.locator('#inline-composer').evaluate(el => el.offsetHeight);
    await reply.fill(draft);
    assert.ok(await reply.evaluate(field => {
      const style = getComputedStyle(field);
      return style.whiteSpace === 'pre-wrap' && field.scrollWidth <= field.clientWidth + 2 &&
        field.scrollHeight > parseFloat(style.lineHeight);
    }), 'a long Reply wraps across multiple lines within the composer');
    let middleSurface;
    if (rich) {
      await reply.evaluate(field => field.blur());
      const dossier = section(ask.message_id);
      async function showCard(id, selector) {
        const item = dossier.locator(`[data-id="${id}"]`);
        const surface = item.locator(selector).filter({ visible: true }).first();
        for (let attempt = 0; attempt < 16 && !await surface.isVisible(); ++attempt) {
          const fold = item.locator(':scope > .fold-line:visible').first();
          const earlier = dossier.getByRole('button', { name: /^(Load|Show) earlier replies$/ }).first();
          const prefix = dossier.locator('.stack-run[aria-expanded=false]:visible').filter({ hasText: /earlier replies/ }).first();
          const group = dossier.locator('.stack-run[aria-expanded=false]:visible').first();
          const control = await fold.count() ? fold : await earlier.count() ? earlier : await prefix.count() ? prefix : group;
          const loading = control === earlier || control === prefix;
          const ids = loading ? await dossier.locator('[data-id]').evaluateAll(nodes => nodes.map(node => node.dataset.id).join(',')) : null;
          try {
            await control.click({ timeout: 900 });
            if (loading) await page.waitForFunction(({ root, ids }) => {
              const shown = document.querySelector(`#messages [data-center-dossier][data-dossier="${root}"]`);
              return shown && Array.from(shown.querySelectorAll('[data-id]'), node => node.dataset.id).join(',') !== ids;
            }, { root: ask.message_id, ids }, { timeout: 1800 });
          } catch (error) { if (error.name !== 'TimeoutError') throw error; }
        }
        if (!await surface.isVisible()) {
          const drawn = await item.evaluateAll(nodes => nodes.map(node => ({
            className: node.className, hidden: node.hidden,
            preview: node.querySelector('.message-preview')?.textContent.slice(0, 350),
            parents: [node.parentElement?.className, node.parentElement?.hidden],
          })));
          assert.fail(`The reply could not be shown for ${selector}. ${JSON.stringify(drawn)}`);
        }
        return surface;
      }
      const wide = await showCard(table, '.md-table-wrap');
      assert.ok(await wide.evaluate(el => el.scrollWidth > el.clientWidth + 2));
      const initialScroll = await wide.evaluate(async el => {
        el.scrollTo({ left: el.scrollWidth, behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return el.scrollLeft;
      });
      assert.ok(initialScroll > 0, 'the wide table has room to scroll back');
      await wide.hover();
      await page.mouse.wheel(-95, 0);
      await page.waitForFunction(({ id, initial }) => {
        const table = [...document.querySelectorAll(`#messages [data-id="${id}"] .md-table-wrap`)]
          .find(el => el.getClientRects().length);
        return table && table.scrollLeft < initial;
      }, { id: table, initial: initialScroll }, { timeout: 2500 });
      assert.equal(await swipeBand.count(), 0, 'the wide table keeps horizontal scrolling');
      await page.waitForTimeout(GAP + 30); // Let the table's unfinished pull expire.
      const image = await showCard(picture, '.card-image img, img.card-image');
      await image.hover();
      await page.mouse.wheel(-41, 0);
      await swipeBand.waitFor();
      await swipeBand.waitFor({ state: 'detached' });
      assert.equal(await section(ask.message_id).count(), 1);
      middleSurface = await showCard(middle, '.message-preview');
    }
    if (flags.includes('--assert-prepared')) {
      const prepared = page.locator(`#messages > .reply-stack[data-prepared-dossier][data-dossier="${nextAtDepth.message_id}"]`);
      await prepared.waitFor({ state: 'attached', timeout: 5000 });
      assert.equal(await page.locator('#messages > .reply-stack[data-prepared-dossier]').count(), 1);
      const preparedState = await prepared.evaluate(node => {
        const { width, height } = node.getBoundingClientRect();
        const button = node.querySelector('button[data-center-put-away]');
        button?.focus();
        return { rendered: width > 0 && height > 0, hidden: node.hidden, inert: node.inert,
          visibility: getComputedStyle(node).visibility, canFocus: node.contains(document.activeElement),
          center: node.hasAttribute('data-center-dossier'), centerButton: Boolean(button && !button.hidden),
          ariaHidden: node.getAttribute('aria-hidden'), name: node.getAttribute('aria-label') };
      });
      assert.deepEqual(preparedState, { rendered: true, hidden: false, inert: true, visibility: 'hidden',
        canFocus: false, center: false, centerButton: true, ariaHidden: 'true', name: preparedState.name });
      assert.ok(preparedState.name);
      assert.equal(await page.getByRole('group', { name: preparedState.name, exact: true }).count(), 0);
      assert.ok(await prepared.evaluate(node => {
        const feed = node.parentElement;
        feed.removeAttribute('data-single-dossier-view');
        try {
          const style = getComputedStyle(node);
          return node.inert && style.visibility === 'hidden' && style.position === 'fixed';
        } finally {
          feed.setAttribute('data-single-dossier-view', '');
        }
      }), 'the prepared dossier stays out of the layout while the mode switch settles');
      assert.equal(await section(ask.message_id).count(), 1);
    }
    const clearReceipt = root => page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== '/api/command') return false;
      const request = response.request().postDataJSON();
      return request?.kind === 'stack.clear_new' && request.target.message_id === root;
    }).then(response => response.json());
    const receipt = clearReceipt(ask.message_id);
    receipt.catch(() => {});
    const swiping = rich || delayClear;
    const clearGate = delayClear ? Promise.withResolvers() : null;
    const firstClear = delayClear ? Promise.withResolvers() : null;
    const commandPath = url => url.pathname === '/api/command';
    if (delayClear) {
      await reply.evaluate(field => field.blur());
      await page.route(commandPath, async route => {
        const envelope = route.request().postDataJSON();
        if (envelope?.kind === 'stack.clear_new' && envelope.target.message_id === ask.message_id) {
          firstClear.resolve();
          await clearGate.promise;
        }
        await route.continue();
      });
    }
    await page.evaluate(({ root, swiping }) => {
      const timing = window.dossierPaint = {};
      const tick = () => {
        const section = document.querySelector(`#messages [data-center-dossier][data-dossier="${root}"]`);
        if (section?.getClientRects().length) {
          timing.painted = performance.now();
          timing.replyHeight = document.querySelector('#inline-composer').offsetHeight;
          timing.fullEnd = Boolean(section.querySelector('.message-card[data-dossier-end]'));
        }
        else if (performance.now() - timing.start < 3000) requestAnimationFrame(tick);
      };
      if (swiping) document.addEventListener('wheel', event => {
        if (timing.painted === undefined && event.target.closest('#messages .reply-stack') && event.deltaX < 0) {
          if (timing.start === undefined) requestAnimationFrame(tick);
          timing.start = performance.now();
        }
      }, { capture: true });
      else document.addEventListener('click', event => {
        if (timing.start === undefined && event.target.closest('[data-center-put-away]')) {
          timing.start = performance.now();
          requestAnimationFrame(tick);
        }
      }, { capture: true });
    }, { root: nextAtDepth.message_id, swiping: swiping && !phone });
    const started = performance.now();
    // Use the button for the first departure on phones so the earlier
    // timing recorder can still mark that input. The second is a touch drag.
    let followUpReceipt;
    try {
      if (swiping && !phone) await swipeRight(middleSurface ?? section(ask.message_id).locator('.message-preview').first());
      else await press(put());
      if (delayClear) {
        const active = section(nextAtDepth.message_id);
        await active.waitFor();
        if (flags.includes('--assert-prepared')) assert.ok(await active.evaluate(node =>
          node.hasAttribute('data-center-dossier') && !node.inert && !node.hasAttribute('aria-hidden') &&
          !node.hasAttribute('data-prepared-dossier')));
        await Promise.race([firstClear.promise, receipt.then(() => assert.fail('the first clear was not held'))]);
        if (!phone) {
          await page.evaluate(() => {
            document.activeElement?.blur();
            const observeUndo = event => {
              if (!event.metaKey || event.key.toLowerCase() !== 'z') return;
              document.removeEventListener('keydown', observeUndo, true);
              window.dossierPaint.earlyUndo = event;
            };
            document.addEventListener('keydown', observeUndo, true);
          });
          await page.keyboard.press('Meta+z');
          assert.equal(await page.evaluate(() => window.dossierPaint.earlyUndo?.defaultPrevented), true);
          await page.waitForFunction(gap => performance.now() - window.dossierPaint.start >= gap, DONE_GAP);
        }
        followUpReceipt = clearReceipt(nextAtDepth.message_id);
        followUpReceipt.catch(() => {});
        await swipeRight(section(nextAtDepth.message_id).locator('.message-preview').first(), { showDock: true });
      }
    } finally {
      clearGate?.resolve();
    }
    const cleared = await receipt;
    assert.equal(cleared.status, 'committed', JSON.stringify(cleared));
    if (!delayClear) await section(nextAtDepth.message_id).waitFor();
    if (flags.includes('--assert-prepared') && !delayClear) {
      const active = section(nextAtDepth.message_id);
      assert.equal(await active.locator('[data-center-put-away]').count(), 1);
      assert.ok(await active.evaluate(node => node.hasAttribute('data-center-dossier') && !node.inert &&
        !node.hasAttribute('aria-hidden') && !node.hasAttribute('data-prepared-dossier')));
    }
    const nextMs = performance.now() - started;
    await page.waitForFunction(() => Number.isFinite(window.dossierPaint?.painted));
    const paintTiming = await page.evaluate(() => {
      const { start, dispatched, headers, painted } = window.dossierPaint;
      return { centerPaintMs: painted - start, inputToRequestMs: dispatched - start,
        requestToHeadersMs: headers - dispatched, headersToPaintMs: painted - headers };
    });
    assert.ok(Object.values(paintTiming).every(Number.isFinite), 'record the input, clear receipt, and next paint');
    if (rich && flags.includes('--assert-timing'))
      assert.ok(paintTiming.centerPaintMs <= 100,
        `The loaded dossier missed the 100 ms final-input budget: ${JSON.stringify(paintTiming)}`);
    const firstComposerHeight = await page.evaluate(() => window.dossierPaint.replyHeight);
    if (tallNext) assert.equal(await page.evaluate(() => window.dossierPaint.fullEnd), true,
      'the tall endpoint can use its full height from the first frame');
    assert.ok(firstComposerHeight >= idleReplyHeight - 2,
      `the Reply box keeps its height while the next editor mounts (${firstComposerHeight} px, resting ${idleReplyHeight} px)`);
    assert.equal(cleared.result.message_id, ask.message_id);
    assert.ok(cleared.result.cleared_new.through > 0);
    const anchor = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, message_ids: [folded.message_id, ask.message_id] } });
    assert.ok(anchor.items.some(row => row.id === folded.message_id && row.unread === false));
    if (!await dockRow(ask.message_id).count()) {
      const dockButton = page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first();
      if (await dockButton.isVisible()) await press(dockButton);
      else await exposeDock(off);
    }
    await dockRow(ask.message_id).locator('.open-dossier-reply-draft').first().waitFor();
    assert.match(await dockRow(ask.message_id).first().getAttribute('aria-label'), /unsent reply/);
    await closeDockOverlay();
    const caught = page.locator('.one-dossier-caught-up');
    if (followUpReceipt) {
      const followUp = await followUpReceipt;
      assert.equal(followUp.status, 'committed', JSON.stringify(followUp));
      await page.waitForFunction(() => window.dossierPaint.clearOrder.length >= 4);
      assert.deepEqual(await page.evaluate(() => window.dossierPaint.clearOrder), [
        ['request', ask.message_id], ['response', ask.message_id],
        ['request', nextAtDepth.message_id], ['response', nextAtDepth.message_id],
      ], 'the second command is sent after the first receipt reaches the page');
      await page.unroute(commandPath);
    } else {
      if (swiping && !phone) await page.waitForFunction(gap => performance.now() - window.dossierPaint.start >= gap, DONE_GAP);
      await swipeRight(section(nextAtDepth.message_id).locator('.message-preview').first());
    }
    await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    assert.equal(await page.locator('#inline-kind-dossier-reply').isVisible(), false);
    assert.equal(await page.locator('#inline-kind-message').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.kept-dossier-toast').count(), 0, 'put-away does not show a toast');
    await page.screenshot({ path: join(out, `${key}-caught.png`), animations: 'disabled' });
    const pageFocus = () => page.waitForFunction(() => {
      document.activeElement?.blur();
      return document.activeElement === document.body;
    });
    if (phone) await page.locator('.pinned-dock-button').focus();
    else await pageFocus();
    await page.keyboard.press('Meta+z');
    await section(nextAtDepth.message_id).waitFor();
    await pageFocus();
    await page.keyboard.press('Meta+ArrowRight');
    await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    if (!phone) {
      await moveInPage(otherTopic);
      await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
      await moveInPage(topic, true);
      await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    }
    reloadArmed = true;
    try { await page.reload(); }
    finally { reloadArmed = leavingForReload = false; }
    await page.locator('body[data-ready=true]').waitFor();
    await section(ask.message_id).waitFor();
    await press(put());
    await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    await page.route(url => url.pathname === '/api/command', async route => {
      const envelope = route.request().postDataJSON();
      if (!late && envelope?.kind === 'stack.clear_new' && envelope.target.message_id === ask.message_id) {
        late = await post('Later than the loaded boundary', { reply_to: ask.message_id, read: false,
          addressees: [actor], reply_without_quote: 'A reply after the observed browser boundary.' });
      }
      await route.continue();
    });
    const seen = await post('Something newly arrived', { read: false, addressees: [actor] });
    await caught.getByRole('button', { name: 'Something newly arrived' }).waitFor();
    assert.equal(await section(seen.message_id).count(), 0, 'arrival stays a choice on the caught-up page');
    await press(caught.getByRole('button', { name: /Which trail opens first/ }));
    await section(ask.message_id).waitFor();
    // The resident center paints before the saved editor finishes opening.
    await page.waitForFunction(expected =>
      document.querySelector('#inline-center-dossier-reply textarea[id$="-writing-body"]')?.value === expected, draft);
    assert.equal(await reply.inputValue(), draft);
    await page.screenshot({ path: join(out, `${key}-reply.png`), animations: 'disabled' });
    await page.locator('#inline-composer').screenshot({ path: join(out, `${key}-composer.png`), animations: 'disabled' });
    const lateClear = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'stack.clear_new').then(response => response.json());
    const [lateCleared] = await Promise.all([lateClear, press(put())]);
    assert.equal(lateCleared.status, 'committed', JSON.stringify(lateCleared));
    assert.ok(late);
    const arrival = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, message_ids: [late.message_id] } });
    assert.ok(arrival.items[0].seq > lateCleared.result.cleared_new.through, 'the clear stops before the late arrival');
    assert.equal(arrival.items[0].unread, true, 'the later reply in the same dossier remains new');
    if (!phone) {
      const ordinary = dockRow(seen.message_id).first();
      if (!await ordinary.count()) await exposeDock(off);
      await press(ordinary);
      await closeDockOverlay();
      await section(seen.message_id).waitFor();
      const retired = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON()?.kind === 'stack.aside').then(response => response.json());
      retired.catch(() => {});
      try {
        await swipeRight(section(seen.message_id).locator('.message-preview').first(), { archive: true });
        const archived = await retired;
        assert.equal(archived.status, 'committed', JSON.stringify(archived));
        assert.equal(archived.result.message_id, seen.message_id);
        assert.equal(archived.result.changed, true);
        const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Archived' });
        const undo = notice.getByRole('button', { name: 'Undo' });
        await undo.waitFor();
        await page.screenshot({ path: join(out, `${key}-archive.png`), animations: 'disabled' });
        const restore = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
          response.request().postDataJSON()?.kind === 'stack.aside').then(response => response.json());
        restore.catch(() => {});
        await page.keyboard.up('Meta');
        if (colorScheme === 'light') await press(undo);
        else {
          await pageFocus();
          await page.keyboard.press('Meta+z');
        }
        assert.equal((await restore).result.through, null);
        await section(seen.message_id).waitFor();
      } finally { await page.keyboard.up('Meta'); }
    }
    await press(page.locator('#inline-kind-message'));
    const dossierTitle = 'A separate dossier opened after publication';
    await page.locator('#inline-writing-body').fill(dossierTitle);
    const published = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'message.send').then(response => response.json());
    published.catch(() => {});
    await press(page.locator('#inline-send'));
    const sent = await published;
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    await section(sent.result.message_id).waitFor();
    assert.equal(await center.count(), 1);
    await exposeDock(off);
    const switchBack = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'dossier_order.set').then(response => response.json());
    switchBack.catch(() => {});
    await press(off);
    const disabled = await switchBack;
    assert.equal(disabled.status, 'committed', JSON.stringify(disabled));
    assert.equal(disabled.result.enabled, false);
    await closeDockOverlay();
    await page.locator('#messages:not([data-single-dossier-view])').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('#messages .reply-stack:not([hidden])')]
      .filter(row => row.getClientRects().length).length > 1);
    await page.locator('#inline-kind-dossier-reply').waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    results.push({ key, nextMs, ...paintTiming, firstComposerHeight, idleReplyHeight, cleared: cleared.result.cleared_new, longDossier: rich,
      ...(delayClear && { queuedSwipe: phone ? 'touch' : 'trackpad' }),
      ...(navigationCancellations.length && { navigationCancellations }) });
    await context.close();
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, browser: version, results }, null, 2));
}
