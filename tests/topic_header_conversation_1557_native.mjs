// Run from the checkout being served, passing OUT chromium|webkit [--before] [WIDTH-LOOK].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(value => !value.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'rails.css', 'look.css', 'topic-header.mjs', 'topic-navigation.mjs', 'pane-keys.mjs']);
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
await mkdir(out, { recursive: true });
const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });

// The reader belongs to the team and also participates directly in this topic.
// Drop an established Live socket, leaving HTTP and the open page intact.
async function checkPolling(tab, url, control, row) {
  await tab.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        if (window.liveDown) throw Error('Live is offline');
        super(...args);
        // Observe events without asking WebKit to evaluate a polling expression under CSP.
        this.addEventListener('message', () => {
          window.liveSocket = this;
          document.documentElement.dataset.fixtureLive = 'up';
        }, { once: true });
        this.addEventListener('close', () => {
          if (window.liveSocket === this) document.documentElement.dataset.fixtureLive = 'down';
        }, { once: true });
      }
    };
  });
  await tab.goto(url);
  const name = tab.locator('#workspace-name'), link = name.locator('a.workspace-eyebrow-link');
  await link.waitFor();
  await tab.locator('html[data-fixture-live="up"]').waitFor({ state: 'attached' });
  assert.ok(await tab.evaluate(() => window.liveSocket.readyState === WebSocket.OPEN));
  await tab.evaluate(() => {
    window.liveDown = true;
    window.liveSocket.close();
  });
  await tab.locator('html[data-fixture-live="down"]').waitFor({ state: 'attached' });
  row.polling = [];
  for (const resync of [false, true]) {
    let gap = false;
    if (resync) {
      // Drop the actual change page, so only a rebuild can discover the removal.
      await tab.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (gap || name !== 'changes' || args.scope?.kind !== 'topic' || !args.cursor) return route.continue();
        const response = await route.fetch();
        if (!(await response.json()).items?.some(item => item.resource_kind === 'workspace'))
          return route.fulfill({ response });
        gap = true;
        await route.fulfill({ status: 409, json: { error: { code: 'RESYNC_REQUIRED' } } });
      });
    }
    for (const present of [false, true]) {
      const receipt = await control({ method: 'wide_membership', present });
      await link.waitFor({ state: present ? 'visible' : 'detached' });
      assert.equal(await name.textContent(), 'Research');
      assert.equal(await name.locator('a').count(), Number(present));
      if (present) assert.equal(await link.getAttribute('href'), '?conversation=wide');
      assert.equal(gap, resync);
      assert.equal(tab.url(), url);
      assert.ok(await tab.evaluate(() => window.liveDown && window.liveSocket.readyState === WebSocket.CLOSED));
      row.polling.push({ version: receipt.version, present, resync });
    }
  }
  await tab.close();
}

