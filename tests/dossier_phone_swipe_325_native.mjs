import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ringWidths } from './visible_return_784_native.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', widthArg] = process.argv.slice(2);
const widths = widthArg ? [Number(widthArg)] : [1280, 390];
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of widths) {
    const topic_id = `phone-swipe-${width}`, colorScheme = width === 390 ? 'dark' : 'light';
    const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Walking notes' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ ...request, topic_id, operation_id: `${topic_id}-${++serial}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, extra = {}) => commit({ method: 'agent_message', sender: 'person', source: 'topic',
      body, read: true, divergence_reason: 'An independent swipe fixture.', ...extra });
    // The focus checks below need a title next to Weather log. A lone,
    // unnamed opening now puts focus on its message instead.
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.name',
      message_id: opening.result.message_id, args: { name: 'Route map' } });
    const unstarred = await post('Weather log');
    const archiveName = 'Survey notes for the creek crossing and the western ridge with its shelter';
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.name',
      message_id: unstarred.message_id, args: { name: archiveName } });
    const kept = await post('Creek crossing');
    await post('A reply to the starred dossier', {
      sender: agent, reply_to: kept.message_id, join: true, reply_without_quote: 'Fixture reply.',
    });
    await commit({ method: 'stack_act', sender: actor, kind: 'message.star',
      message_id: kept.message_id, args: { starred: true } });
    await post('Vegetation survey');

    const context = await browser.newContext({ viewport: { width, height: 870 }, colorScheme,
      hasTouch: true, isMobile: width === 390 });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const requests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command')) requests.push(request.postDataJSON());
    });
    const outcome = (kind, id) => page.waitForResponse(response => {
      if (!response.url().endsWith('/api/command')) return false;
      const request = response.request().postDataJSON();
      return request?.kind === kind && request.target.message_id === id;
    }).then(response => response.json());
    const archives = () => requests.filter(each => each?.kind === 'stack.aside');
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    const folder = ({ message_id }) => page.locator(`#messages>.reply-stack[data-dossier="${message_id}"]`);
    const plain = folder(unstarred), starred = folder(kept);
    const band = folder => folder.locator(':scope > .feed-dossier-swipe-band');
    const title = folder => folder.locator('.stack-head .stack-name').first();
    const alongsideRail = width === 1280;
    const flight = page.locator(alongsideRail ? '.shelf-ghost[data-feed-dossier-swipe]' : '.feed-dossier-swipe-flight');
    const releasedBand = page.locator('.feed-dossier-swipe-release > .feed-dossier-swipe-band');
    const toast = page.locator('.kept-dossier-toast');
    const cdp = engine === 'chromium' ? await page.context().newCDPSession(page) : null;
    async function finger(surface, metaKey = false) {
      await surface.scrollIntoViewIfNeeded();
      const box = await surface.boundingBox();
      assert.ok(box);
      const origin = { x: Math.round(box.x + 12), y: Math.round(box.y + box.height / 2) };
      async function dispatch(type, dx = 0, dy = 0) {
        const at = { x: origin.x + dx, y: origin.y + dy };
        if (cdp) {
          const touchPoints = type === 'touchEnd' || type === 'touchCancel' ? [] : [at];
          await cdp.send('Input.dispatchTouchEvent', { type, touchPoints, modifiers: metaKey ? 4 : 0 });
        } else {
          // Playwright WebKit exposes taps, but no touch-drag protocol.
          await surface.evaluate((target, { type, x, y, metaKey }) => {
            const touch = { identifier: 1, target, clientX: x, clientY: y };
            const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
              touches: { value: type === 'touchEnd' || type === 'touchCancel' ? [] : [touch] },
              changedTouches: { value: [touch] }, metaKey: { value: metaKey },
            });
            target.dispatchEvent(event);
          }, { type, ...at, metaKey });
        }
      }
      await dispatch('touchStart');
      return {
        move: (dx, dy) => dispatch('touchMove', dx, dy),
        lift: (dx, dy) => dispatch('touchEnd', dx, dy),
        cancel: () => dispatch('touchCancel'),
      };
    }

    const tab = plain.locator('.stack-head-card > .stack-head');
    let pull = await finger(title(plain));
    const tabAtRest = await tab.boundingBox();
    const folderAtRest = await plain.boundingBox();
    await pull.move(65);
    await band(plain).waitFor();
    assert.equal(await band(plain).textContent(), 'Close');
    assert.ok(await band(plain).evaluate(node => node.scrollWidth <= node.clientWidth), 'Dock is readable at 65 px');
    assert.equal(await band(plain).getAttribute('data-ready'), null);
    assert.deepEqual(await band(plain).boundingBox(), { ...tabAtRest, width: 65 }, 'the band fills the exposed width');
    assert.deepEqual(await plain.boundingBox(), folderAtRest, 'the dossier holds still during the pull');
    assert.equal((await tab.boundingBox()).x - tabAtRest.x, 65, 'only the tab shifts across');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await pull.move(95);
    await band(plain).locator('xpath=self::*[@data-ready]').waitFor();
    await pull.move(65);
    await band(plain).locator('xpath=self::*[@data-ready]').waitFor({ state: 'detached' });
    await pull.lift(65);
    await band(plain).waitFor({ state: 'detached' });
    assert.equal(archives().length, 0, 'lifting short sends no Archive');
    assert.equal(await plain.locator('.stack-rename-input').count(), 0, 'short swipe does not turn into a click');

    pull = await finger(title(plain));
    await pull.move(65);
    await band(plain).waitFor();
    assert.deepEqual(await band(plain).boundingBox(), { ...tabAtRest, width: 65 }, 'a second pull brings the well back');
    await pull.lift(65);
    await band(plain).waitFor({ state: 'detached' });

    pull = await finger(title(plain));
    await pull.move(0, 23);
    await pull.move(93, 23);
    await pull.lift(93, 23);
    assert.equal(await band(plain).count(), 0, 'vertical motion first does not show the band');
    assert.equal(archives().length, 0, 'vertical motion first cannot turn into an Archive');

    pull = await finger(title(plain));
    await pull.move(95);
    await band(plain).locator('xpath=self::*[@data-ready]').waitFor();
    await pull.cancel();
    await band(plain).waitFor({ state: 'detached' });
    assert.equal(archives().length, 0, 'touchcancel makes no write');

    for (const outsideStart of [true, false]) {
      await title(plain).evaluate((target, outsideStart) => {
        const { x, y } = target.getBoundingClientRect();
        const toolbar = document.querySelector('#topic-title');
        const first = { identifier: 1, target, clientX: x + 12, clientY: y + 10 };
        const second = { identifier: 2, target: toolbar, clientX: 20, clientY: 20 };
        const send = (node, type, touches, changedTouches) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: changedTouches } });
          node.dispatchEvent(event);
        };
        send(target, 'touchstart', [first], [first]);
        first.clientX += 96;
        send(target, 'touchmove', [first], [first]);
        const band = target.closest('.reply-stack').querySelector('.feed-dossier-swipe-band');
        if (!band?.hasAttribute('data-ready')) throw Error('The first contact must catch');
        if (outsideStart) {
          if (toolbar.closest('#messages')) throw Error('The second target must be outside the feed');
          send(toolbar, 'touchstart', [first, second], [second]);
          if (!target.closest('.reply-stack').getAnimations().length)
            throw Error('The second contact must start the return before lift');
          send(toolbar, 'touchend', [first], [second]);
        }
        send(target, 'touchend', outsideStart ? [] : [second], [first]);
      }, outsideStart);
      await band(plain).waitFor({ state: 'detached' });
      assert.equal(archives().length, 0, 'a second contact cancels or prevents release');
    }

    pull = await finger(title(plain), true);
    await pull.move(80);
    assert.equal(await band(plain).textContent(), 'Archive');
    await band(plain).locator('xpath=self::*[@data-ready]').waitFor();
    assert.equal(archives().length, 0, 'meeting the threshold waits for lift');
    await page.screenshot({ path: join(out, `325-${engine}-${width}-${colorScheme}-archive.png`) });
    const wellAtRelease = await band(plain).boundingBox();
    const archive = outcome('stack.aside', unstarred.message_id);
    await page.evaluate(() => {
      window.releasedWell = null;
      const observer = new MutationObserver(() => {
        const well = document.querySelector('.feed-dossier-swipe-release > .feed-dossier-swipe-band');
        if (!well) return;
        const { x, y, width, height } = well.getBoundingClientRect();
        window.releasedWell = { x, y, width, height };
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true });
    });
    await pull.lift(80);
    await flight.waitFor();
    assert.deepEqual(await page.evaluate(() => window.releasedWell), wellAtRelease,
      'the well keeps its original footprint at release');
    await releasedBand.waitFor({ state: 'detached' });
    assert.equal((await archive).status, 'committed');
    assert.equal(archives().length, 1);
    assert.equal(archives()[0].args.clear_new, true);
    const archiveWords = toast.getByRole('status', { name: `Archived “${archiveName}”` });
    await archiveWords.waitFor();
    assert.equal(await archiveWords.textContent(), `Archived “${archiveName.slice(0, 39).trimEnd()}…”`);
    assert.equal(await archiveWords.evaluate(node => getComputedStyle(node).whiteSpace), 'pre');
    assert.equal(await archiveWords.locator('.dossier-notice-title').evaluate(node => getComputedStyle(node).textOverflow), 'ellipsis');
    assert.equal(await toast.getByRole('button', { name: 'Undo', exact: true }).getAttribute('aria-keyshortcuts'), 'Meta+Z');
    await page.screenshot({ path: join(out, `414-${engine}-${width}-${colorScheme}-archive.png`) });
    await flight.waitFor({ state: 'detached' });
    if (width === 390) {
      const nextTitle = page.locator('#messages>.reply-stack .stack-name:focus, #messages>.reply-stack>.stack-toggle:focus');
      await nextTitle.waitFor();
      assert.equal(await nextTitle.evaluate(node => getComputedStyle(node).outlineStyle), 'none',
        'a touch Archive selects the next dossier without a separate title ring');
      await page.screenshot({ path: join(out, `460-${engine}-${width}-touch.png`) });
    }
    const undo = outcome('stack.aside', unstarred.message_id);
    await toast.getByRole('button', { name: 'Undo', exact: true }).click();
    assert.equal((await undo).result.through, null);
    await title(plain).waitFor();

    pull = await finger(title(starred));
    await pull.move(96);
    await band(starred).locator('xpath=self::*[@data-ready]').waitFor();
    assert.equal(await band(starred).textContent(), 'Close');
    assert.equal(archives().length, 2);
    await page.screenshot({ path: join(out, `325-${engine}-${width}-${colorScheme}-keep.png`) });
    const keep = outcome('stack.aside', kept.message_id);
    await pull.lift(96);
    if (alongsideRail) await flight.waitFor();
    assert.equal((await keep).result.keep, true);
    await toast.getByRole('status', { name: 'Closed “Creek crossing”', exact: true }).waitFor();
    const restore = outcome('stack.aside', kept.message_id);
    await page.keyboard.press('Meta+z');
    assert.equal((await restore).result.through, null);

    // The explicit Dock placement survives another tab removing the star.
    const otherTab = await context.newPage();
    await otherTab.goto(origin + '/?topic=' + topic_id + '&message=' + kept.message_id);
    const otherStar = otherTab.locator('#reader[open] #reader-star');
    await otherStar.and(otherTab.locator('[aria-pressed="true"]')).waitFor();
    await page.bringToFront();
    const unstarBeforeAside = async route => {
      const data = route.request().postDataJSON();
      if (data?.kind === 'stack.aside' && data.target.message_id === kept.message_id) {
        const unstarred = otherTab.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.star');
        await otherStar.click();
        const receipt = await (await unstarred).json();
        assert.equal(receipt.status, 'committed');
        assert.equal(receipt.result.starred, false);
      }
      await route.continue();
    };
    await page.route('**/api/command', unstarBeforeAside);
    pull = await finger(title(starred));
    await pull.move(96);
    await band(starred).locator('xpath=self::*[@data-ready]').waitFor();
    assert.equal(await band(starred).textContent(), 'Close');
    const racedDock = outcome('stack.aside', kept.message_id);
    await pull.lift(96);
    assert.equal((await racedDock).result.keep, true);
    await page.unroute('**/api/command', unstarBeforeAside);
    await otherTab.close();
    await toast.getByRole('status', { name: 'Closed “Creek crossing”', exact: true }).waitFor();
    const racedRestore = outcome('stack.aside', kept.message_id);
    await toast.getByRole('button', { name: 'Undo', exact: true }).click();
    assert.equal((await racedRestore).result.through, null);
    await title(starred).waitFor();
    await page.locator('.shelf-ghost, .feed-dossier-swipe-release').first().waitFor({ state: 'detached' });

    // An intervening archive revision refuses the original gesture. The
    // folder comes back and the refused gesture leaves no success or Undo.
    await page.route('**/api/command', async route => {
      const data = route.request().postDataJSON();
      if (data?.kind === 'stack.aside' && data.target.message_id === unstarred.message_id) {
        data.expected.aside_revision += 100;
        await route.continue({ postData: JSON.stringify(data) });
      } else await route.continue();
    });
    pull = await finger(title(plain));
    await pull.move(96);
    await band(plain).locator('xpath=self::*[@data-ready]').waitFor();
    const refused = outcome('stack.aside', unstarred.message_id);
    await pull.lift(96);
    assert.equal((await refused).error.code, 'REVISION_CONFLICT');
    await title(plain).waitFor();
    await flight.waitFor({ state: 'detached' });
    assert.equal(await toast.count(), 0);
    assert.equal(archives().length, 7);
    await page.unroute('**/api/command');
    const folderWidths = async target => ringWidths({ outline: { style: 'none' },
      shadow: await target.evaluate(node => getComputedStyle(node.closest('.reply-stack')).boxShadow) });
    const feedTitle = '#messages>.reply-stack .stack-name:focus, #messages>.reply-stack>.stack-toggle:focus';
    const moveFrom = plain.locator(':scope > .stack-toggle, :scope > .stack-frame-head .stack-name').first();
    await moveFrom.focus();
    const keyboardArchive = outcome('stack.aside', unstarred.message_id);
    await page.keyboard.press('Meta+ArrowRight');
    assert.equal((await keyboardArchive).status, 'committed');
    const keyboardTarget = page.locator(feedTitle);
    await keyboardTarget.waitFor();
    const keyboardIndicator = await keyboardTarget.evaluate(node =>
      getComputedStyle(node.closest('.reply-stack')).getPropertyValue('--stack-tab-shadow').trim());
    assert.notEqual(keyboardIndicator, '', 'Command-Right keeps the next dossier selected');
    assert.notEqual(keyboardIndicator, 'none', 'Command-Right keeps the keyboard indicator');
    assert.equal(await keyboardTarget.getAttribute('data-dossier-focus'), 'keyboard');
    assert.deepEqual(await folderWidths(keyboardTarget), [1, 2], 'Command-Right paints a gap and a hairline');
    await page.screenshot({ path: join(out, `460-${engine}-${width}-keyboard.png`) });
    if (engine === 'chromium' && width === 1280) {
      const keyboardRestore = outcome('stack.aside', unstarred.message_id);
      await page.keyboard.press('Meta+z');
      assert.equal((await keyboardRestore).result.through, null);
      await moveFrom.focus();
      await title(plain).hover();
      const wheelArchive = outcome('stack.aside', unstarred.message_id);
      await page.keyboard.down('Meta');
      await page.mouse.wheel(-160, 0);
      await page.keyboard.up('Meta');
      assert.equal((await wheelArchive).status, 'committed');
      const wheelTarget = page.locator(feedTitle);
      await wheelTarget.waitFor();
      assert.equal(await wheelTarget.getAttribute('data-dossier-focus'), 'pointer');
      assert.deepEqual(await folderWidths(wheelTarget), [], 'the wheel leaves no dossier ring');
      assert.equal(await wheelTarget.evaluate(node => getComputedStyle(node).outlineStyle), 'none');
      await page.screenshot({ path: join(out, `460-${engine}-${width}-wheel.png`) });
    }
    assert.deepEqual(errors, []);
    await cdp?.detach();
    await context.close();
    console.log(`PASS ${engine} ${width}: threshold, return, vertical start, cancellation, Archive, Dock and Undo`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
