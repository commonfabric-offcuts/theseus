// Run from each checkout. --before exercises the same gestures on the old
// strip, then uses the outcome name to reach the matching comparison page.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['outline-rail.mjs', 'soft-monograms.mjs', 'rails.css', 'rail-dense.css', 'in-place-navigation.mjs', 'cover-ask.mjs']);
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
await mkdir(output, { recursive: true });
const browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), before, cases: [] };

// A clean inline editor can pass its own save check while a separate cover
// Ask has failed to reach the local journal. Use a fresh tab and real guard.
async function failedAsk(origin, options, key, log) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => log.errors.push(error.message));
  const url = origin + '/?topic=wide-topic';
  const words = 'Keep this Ask with the original outcome';
  try {
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, options.colorScheme === 'dark' ? 'black' : 'paper');
    await page.goto(url);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    const ask = page.locator('.cover-ask-field:enabled').first();
    await ask.waitFor();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (row, ...rest) {
        const result = put.call(this, row, ...rest);
        if (row?.snapshot?.context?.sourceRef?.kind === 'cover') {
          IDBObjectStore.prototype.put = put;
          this.transaction.abort();
        }
        return result;
      };
    });
    await ask.fill(words);
    const failure = page.getByText('Could not keep this Ask on this device.', { exact: false }).first();
    await failure.waitFor();
    assert.equal(await page.locator('#inline-writing-body').inputValue(), '');
    await page.locator('#rail-open').tap();
    const drawer = page.locator('#rail.open');
    const tile = drawer.locator('.ol-tile[data-workspace-id="short"]');
    await tile.waitFor();
    const state = () => page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.startsWith('aim-next.monograms.'));
      return {
        url: location.href, open: Boolean(document.querySelector('#rail.open')),
        ready: document.body.dataset.ready, saved: JSON.parse(localStorage.getItem(key)),
        selected: [...document.querySelectorAll('.ol-tile[aria-pressed=true]')].map(n => n.dataset.workspaceId),
      };
    });
    const initial = { url, open: true, ready: 'true', saved: ['wide'], selected: ['wide'] };
    assert.deepEqual(await state(), initial);
    await tile.tap();
    await page.locator('#topic-navigation-status').filter({ hasText: 'Keep this page open' }).waitFor({ state: 'attached' });
    log.ask = await state();
    assert.deepEqual(log.ask, initial);
    assert.equal(await ask.inputValue(), words);
    assert.ok(await drawer.locator('#topic-navigation-status').isVisible());
    await page.screenshot({ path: join(output, key + '-ask.png') });
    log.steps.push('failed cover Ask');

    // Editing retries the journal save. The same tap must now work.
    await page.locator('#rail-close').tap();
    await ask.fill(words + ' again');
    await failure.waitFor({ state: 'hidden' });
    await page.locator('#rail-open').tap();
    await tile.tap();
    await page.waitForURL(next => next.href !== url);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    const moved = await state();
    assert.equal(moved.open, false);
    assert.deepEqual(moved.saved, ['short']);
    assert.deepEqual(moved.selected, ['short']);
    log.steps.push('saved cover Ask retry');
  } catch (error) {
    await page.screenshot({ path: join(output, key + '-ask-failure.png') }).catch(() => {});
    throw error;
  } finally { await page.close(); }
}

