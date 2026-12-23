// Run this driver from the candidate or from the approved Core base with --before.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['workspace-links.mjs', 'topic-pins.mjs', 'stack-look.css', 'rails.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const host = 'harbor-operations-and-maintenance.north-coast.example.invalid';
const url = 'https://' + host + '/hours';
const title = 'Harbor operations '.padEnd(300, 'X');
// Playwright can suppress favicon requests during interception. Serve a real icon
// on a separate local origin for the preview and check its request headers.
const iconRequests = [];
const site = createServer((req, res) => {
  if (req.url === '/favicon.ico') {
    iconRequests.push(req.headers.referer ?? null);
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="11" fill="#287cbc"/></svg>');
  } else res.end('Garden');
});
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const preview = 'http://127.0.0.1:' + site.address().port + '/preview/garden';
await mkdir(out, { recursive: true });

async function check(width, look, name) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const path = suffix => join(out, name + '-' + suffix);
  const log = { before, name, version: browser.version(), writes: [], errors: [], menus: [] };
  let context, page;
  try {
    const { origin, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const command = async (kind, target, args, revisions = {}) => {
      const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
        expected: { authority: { authority_id, authority_epoch }, ...revisions } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      return receipt.result;
    };
    const save = removed => command('workspace.link_set', { workspace_id: 'w1' }, { url, title, removed },
      { link_revision: removed ? 1 : 0 });
    const { link } = await save(false);
    const message = await control({ method: 'agent_message', sender: 'person', topic_id: 't1', source: 'topic',
      operation_id: 'harbor', body: '[Garden plan](' + preview + ')', attachments: [{ name: 'Pier.txt', text: 'Pier hours.' }] });
    assert.equal(message.status, 'committed');
    await command('topic_pin.set', { topic_id: 't1', message_id: message.result.message_id, attachment_id: 'harbor-media-0' },
      { kind: 'file', pinned: true });
    context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    const iconStart = iconRequests.length;
    await context.route(url, route => route.fulfill({ contentType: 'text/html', body: 'Harbor' }));
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => log.errors.push(error.message));
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.lastCopy = text; } } });
    }, look);
    page.on('request', req => {
      if (req.url() !== origin + '/api/command') return;
      const { kind, args, target } = req.postDataJSON();
      if (kind === 'workspace.link_set' || kind === 'topic_pin.set') log.writes.push({ kind, target, args });
    });
    const press = async node => {
      await node.scrollIntoViewIfNeeded();
      return phone ? node.tap() : node.click();
    };
    const tab = label => press(page.getByRole('tab', { name: label }));
    const capture = suffix => page.screenshot({ path: path(suffix + '.png'), animations: 'disabled' });
    const grid = page.locator('.knowledge-grid');
    const saved = grid.locator('[data-outcome-link="' + url + '"]');
    const unsaved = grid.locator('[data-outcome-link="' + preview + '"]');
    const strip = page.locator('#topic-pins');
    const tile = strip.locator('.topic-pin[data-kind="link"]');
    const file = strip.locator('.topic-pin[data-kind="file"]');
    const menu = page.getByRole('menu');
    const choose = name => press(menu.getByRole('menuitem', { name, exact: true }));
    const show = async (target, contextMenu = false) => {
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (!phone && contextMenu) await target.click({ button: 'right' });
      else if (!phone) await press(target.locator('..').locator('.topic-pin-actions'));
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
      if (phone) assert.equal(await page.evaluate(() => getSelection().toString()), '', 'hold must leave no text selected');
      const labels = await menu.getByRole('menuitem').allTextContents();
      log.menus.push(labels);
      return labels;
    };
    const expectPin = async (node, pinned, contextMenu = false) => {
      const labels = await show(node, contextMenu);
      assert.ok(labels.includes('Copy link'));
      const name = pinned ? 'Unpin' : 'Pin to top';
      if (before) { assert.ok(!labels.includes(name)); return; }
      assert.equal(labels[labels.indexOf('Copy link') + 1], name);
      if (!pinned && node === saved) await capture('knowledge');
      await Promise.all([page.waitForResponse(res => res.url() === origin + '/api/command' &&
        res.request().postDataJSON().kind === 'topic_pin.set'), choose(name)]);
      await menu.waitFor({ state: 'hidden' });
    };

    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    log.assets = await verifyPencilBuild(page, build);
    await file.locator('.topic-pin-open').waitFor();
    await tab(/^Knowledge/);
    await saved.waitFor();
    const letter = await saved.locator('.knowledge-site').textContent();
    assert.equal(letter, 'H');
    await capture('shelf');
    await expectPin(saved, false, !phone);
    if (before) {
      await capture('knowledge');
      assert.deepEqual(log.errors, []);
      return;
    }
    await tab(/^Feed/);
    await tile.locator('.topic-pin-open').waitFor();
    assert.deepEqual(log.writes[0], { kind: 'topic_pin.set', target: { topic_id: 't1', link_seq: link.seq },
      args: { kind: 'link', pinned: true } });
    const open = tile.locator('.topic-pin-open');
    const metrics = await tile.evaluate(el => {
      const texts = ['.topic-pin-title', '.topic-pin-kind'].map(selector => {
        const node = el.querySelector(selector);
        return { text: node.textContent, ellipsis: getComputedStyle(node).textOverflow, clipped: node.scrollWidth > node.clientWidth };
      });
      const height = node => node.querySelector('.topic-pin-open').getBoundingClientRect().height;
      return { texts, height: height(el), fileHeight: height(el.parentElement.querySelector('[data-kind=file]')) };
    });
    log.metrics = metrics;
    assert.deepEqual(metrics.texts, [title, host].map(text => ({ text, ellipsis: 'ellipsis', clipped: true })));
    assert.equal(metrics.height, metrics.fileHeight);
    assert.equal(await open.getAttribute('aria-expanded'), null);
    assert.equal(await open.locator('.knowledge-site').textContent(), letter);
    assert.equal(await open.locator('.link-browser-fallback').count(), 0);
    assert.ok(await open.evaluate(el => {
      const image = el.querySelector('.link-favicon');
      return !image || getComputedStyle(image).opacity === '0';
    }));
    await capture('strip');
    assert.deepEqual(await show(open), ['Open', 'Copy link', 'Unpin']);
    const heading = menu.locator('.menu-heading');
    assert.equal(await heading.textContent(), title);
    assert.ok(await heading.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await menu.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
    await capture('menu');
    await choose('Copy link');
    await page.waitForFunction(value => window.lastCopy === value, url);
    const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 8000 }), press(open)]);
    await popup.waitForURL(url);
    await popup.close();
    await context.unroute(url);
    await page.bringToFront();
    await tab(/^Knowledge/);
    await expectPin(saved, true);
    await tab(/^Feed/);
    await tile.waitFor({ state: 'detached' });
    await tab(/^Knowledge/);
    await unsaved.waitFor();
    const previewTitle = await unsaved.evaluate(el => el.linkRecord.title);
    await expectPin(unsaved, false);
    await page.getByText('Saved to Links and pinned.', { exact: true }).waitFor();
    await capture('preview');
    const [write, pin] = log.writes.slice(-2);
    assert.deepEqual(write, { kind: 'workspace.link_set', target: { workspace_id: 'w1' },
      args: { url: preview, title: previewTitle, removed: false } });
    const links = await api.view('workspace_links', { workspace_id: 'w1' });
    assert.equal(pin.target.link_seq, links.items.find(item => item.url === preview).seq);
    await tab(/^Feed/);
    await tile.locator('.topic-pin-open').waitFor();
    await page.waitForFunction(() => document.querySelector('#topic-pins .link-favicon')?.naturalWidth > 0);
    assert.equal(await open.locator('.link-favicon').evaluate(el => getComputedStyle(el).opacity), '1');
    assert.equal(await open.locator('.knowledge-site').count(), 0);
    assert.equal(await open.locator('.link-browser-fallback').count(), 0);
    log.iconRequests = iconRequests.slice(iconStart);
    assert.ok(log.iconRequests.length && log.iconRequests.every(value => value === null));
    await capture('icon');
    await press(tile.locator('.topic-pin-remove'));
    await tile.waitFor({ state: 'detached' });
    await tab(/^Knowledge/);
    await expectPin(saved, false);
    await tab(/^Feed/);
    await tile.locator('.topic-pin-open').waitFor();
    await save(true);
    await tile.getByText('Link removed', { exact: true }).waitFor();
    assert.ok(!(await tile.evaluate(el => el.outerHTML)).includes(host));
    assert.ok(await tile.locator('.topic-pin-title').evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
    assert.equal(await open.locator('.knowledge-site').count(), 0);
    assert.equal(await open.locator('.link-browser-fallback').evaluate(el => getComputedStyle(el).opacity), '0.65');
    assert.deepEqual(await show(open), ['Unpin']);
    await capture('removed');
    await page.keyboard.press('Escape');
    await open.press('Delete');
    await tile.waitFor({ state: 'detached' });
    assert.equal(log.writes.at(-1).target.link_seq, link.seq);
    assert.deepEqual(log.errors, []);
  } catch (error) {
    await page?.screenshot({ path: path('failure.png') }).catch(() => {});
    log.failure = String(error);
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(log, null, 2));
    await context?.close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const name = [engine, width, look].join('-');
    if (!new RegExp(filter).test(name)) continue;
    await check(width, look, name);
    console.log(name, before ? 'control' : 'candidate', 'passed');
  }
} finally { site.close(); await browser.close(); }
