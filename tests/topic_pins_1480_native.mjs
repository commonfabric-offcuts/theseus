// Run from either checkout. Pass OUT chromium|webkit [label regex] [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css']);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const longName = 'Trail inspection checklist ' + 'N'.repeat(273);
const shapes = [[820, 200], [240, 800], [18, 14]];

async function check(width, look, scheme, label) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const facts = { label, before, browser: browser.version(), scheme, errors: [], frames: [] };
  const path = name => join(out, label + '-' + name);
  let page;
  try {
    const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const topic_id = 't1', item_id = 'trail-notes';
    const command = async (kind, target, args, expected = {}) => committed(await api.command({
      v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } },
    }));
    const post = async (sender, body, extra) => committed(await control({ method: 'agent_message',
      operation_id: crypto.randomUUID(), topic_id, source: 'topic', sender, body, ...extra })).message_id;
    const root = await post(actor, 'Reopen the waterfront trail', { divergence_reason: 'Trail fixture.' });
    const reply = await post(agent, 'Meet by the south gate at nine.', { reply_to: root, join: true,
      reply_without_quote: 'A route update for the walk.' });
    committed(await control({ method: 'stack_act', kind: 'stack.birth', operation_id: crypto.randomUUID(),
      sender: agent, message_id: root, args: { nature: 'Build', reply_id: reply,
        stands: 'The footbridge needs a final inspection.', done_when: 'The trail is open to walkers.' } }));
    const map = await post(actor, 'Views from the pier.', { divergence_reason: 'Photographs.',
      attachments: shapes.map((png, i) => ({ name: ['Coast trail.png', 'Tall cliffs.png', 'Gate.png'][i], png })) });
    const source = await api.view('source', { source_ref: { kind: 'message', id: map } });
    const note = { title: 'Bridge inspection checklist', body: '## Before the gate opens\n\n' +
      Array.from({ length: 17 }, (_, i) => '- Inspect the railing at post ' + (i + 1) + '.').join('\n'), attachments: [], references: [] };
    await command('memory.create', { item_id, owner_scope: { kind: 'topic', id: topic_id } }, note, { item_revision: 0 });
    const seed = (kind, target) => command('topic_pin.set', { topic_id, ...target }, { kind, pinned: true });
    const photo = i => seed('picture', { message_id: map, attachment_id: source.attachments[i].id });
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: scheme, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const queries = [];
    page.on('request', req => { if (req.url().endsWith('/api/view')) queries.push(req.postDataJSON().name); });
    let leaving = false;
    facts.departureCancellations = [];
    page.on('pageerror', e => {
      // WebKit reports cancelled reads from the outgoing document until navigation commits.
      if (engine === 'webkit' && leaving && e.message.endsWith(new URL(origin).host + '/api/view due to access control checks.'))
        facts.departureCancellations.push(e.message);
      else facts.errors.push(e.message);
    });
    const strip = page.locator('#topic-pins');
    const pins = strip.locator('.topic-pin:not([hidden])');
    const icon = i => pins.nth(i).locator('.topic-pin-open');
    const panel = i => pins.nth(i).locator('.topic-pin-panel');
    const press = button => phone ? button.tap() : button.click();
    const capture = async (name, target = strip) => {
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: path(name + '.png'), animations: 'disabled' });
      facts.frames.push(name);
    };
    const count = n => page.waitForFunction(n => document.querySelectorAll('.topic-pin:not([hidden])').length === n, n);
    const visit = async (n, extra = '') => {
      const summary = page.waitForResponse(r => r.url().endsWith('/api/view') && r.request().postDataJSON().name === 'topic_pins');
      leaving = page.url() !== 'about:blank';
      await page.goto(origin + '/?topic=t1' + extra, { waitUntil: 'commit' });
      leaving = false;
      await page.locator('body[data-ready=true]').waitFor();
      await summary;
      await count(n);
      assert.equal(await strip.isVisible(), n > 0);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    await visit(0);
    facts.assets = await verifyPencilBuild(page, build);
    await seed('cover', { message_id: root });
    await visit(1);
    await capture('one');
    await photo(0);
    await seed('page', { item_id });
    await seed('message', { message_id: reply });
    await photo(1);
    await visit(5);
    await icon(4).scrollIntoViewIfNeeded();
    for (const i of [1, 4]) {
      await icon(i).locator(before ? 'img[src]' : 'img[data-pin-picture-ready]:visible').evaluate(img => img.decode());
    }
    await capture('five');
    await photo(2);
    await seed('dossier', { message_id: root });
    await visit(5);
    const more = strip.locator('.topic-pins-more');
    assert.equal(await more.textContent(), '+2 more');
    await press(more);
    await count(7);
    if (!before) {
      // Revealing overflow pins starts a new thumbnail read. Verify the actual
      // pixels, not just the presence of a placeholder or loading element.
      await icon(5).scrollIntoViewIfNeeded();
      assert.equal(await icon(5).locator('img[data-pin-picture-ready]:visible').evaluate(async img => {
        await img.decode();
        return img.naturalWidth > 0 && img.naturalHeight > 0;
      }), true);
    }
    await capture('seven');
    if (before) {
      facts.oldLayout = await strip.locator('.topic-pins-heading').count();
      assert.equal(facts.oldLayout, 1);
      assert.deepEqual(facts.errors, []);
      return;
    }
    assert.equal(queries.filter(name => name === 'memory_current').length, 0);
    assert.equal(await strip.locator('.topic-pins-heading,.topic-pin-kind').count(), 0);
    assert.equal(await strip.locator('.topic-pins-lead svg').count(), 1);
    const measure = async () => strip.evaluate(el => {
      const box = selector => el.querySelector(selector).getBoundingClientRect();
      const luma = color => {
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map(v => v / 255)
          .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const bg = luma(getComputedStyle(el).backgroundColor);
      const titles = [...el.querySelectorAll('.topic-pin:not([hidden]) .topic-pin-title')];
      const ratios = titles.map(node => {
        const fg = luma(getComputedStyle(node).color);
        return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
      });
      const icons = [...el.querySelectorAll('.topic-pin:not([hidden]) .topic-pin-icon')].map(node => node.getBoundingClientRect());
      return { overflow: el.scrollWidth - el.clientWidth, contrast: Math.min(...ratios),
        width: box('.topic-pin-icon').width, height: box('.topic-pin-icon').height,
        columns: icons.filter(r => r.y === icons[0].y).length, lines: Math.max(...titles.map(n =>
          n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight))) };
    });
    facts.layout = await measure();
    assert.ok(facts.layout.contrast >= 4.5 && facts.layout.overflow <= 1 && facts.layout.lines <= 2.1, JSON.stringify(facts.layout));
    assert.equal(facts.layout.width, phone ? 54 : 64);
    assert.equal(facts.layout.height, facts.layout.width);
    if (phone) assert.equal(facts.layout.columns, 4);
    const tile = icon(2), menu = page.getByRole('menu', { name: 'Pin actions' });
    const actions = pins.nth(2).locator('.topic-pin-actions'), remove = pins.nth(2).locator('.topic-pin-remove');
    if (phone) {
      assert.ok((await more.boundingBox()).height >= 44);
      assert.equal(await remove.evaluate(el => getComputedStyle(el).opacity), '1');
      const hit = await remove.evaluate(el => el.offsetWidth - 2 * parseFloat(getComputedStyle(el, '::before').top));
      assert.ok(hit >= 44, String(hit));
      await tile.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 200 });
      await menu.waitFor();
      await tile.dispatchEvent('pointerup', { pointerType: 'touch' });
      await menu.getByRole('menuitem', { name: 'Unpin' }).dispatchEvent('click', { detail: 1 });
      assert.equal(await menu.isVisible(), true, 'a held finger cannot accidentally unpin');
      await tile.dispatchEvent('click', { detail: 1 });
      assert.equal(await panel(2).isVisible(), false);
    } else {
      await page.mouse.move(0, 0);
      assert.equal(await remove.evaluate(el => getComputedStyle(el).opacity), '0');
      await tile.hover();
      assert.equal(await actions.evaluate(el => getComputedStyle(el).opacity), '1');
      await capture('hover');
      await page.mouse.move(0, 0);
      await tile.focus();
      assert.equal(await remove.evaluate(el => getComputedStyle(el).opacity), '1');
      await capture('focus');
      await press(actions);
    }
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Open in window', 'Copy link', 'Unpin']);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await icon(1).press('Shift+F10');
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Open in window', 'Open in topic', 'Copy link', 'Unpin']);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    const open = async i => {
      await press(icon(i));
      await panel(i).locator('.topic-pin-head').waitFor();
      assert.equal(await icon(i).getAttribute('aria-expanded'), 'true');
      if (phone) assert.ok(await panel(i).locator('.topic-pin-head button').evaluateAll(buttons =>
        buttons.every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44)));
    };
    await open(0);
    await panel(0).locator('.cover-ask-field').waitFor();
    assert.equal(await panel(0).locator('.cover-deep-toggle,.cover-refresh-glyph').count(), 2);
    await capture('cover', panel(0));
    await open(2);
    await panel(2).locator('.topic-pin-preview[data-fade]').waitFor();
    assert.match(await panel(2).locator('.topic-pin-page-foot').innerText(), /19 lines · edited .*Open page/s);
    await capture('page', panel(2));
    await open(3);
    await panel(3).locator('.topic-pin-source').waitFor();
    assert.equal(await panel(3).locator('.topic-pin-source').textContent(), 'Open in topic ›');
    await open(6);
    await panel(6).locator('[data-pin-message]').first().waitFor();
    for (const [j, i] of [1, 4, 5].entries()) {
      await open(i);
      const image = panel(i).locator('.topic-pin-picture img:visible');
      await image.waitFor();
      const size = await image.evaluate(img => [img.width, img.height, img.naturalWidth, img.naturalHeight]);
      const original = await image.evaluate(img => parseFloat(img.style.getPropertyValue('--picture-source-width')));
      if (original) assert.equal(original, shapes[j][0]);
      else assert.deepEqual(size.slice(2), shapes[j]);
      await panel(i).locator('.topic-pin-head-icon img[src]:visible').evaluate(img => img.decode());
      assert.ok(size[1] <= 416 && Math.abs(size[0] - size[1] * shapes[j][0] / shapes[j][1]) <= 3, JSON.stringify(size));
      if (i === 5) assert.deepEqual(size.slice(0, 2), shapes[j]);
      await capture('picture-' + j, panel(i));
    }
    // Keep one title in the strip for the sticky header and panel ordering checks.
    await press(panel(0).locator('.topic-pin-fold'));
    // The pin observer may not have run in the first sticky frame. Scroll a
    // name behind the tabs and check the paint order in the very same task.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.locator('.topic-header-bar:not([data-pinned])').waitFor();
    facts.header = await icon(0).locator('.topic-pin-title').evaluate(el => {
      const bar = document.querySelector('.topic-header-bar');
      window.scrollBy({ top: el.getBoundingClientRect().top - 6, behavior: 'instant' });
      const rect = el.getBoundingClientRect(), top = bar.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { pinned: bar.hasAttribute('data-pinned'), overlap: y >= top.top && y < top.bottom,
        covered: bar.contains(document.elementFromPoint(x, y)), fill: getComputedStyle(bar).backgroundColor };
    });
    assert.equal(facts.header.pinned, false);
    assert.ok(facts.header.overlap && facts.header.covered, JSON.stringify(facts.header));
    assert.doesNotMatch(facts.header.fill, /transparent|rgba.*,[ ]?0\)$/);
    await page.screenshot({ path: path('sticky.png'), animations: 'disabled' });
    assert.ok(await icon(0).evaluate(el => el.getBoundingClientRect().bottom <=
      document.querySelector('.topic-pin-panel:not([hidden])').getBoundingClientRect().top + 1));
    await open(0);
    const panels = strip.locator('.topic-pin-panel:visible');
    const gap = () => page.locator('#messages > .reply-stack:visible').first().evaluate(stack =>
      stack.getBoundingClientRect().top - document.querySelector('#topic-pins').getBoundingClientRect().bottom);
    facts.openGap = await gap();
    assert.equal(await panels.count(), 7);
    const order = await panels.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
    assert.ok(order.every((y, i) => i === 0 || y > order[i - 1]));
    assert.equal(await strip.locator('.topic-pin-line:visible').count(), 0);
    await press(more);
    assert.equal(await panels.count(), 5);
    await press(more);
    await panel(5).locator('.topic-pin-picture img:visible').waitFor();
    assert.equal(await panels.count(), 7);
    await press(panel(0).locator('.topic-pin-fold'));
    await press(panel(4).locator('.topic-pin-fold'));
    assert.equal(await panels.count(), 5);
    await visit(5);
    await panel(1).locator('.topic-pin-picture img:visible').waitFor();
    await panel(2).locator('.topic-pin-preview').waitFor();
    await panel(3).locator('.topic-pin-source').waitFor();
    assert.equal(await panels.count(), 3);
    assert.equal(await panel(0).isVisible(), false);
    assert.equal(await panel(4).isVisible(), false);
    await capture('reloaded', panel(1));
    facts.restoredGap = await gap();
    assert.ok(Math.abs(facts.restoredGap - facts.openGap) <= 1, JSON.stringify([facts.openGap, facts.restoredGap]));
    const visiblePicture = panel(1).locator('.topic-pin-picture');
    await visiblePicture.focus();
    const pictureButton = await visiblePicture.elementHandle();
    const beforeReads = queries.filter(name => name === 'memory_current').length;
    await post(actor, 'The west gate is open.', { reply_to: reply, reply_without_quote: 'Confirmed at the gate.' });
    await panel(3).getByText('1 reply · Open in topic ›', { exact: true }).waitFor();
    assert.equal(await pictureButton.evaluate(n => n.isConnected && n === document.activeElement), true);
    assert.equal(queries.filter(name => name === 'memory_current').length, beforeReads);
    await command('memory.revise', { item_id }, { ...note, title: longName }, { item_revision: 1 });
    await panel(2).getByText(longName, { exact: true }).waitFor();
    await press(panel(2).locator('.topic-pin-fold'));
    await tile.press('Shift+F10');
    assert.equal(await menu.locator('.menu-heading').textContent(), longName);
    await page.keyboard.press('Escape');
    facts.long = await measure();
    assert.ok(facts.long.overflow <= 1 && facts.long.lines <= 2.1, JSON.stringify(facts.long));
    await open(2);
    await panel(2).getByText(longName, { exact: true }).waitFor();
    await capture('long', panel(2));
    if (!phone) {
      const popout = page.locator(`[data-window-message="${reply}"]`);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt === 0) await press(panel(3).locator('.topic-pin-launch'));
        else {
          await press(panel(3).locator('.topic-pin-menu'));
          await press(menu.getByRole('menuitem', { name: 'Open in window' }));
        }
        await popout.waitFor();
        await press(popout.locator('.message-window-close'));
        await popout.waitFor({ state: 'hidden' });
      }
    }
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    });
    await press(panel(2).locator('.topic-pin-menu'));
    await press(menu.getByRole('menuitem', { name: 'Copy link' }));
    const copied = new URL(await page.evaluate(() => window.copied));
    assert.equal(copied.searchParams.get('topic'), topic_id);
    assert.equal(copied.searchParams.get('page'), item_id);
    await press(more);
    await press(panel(6).locator('.topic-pin-fold'));
    for (let attempt = 0; attempt < 2; attempt++) {
      await icon(6).press('Delete');
      await count(6);
      await press(page.getByRole('button', { name: 'Undo', exact: true }).last());
      await count(7);
    }
    await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
    await visit(5, '&message=' + root + '&land=dossier');
    await page.locator('#messages [data-center-dossier]').first().waitFor();
    await panel(2).locator('.topic-pin-preview').waitFor();
    assert.ok(await strip.evaluate(el => el.getBoundingClientRect().bottom <=
      document.querySelector('#messages [data-center-dossier]').getBoundingClientRect().top + 1));
    await capture('single', icon(0));
    await press(panel(2).locator('.topic-pin-menu'));
    await press(menu.getByRole('menuitem', { name: 'Open in window' }));
    await page.locator('.notebook-sheet .notebook-menu').waitFor();
    assert.deepEqual(facts.errors, []);
  } catch (error) {
    facts.error = String(error);
    await page?.screenshot({ path: path('failure.png') }).catch(() => {});
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(facts, null, 2));
    await page?.close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
try {
  await mkdir(out, { recursive: true });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    for (const scheme of ['dark', 'light']) {
      const label = [engine, width, look, scheme].join('-');
      if (!new RegExp(filter).test(label)) continue;
      await check(width, look, scheme, label);
      console.log(label, before ? 'before' : 'after', 'passed');
    }
  }
} finally { await browser.close(); }