async function check(width, look) {
  const phone = width === 390, label = [engine, width, look].join('-');
  const row = { label, before, version: browser.version(), errors: [] };
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py', '--handover', '--invite-reader']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  context.setDefaultTimeout(9000);
  context.on('weberror', error => row.errors.push(error.error().message));
  await context.addInitScript(theme => { if (location.protocol === 'http:') localStorage.setItem('theseus-look', theme); }, look);
  const page = await context.newPage();
  const name = page.locator('#workspace-name'), link = name.locator('a.workspace-eyebrow-link');
  const snap = async (step, tab = page) => {
    await frames(tab);
    await tab.screenshot({ path: join(out, label + '-' + step + '.png'), animations: 'disabled' });
  };
  const ready = tab => tab.locator('html:not([data-rails-reading]) body[data-ready=true] #topic-title').waitFor();
  const press = el => phone ? el.tap() : el.click();
  async function measure(step) {
    await snap(step);
    const layout = row[step] = await link.evaluate(el => {
      const style = getComputedStyle(el);
      const title = document.querySelector('#topic-title').getBoundingClientRect(), box = el.getBoundingClientRect();
      const text = new Range();
      text.selectNodeContents(el);
      return { left: text.getBoundingClientRect().x, title: [title.x, title.y], box: [box.x, box.y, box.width, box.height],
        canHover: matchMedia('(hover: hover)').matches, focused: el.matches(':focus-visible'),
        background: style.backgroundColor, radius: style.borderRadius, outline: style.outlineStyle,
        ellipsis: style.textOverflow, clipped: el.scrollWidth > el.clientWidth, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(Math.abs(layout.left - layout.title[0]) < 1, JSON.stringify(layout));
    assert.ok(layout.overflow <= 1);
    if (phone) assert.ok(layout.box[3] >= 44 && layout.box[2] >= 44);
    if (step === 'hover' || step === 'focus') {
      assert.deepEqual(layout.box, row.rest.box);
      assert.deepEqual(layout.title, row.rest.title);
      if (step === 'focus' || layout.canHover) assert.notEqual(layout.background, row.rest.background);
      else assert.equal(layout.background, row.rest.background, 'touch must not leave a hover pill');
      assert.equal(layout.radius, '999px');
    }
    if (step === 'long' && !layout.canHover && !layout.focused)
      assert.equal(layout.background, row.rest.background, 'no sticky hover after renaming');
  }
  try {
    const { origin, conversation } = await control({ method: 'ready' });
    const guest = await context.newPage();
    await guest.goto(await control({ method: 'reader_origin' }) + '/?topic=t1');
    await ready(guest);
    const guestName = guest.locator('#workspace-name');
    await guestName.waitFor();
    await snap('guest', guest);
    row.guest = await guestName.textContent();
    assert.ok(row.guest);
    assert.equal(await guestName.locator('a').count(), 0);
    await guest.close();

    const url = origin + '/?topic=t1';
    await page.goto(url);
    await ready(page);
    row.served = await verifyPencilBuild(page, build);
    await name.filter({ hasText: 'Isolated wiring' }).waitFor();
    await frames(page);
    row.titleY = await page.locator('#topic-title').evaluate(el => el.getBoundingClientRect().y);
    if (before) {
      await snap('rest');
      assert.equal(await link.count(), 0);
      await name.click();
      await frames(page);
      assert.equal(page.url(), url);
      row.missingLink = true;
      return;
    }
    await link.waitFor();
    assert.equal(await name.textContent(), 'Isolated wiring');
    row.href = await link.getAttribute('href');
    assert.equal(row.href, '?conversation=w1');
    await page.mouse.move(width - 1, 1);
    await measure('rest');
    assert.equal(row.rest.canHover, !phone);
    assert.equal(row.rest.title[1], row.titleY);
    await link.hover();
    await measure('hover');
    await page.mouse.move(width - 1, 1);
    await link.focus();
    await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
    await page.keyboard.press(engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
    assert.ok(await link.evaluate(el => el.matches(':focus-visible')));
    await measure('focus');
    assert.equal(row.focus.outline, 'solid');

    // Inspect the browser event after the link handler. Cancel it here so
    // the operating system doesn't open a separate, unmanaged window.
    await link.evaluate(el => {
      window.originalLink = el;
      document.addEventListener('click', event => {
        window.modified = { trusted: event.isTrusted, meta: event.metaKey, prevented: event.defaultPrevented,
          href: event.target.getAttribute('href') };
        event.preventDefault();
      }, { once: true });
    });
    await link.click({ modifiers: ['Meta'] });
    row.modified = await page.evaluate(() => window.modified);
    assert.deepEqual(row.modified, { trusted: true, meta: true, prevented: false, href: row.href });
    assert.equal(page.url(), url);

    // A second tab follows the actual href and renames the outcome twice.
    const other = await context.newPage();
    await other.goto(new URL(row.href, origin).href);
    await ready(other);
    await other.locator('#outcome-menu').waitFor();
    row.conversation = other.url();
    assert.ok(await other.locator('#workspace-name').isHidden());
    for (const value of ['Harbor survey '.repeat(24).trim(), 'Harbor survey']) {
      await press(other.locator('#outcome-menu'));
      await press(other.locator('[data-menu-key="rename"]:visible'));
      const field = other.locator('#outcome-title-input');
      await field.fill(value);
      await field.press('Enter');
      await field.waitFor({ state: 'hidden' });
      await page.bringToFront();
      await link.filter({ hasText: new RegExp('^' + value + '$') }).waitFor();
      assert.equal(await name.textContent(), value);
      assert.ok(await link.evaluate(el => el === window.originalLink));
      if (value.length > 100) {
        await measure('long');
        assert.ok(row.long.clipped);
        assert.equal(row.long.ellipsis, 'ellipsis');
      }
      await other.bringToFront();
    }
    await other.close();
    await page.bringToFront();
    await snap('renamed');
    await press(link);
    await page.waitForURL(row.conversation);
    await ready(page);
    await page.locator('#outcome-menu').waitFor();
    assert.ok(await name.isHidden());
    assert.equal(await link.count(), 0);
    assert.ok(await page.evaluate(() => !!window.originalLink), 'same document');
    await snap('conversation');

    const memberUrl = origin + '/?topic=wide-topic';
    if (look === 'black') await checkPolling(await context.newPage(), memberUrl, control, row);

    // A member's topic with a failed Ask save must stay put until a successful retry.
    await control({ method: 'asks' });
    const member = await context.newPage();
    await member.goto(memberUrl);
    await ready(member);
    const memberLink = member.locator('#workspace-name a.workspace-eyebrow-link');
    await memberLink.waitFor();
    assert.equal(await memberLink.getAttribute('href'), '?conversation=wide');
    const ask = member.locator('.cover-ask-field:enabled').first();
    await ask.waitFor();
    await member.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      let failed = false;
      IDBObjectStore.prototype.put = function (item, ...rest) {
        const result = put.call(this, item, ...rest);
        if (item?.snapshot?.context?.sourceRef?.kind === 'cover') {
          if (!failed) {
            failed = true;
            this.transaction.abort();
          } else {
            IDBObjectStore.prototype.put = put;
            this.transaction.addEventListener('complete', () => { document.documentElement.dataset.askSaved = ''; });
          }
        }
        return result;
      };
    });
    const words = 'Keep this question with the topic';
    await ask.fill(words);
    const failure = member.getByText('Could not keep this Ask on this device.', { exact: false }).first();
    await failure.waitFor();
    await press(memberLink);
    const notice = member.locator('#topic-navigation-status');
    await notice.filter({ hasText: 'Keep this page open' }).waitFor({ state: 'attached' });
    row.guard = await notice.textContent();
    assert.equal(member.url(), memberUrl);
    assert.equal(await ask.inputValue(), words);
    await snap('guard', member);
    if (phone) {
      row.afterTap = await memberLink.evaluate(el => ({
        focused: el.matches(':focus-visible'), background: getComputedStyle(el).backgroundColor,
      }));
      if (!row.afterTap.focused) assert.equal(row.afterTap.background, row.rest.background);
    }
    await ask.fill(words + ' again');
    await failure.waitFor({ state: 'hidden' });
    await member.locator('html[data-ask-saved]').waitFor({ state: 'attached' });
    // Filling the Ask scrolls it into view. Return belongs to the feed if
    // the focused header is still offscreen when the key arrives.
    await memberLink.focus();
    await memberLink.scrollIntoViewIfNeeded();
    await frames(member);
    row.returnTarget = await memberLink.evaluate(el => {
      const box = el.getBoundingClientRect();
      return { focused: document.activeElement === el, top: box.top, bottom: box.bottom, height: innerHeight };
    });
    assert.ok(row.returnTarget.focused && row.returnTarget.top >= 0 && row.returnTarget.bottom <= row.returnTarget.height);
    await member.keyboard.press('Enter');
    await member.waitForURL(next => next.searchParams.get('topic') === conversation);
    await ready(member);
    await member.locator('#outcome-menu').waitFor();
    assert.ok(await member.locator('#workspace-name').isHidden());
    row.retry = member.url();
    assert.deepEqual(row.errors, []);
    row.passed = true;
  } catch (error) {
    row.failure = error.stack;
    row.actual = context.pages().at(-1).url();
    await snap('failure', context.pages().at(-1)).catch(() => {});
    throw error;
  } finally {
    await writeFile(join(out, label + '.json'), JSON.stringify(row, null, 2));
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
    console.log(label, row.passed ? 'PASS' : row.missingLink ? 'control missing link' : 'FAIL');
  }
}
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    if (!only || only === width + '-' + look) await check(width, look);
  }
} finally { await browser.close(); }
