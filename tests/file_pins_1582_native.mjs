// Use the same driver from either working directory with --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['topic-pins.mjs', 'attachment-open.mjs', 'image-rail-menu.mjs', 'stack-look.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const pdf = Buffer.from(await readFile(new URL('./fixtures/rail-preview.pdf.b64', import.meta.url), 'utf8'), 'base64').toString('ascii');
// Different colors, fingerprints and lengths. Pad the trailer without moving object offsets.
const plan = (kb, color) => pdf.replace('0 0.4 1 rg', color + ' rg')
  .replace('startxref', '%' + ' '.repeat(1024 * kb - pdf.length - 2) + '\nstartxref');
const files = [
  { name: 'West.pdf', pdf: plan(4, '0 0.4 1') },
  { name: 'East.pdf', pdf: plan(8, '1 0.4 0') },
  { name: 'Notes.txt', text: 'Meet by the pier.' },
  { name: 'Pier.png', png: [150, 105] },
];
const labels = ['PDF · 4 KB', 'PDF · 8 KB', 'FILE · 17 B', 'Picture'];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
await mkdir(out, { recursive: true });

async function check(width, look, label) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const log = { label, before, version: browser.version(), errors: [], navigationCancellations: [], menus: [], pins: [], previews: [] };
  const path = name => join(out, label + '-' + name);
  let page, navigating = false;
  try {
    const { origin } = await control({ method: 'ready' });
    const receipt = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: 't1',
      operation_id: 'harbor', body: 'Pier plans for the harbor walk.', attachments: files });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const message = receipt.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
      isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    context.setDefaultTimeout(9000);
    page = await context.newPage();
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page.on('pageerror', error => {
      const line = error.stack?.split('\n')[0] || error.message;
      if (engine === 'webkit' && navigating && line === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.')
        log.navigationCancellations.push(line);
      else log.errors.push(line);
    });
    const url = origin + '/?topic=t1&message=' + message + '&land=dossier';
    const visit = async (reload = false) => {
      navigating = true;
      if (reload) await page.reload();
      else await page.goto(url);
      navigating = false;
      await page.locator('body[data-ready=true]').waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const press = async target => {
      await target.scrollIntoViewIfNeeded();
      return phone ? target.tap() : target.click();
    };
    const capture = name => page.screenshot({ path: path(name + '.png'), animations: 'disabled' });
    const card = page.locator('.message-card[data-id="' + message + '"]');
    const grid = page.locator('.knowledge-grid');
    const strip = page.locator('#topic-pins');
    const pin = i => strip.getByRole('button', { name: files[i].name + ', ' + labels[i], exact: true });
    const menu = page.getByRole('menu');
    const showMenu = async target => {
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (!phone) await target.click({ button: 'right' });
      else {
        const box = await target.boundingBox();
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        if (engine === 'chromium') {
          const session = await context.newCDPSession(page);
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await menu.waitFor();
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await session.detach();
        } else {
          const event = { pointerId: 3, isPrimary: true, pointerType: 'touch', button: 0, clientX: point.x, clientY: point.y };
          await target.dispatchEvent('pointerdown', { ...event, buttons: 1 });
          await menu.waitFor();
          await target.dispatchEvent('pointerup', event);
        }
      }
      await menu.waitFor();
    };
    const change = async (surface, i, pinned, frame) => {
      const rail = surface === 'rail';
      if (rail) await press(page.getByRole('tab', { name: /^Knowledge/ }));
      const target = rail ? grid.locator('[data-rail-file="harbor-media-' + i + '"]') :
        i === 3 ? card.locator('.card-image img').first() : card.locator('.sent-file-tile').filter({ hasText: files[i].name });
      await target.waitFor();
      await showMenu(target);
      const choice = pinned ? 'Pin to top' : 'Unpin';
      const item = menu.getByRole('menuitem', { name: choice, exact: true });
      log.menus.push({ surface, i, items: await menu.getByRole('menuitem').allTextContents() });
      if (frame) await capture(frame);
      if (before && i !== 3) {
        assert.equal(await item.count(), 0);
        await page.keyboard.press('Escape');
      } else {
        const [response] = await Promise.all([page.waitForResponse(res => res.url() === origin + '/api/command' &&
          res.request().postDataJSON().kind === 'topic_pin.set'), press(item)]);
        const { args, target } = response.request().postDataJSON();
        assert.deepEqual(args, { kind: i === 3 ? 'picture' : 'file', pinned });
        assert.deepEqual(target, { topic_id: 't1', message_id: message, attachment_id: 'harbor-media-' + i });
        assert.equal((await response.json()).status, 'committed');
        log.pins.push({ args, target });
      }
      await menu.waitFor({ state: 'hidden' });
      if (rail) await press(page.getByRole('tab', { name: /^Feed/ }));
      if (!before || i === 3) await pin(i).waitFor({ state: pinned ? 'visible' : 'detached' });
    };
    const preview = async i => {
      const [response] = await Promise.all([
        context.waitForEvent('response', { predicate: res => res.url() === origin + '/api/media/pdf-preview' }),
        press(pin(i)),
      ]);
      const fields = new URLSearchParams(response.request().postData());
      assert.equal(response.status(), 200);
      assert.equal(response.headers()['content-type'], 'application/pdf');
      assert.equal(fields.get('media_id'), 'harbor-media-' + i);
      assert.equal(fields.get('message_id'), message);
      const sha256 = createHash('sha256').update(files[i].pdf).digest('hex');
      assert.equal(fields.get('sha256'), sha256);
      log.previews.push({ name: files[i].name, sha256, status: response.status() });
      for (const popup of context.pages()) if (popup !== page) await popup.close();
      await page.bringToFront();
      assert.equal(await strip.locator('.topic-pin-panel:visible').count(), 0);
    };
    await visit();
    log.assets = await verifyPencilBuild(page, build);
    await change('message', 0, true, 'message');
    await change('rail', 1, true, 'rail');
    if (!before) {
      await visit(true);
      for (const i of [0, 1]) {
        await pin(i).waitFor();
        assert.equal(await pin(i).getAttribute('aria-expanded'), null);
        assert.equal(await pin(i).locator('.topic-pin-title').textContent(), files[i].name);
        assert.equal(await pin(i).locator('.topic-pin-kind').textContent(), labels[i]);
        assert.ok(await pin(i).locator('.topic-pin-kind').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.ok(await pin(i).locator('.topic-pin-icon svg').evaluate(el => el.getBoundingClientRect().width > 10));
        assert.equal(await pin(i).locator('svg path').getAttribute('d'), 'M4 1.5h5.5L13 5v9.5H4z M9.5 1.5V5H13');
      }
      assert.ok(await strip.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await strip.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await capture('both');
      await preview(0);
      await preview(1);
      await change('rail', 0, false);
      await visit(true);
      await pin(1).waitFor();
      assert.equal(await strip.locator('.topic-pin-open').count(), 1);
      await preview(1);
      await change('message', 1, false);
      const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Unpinned.' }).getByRole('button', { name: 'Undo', exact: true });
      await press(undo);
      await pin(1).waitFor();
      await preview(1);
      log.undo = 'East.pdf';
      await change('message', 1, false);
      await change('message', 2, true);
      const [tab] = await Promise.all([context.waitForEvent('page'), press(pin(2))]);
      await tab.getByRole('heading', { name: files[2].name }).waitFor();
      const link = tab.getByRole('link', { name: 'Download', exact: true });
      const [download] = await Promise.all([tab.waitForEvent('download'), press(link)]);
      assert.equal(download.suggestedFilename(), files[2].name);
      assert.equal(await readFile(await download.path(), 'utf8'), files[2].text);
      log.download = download.suggestedFilename();
      await tab.close();
      await change('rail', 2, false);
    }
    await change('message', 3, true);
    await press(pin(3));
    const picture = strip.locator('[data-kind=picture] .topic-pin-open');
    assert.equal(await picture.getAttribute('aria-expanded'), 'true');
    navigating = phone;
    await press(strip.locator('.topic-pin-picture'));
    if (phone) {
      await page.locator('#image-page img[alt="Pier.png"]').waitFor();
      await visit();
    } else {
      const viewer = page.locator('.image-window');
      await viewer.locator('.floating-window-body img').waitFor();
      await press(viewer.getByRole('button', { name: 'Close window' }));
    }
    await picture.waitFor({ state: 'attached' });
    await change('message', 3, false);
    // The expanded picture's button is already hidden from the accessibility tree.
    await picture.waitFor({ state: 'detached' });
    assert.equal(await strip.locator('.topic-pin-open').count(), 0);
    assert.deepEqual(log.errors, []);
    log.passed = true;
  } catch (error) {
    await page?.screenshot({ path: path('failure.png') }).catch(() => {});
    log.failure = String(error);
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(log, null, 2));
    await page?.context().close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (!new RegExp(filter).test(label)) continue;
    await check(width, look, label);
    console.log(label, before ? 'before' : 'after', 'passed');
  }
} finally { await browser.close(); }