async function run(width, look) {
  const phone = width === 390, key = width + '-' + look;
  const log = { key, steps: [], errors: [], layout: {} };
  report.cases.push(log);
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py']);
  const { control, exit, errors } = fixtureControl(child);
  const options = { viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' };
  const page = await browser.newPage(options);
  page.setDefaultTimeout(7000);
  const tile = id => page.locator('.ol-tile[data-workspace-id="' + id + '"]');
  const row = id => page.locator('.ol-outcome[data-workspace-id="' + id + '"]');
  const tap = el => phone ? el.tap() : el.click();
  const drawer = page.locator('#rail.open');
  const ready = async () => {
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    if (phone && !await drawer.count()) await tap(page.locator('#rail-open'));
    await tile('w1').waitFor();
    await frames(page);
  };
  const selected = () => page.locator('.ol-tile[aria-pressed=true]').evaluateAll(nodes => nodes.map(n => n.dataset.workspaceId).sort());
  const unchanged = async (url, label) => {
    await frames(page);
    assert.equal(page.url(), url, label);
    assert.equal(await drawer.count(), Number(phone), label);
    assert.equal(await page.locator('body').getAttribute('data-ready'), 'true', label);
    log.steps.push(label);
  };
  const shot = async step => {
    await page.mouse.move(width - 1, 1);
    await frames(page);
    await page.screenshot({ path: join(output, key + '-' + step + '.png') });
  };
  const layout = async step => {
    await frames(page);
    const boxes = log.layout[step] = await page.locator('.ol-outcome[data-open]:visible').evaluateAll(rows => rows.map(el => {
      const box = selector => el.querySelector(selector).getBoundingClientRect();
      const left = box('.ol-row').left, title = el.querySelector('.ol-title');
      const guide = getComputedStyle(el.querySelector('.ol-topics'), '::before');
      return { id: el.dataset.workspaceId, guide: parseFloat(guide.left), disclosure: box('.ol-disclosure').width, name: box('.ol-name').left - left,
        light: el.querySelector('.outcome-light') ? box('.outcome-light').left - left : null,
        topics: box('.ol-topics').left - left, height: box('.ol-name').height,
        clipped: title.scrollWidth > title.clientWidth, titleLength: title.textContent.length,
        overflow: el.scrollWidth - el.clientWidth };
    }));
    assert.equal(boxes.length, step === 'stacked' ? 2 : 1);
    for (const b of boxes) {
      assert.equal(b.disclosure > 0, before);
      if (!before) assert.ok(b.guide >= 0);
      assert.equal(b.name, b.disclosure);
      assert.equal(b.topics, b.disclosure);
      assert.ok(b.overflow <= 1);
      if (phone) assert.ok(b.height >= 44);
      if (b.id === 'wide') assert.ok(b.clipped && b.titleLength === 300);
    }
    if (phone) {
      const box = await tile('w1').boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44);
    }
    await shot(step);
  };
  const navigate = async (id, method = 'tap') => {
    const url = page.url();
    const name = row(id).locator('.ol-name');
    if (method === 'Return') await tile(id).press('Enter');
    else await tap(tile(id));
    if (before) {
      await unchanged(url, 'control list only');
      await tap(name);
    }
    await page.waitForURL(next => next.href !== url);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await drawer.count(), 0);
    await ready();
    assert.equal(await name.getAttribute('aria-current'), 'page');
    assert.deepEqual(await selected(), [id]);
    const destination = new URL(await name.getAttribute('href'), url);
    const parameter = id === 'legacy' ? 'workspace' : 'topic';
    assert.equal(new URL(page.url()).searchParams.get(parameter), destination.searchParams.get(parameter));
    assert.ok(destination.searchParams.has(parameter));
    log.steps.push(method + ' to ' + id);
  };
  const center = async (el, fraction = .5) => {
    const box = await el.boundingBox();
    return [box.x + box.width / 2, box.y + box.height * fraction];
  };
  try {
    const { origin } = await control({ method: 'ready' });
    await control({ method: 'asks' });
    page.on('pageerror', error => log.errors.push(error.message));
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, look);
    const start = origin + '/?topic=t1';
    await page.goto(start);
    await ready();
    log.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await tap(row('w1').locator('.ol-row > .ol-new-folder'));
    const input = row('w1').locator('input:visible').first();
    await input.fill('Planning');
    await input.press('Enter');
    const folder = row('w1').locator('.ol-folder-name').filter({ hasText: 'Planning' });
    await folder.waitFor();
    for (let n = 0; n < 2; n++) {
      const expanded = await folder.getAttribute('aria-expanded');
      await tap(folder);
      assert.notEqual(await folder.getAttribute('aria-expanded'), expanded);
      await frames(page);
    }
    assert.ok(await folder.locator('svg').first().isVisible());
    await layout('single');
    await tile('wide').click({ modifiers: ['Meta'] });
    assert.deepEqual(await selected(), ['w1', 'wide']);
    await unchanged(start, 'command click');
    await layout('stacked');
    if (phone) {
      const spacing = value => page.locator('.rail-density button[data-value=' + value + ']').evaluate(button => button.click());
      await spacing('roomy');
      const waiting = row('wide').locator('.ol-waiting');
      await waiting.waitFor();
      log.waiting = await waiting.evaluate(button => {
        const row = button.parentElement;
        return {
          name: row.querySelector('.ol-name').getBoundingClientRect().left - row.getBoundingClientRect().left,
          left: button.getBoundingClientRect().left - row.getBoundingClientRect().left,
          height: button.getBoundingClientRect().height,
          margin: parseFloat(getComputedStyle(button).marginLeft),
          folder: row.querySelector('.ol-new-folder').getBoundingClientRect().height,
        };
      });
      assert.ok(log.waiting.height >= (before ? 1 : 44) && log.waiting.folder >= 44);
      assert.ok(Math.abs(log.waiting.left - log.waiting.name - log.waiting.margin) < 1);
      assert.equal(log.waiting.name, before ? 44 : 0);
      await shot('roomy');
      await spacing('regular');
      await frames(page);
    }
    await tile('wide').press('Space');
    assert.deepEqual(await selected(), ['w1']);
    await unchanged(start, 'Space');
    await tile('short').click({ modifiers: ['Shift'] });
    assert.deepEqual(await selected(), ['short', 'w1', 'wide']);
    await unchanged(start, 'shift click');
    for (const id of ['short', 'wide']) await tile(id).press('Space');
    for (const state of ['true', 'false']) {
      await tile('short').click({ modifiers: ['Alt'] });
      await page.locator('.ol-tile[data-workspace-id=short][data-dimmed=' + state + ']').waitFor();
      await unchanged(start, 'option click ' + state);
    }
    if (phone) {
      const button = tile('short');
      if (engine === 'chromium') {
        const client = await page.context().newCDPSession(page);
        const [x, y] = await center(button);
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await page.waitForTimeout(600);
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await client.detach();
        log.hold = 'emulated touch';
      } else {
        // Playwright WebKit does not provide a touch-down API.
        const pointer = { pointerType: 'touch', isPrimary: true, pointerId: 9 };
        await button.dispatchEvent('pointerdown', pointer);
        await page.waitForTimeout(600);
        await button.dispatchEvent('pointerup', pointer);
        await button.dispatchEvent('click', { detail: 1 });
        log.hold = 'dispatched touch pointer and click';
      }
      await unchanged(start, 'long press');
      assert.deepEqual(await selected(), ['short', 'w1']);
      // Release 1087 can emit a second click on Space-up while a touch
      // is still active. Exercise that immediate sequence on the candidate.
      if (before) await page.waitForFunction(node => !node.matches(':active'), await button.elementHandle());
      await button.press('Space');
      await unchanged(start, 'Space after hold');
      assert.deepEqual(await selected(), ['w1']);
    }
    await page.mouse.move(...await center(tile('short')));
    await page.mouse.down();
    const [x, y] = await center(tile('wide'), .8);
    await page.mouse.move(x, y, { steps: 9 });
    await page.locator('.ol-tile[data-drop]').waitFor();
    const [move] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'outline.order_set'),
      page.mouse.up()
    ]);
    assert.equal((await move.json()).status, 'committed');
    await unchanged(start, 'reorder');
    assert.deepEqual(await selected(), ['w1']);
    await navigate('w1');
    for (const method of ['tap', 'Return']) {
      const here = page.url();
      if (method === 'tap') await tap(tile('w1'));
      else await tile('w1').press('Enter');
      await unchanged(here, method + ' while already there');
    }
    await navigate('wide', 'Return');
    await layout('long');
    await navigate('legacy');
    await navigate('wide');
    await navigate('legacy', 'Return');

    // Refuse a departure with writing still unconfirmed. The drawer must
    // stay open throughout, even while the failed save is being reconciled.
    await page.goto(start);
    await ready();
    if (phone) await tap(page.locator('#rail-close'));
    await page.route('**/api/command', route => {
      if (route.request().postDataJSON()?.kind !== 'draft.save') return route.continue();
      log.saveBlocked = true;
      return route.abort('failed');
    });
    const body = page.locator('#inline-writing-body'), words = 'Keep this text while changing outcomes';
    await body.fill(words);
    if (phone) await tap(page.locator('#rail-open'));
    const initialSelection = await selected();
    await tap(tile('wide'));
    if (!before) {
      await page.locator('#topic-navigation-status').filter({ hasText: /Stayed here/ }).waitFor({ state: 'attached' });
      assert.ok(log.saveBlocked);
      assert.deepEqual(await selected(), initialSelection);
      if (phone) {
        const note = drawer.locator('#topic-navigation-status').filter({ hasText: /Stayed here/ });
        await note.waitFor();
        const box = await note.boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= 844);
        assert.ok(await note.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }));
        await shot('guard');
      }
    }
    await unchanged(start, 'unconfirmed writing');
    assert.equal(await body.inputValue(), words);
    if (phone && !before) await failedAsk(origin, options, key, log);
    assert.deepEqual(log.errors, []);
    console.log(key, log.steps.join(', '));
  } catch (error) {
    console.error(log.steps, log.errors, error.stack);
    log.failure = error.stack;
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) {
    if (!process.env.CASE || process.env.CASE === width + '-' + look) await run(width, look);
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
