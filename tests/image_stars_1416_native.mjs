// Real HTTP fixture, two independent readers of the same actor's commit feed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const checks = [], faults = [];
const longName = 'Ferry schedule '.padEnd(296, 'x') + '.png';
let browser, page;
try {
  const { origin, actor, agent, instance_id, token } = await control({ method: 'ready' });
  const topic = 'starred-picture';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ferry timetable' }, { id: 'today-fixture', title: 'Today' }] });
  const message = await control({ method: 'agent_message', sender: agent, operation_id: '1416-picture',
    topic_id: topic, source: 'topic', join: true, member: true, divergence_reason: 'Picture star fixture.',
    addressees: [actor], intent: 'tell', body: 'Two sailings for Saturday.',
    attachments: [{ name: longName, png: [900, 500] }, { name: 'Evening.png', png: [400, 800] }] });
  assert.equal(message.status, 'committed', JSON.stringify(message));
  const mid = message.result.message_id;
  const note = await control({ method: 'agent_page', operation_id: '1416-note', item_id: 'n1416',
    topic_id: 't1', title: 'Notebook test', body: '## Short route\n\nKeep the Notebook open.' });
  assert.equal(note.status, 'committed', JSON.stringify(note));
  browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  const row = '#outline .ol-pictures[data-parent-topic-id="' + topic + '"] a.ol-image';
  const panel = '.image-window';
  const load = async (tab, path) => {
    await tab.goto(origin + '/' + path);
    await tab.locator('body[data-ready=true]').waitFor();
  };
  const capture = name => page.screenshot({ path: resolve(out, name + '.png') });
  const screen = async (width, look, density, colorScheme) => {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      colorScheme, reducedMotion: 'reduce', hasTouch: phone, isMobile: phone });
    await context.addInitScript(({ actor, instance_id, look, density, origin }) => {
      if (window.top !== window || location.origin !== origin) return;
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-rail-spacing', density);
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
    }, { actor, instance_id, look, density, origin });
    context.on('page', tab => {
      tab.setDefaultTimeout(10000);
      tab.on('pageerror', error => faults.push(error.message));
    });
    return context;
  };
  const menu = () => page.getByRole('menu', { name: 'Image', exact: true });
  const item = name => menu().getByRole('menuitem', { name, exact: true });
  const toast = async (words, undo = false) => {
    const notice = page.locator('.kept-dossier-toast').filter({ hasText: words }).last();
    await notice.waitFor();
    if (undo) await notice.getByRole('button', { name: 'Undo' }).click();
  };
  const open = async () => {
    const address = page.url();
    const scroll = () => page.evaluate(() => document.querySelector('#main').scrollTop);
    const before = await scroll();
    await page.locator(row).click({ modifiers: ['Alt'] });
    await page.locator(panel + ' .floating-window-body img').waitFor();
    assert.equal(page.url(), address);
    assert.equal(await scroll(), before);
    const box = await page.locator(panel).boundingBox();
    assert.ok(Math.abs(1440 - box.x - box.width) <= 30 && Math.abs(900 - box.y - box.height) <= 30, JSON.stringify(box));
    await page.locator(row).click({ modifiers: ['Alt'] });
    assert.equal(await page.locator(panel).count(), 1);
    await page.locator(panel).getByRole('link', { name: 'Open message ›' }).waitFor();
    return box;
  };

  const initial = await screen(1440, 'black', 'regular', 'dark');
  page = await initial.newPage();
  const other = await initial.newPage();
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const boot = await (await initial.request.get(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = boot.authority;
  const companion = await control({ method: 'agent_page', operation_id: '1416-companion', item_id: 'ferry-note',
    topic_id: topic, title: 'Timetable notes', body: '## Departure times' });
  assert.equal(companion.status, 'committed', JSON.stringify(companion));
  for (const [kind, target] of [['memory.star', { item_id: 'ferry-note' }], ['message.star', { message_id: mid }]]) {
    const response = await initial.request.post(origin + '/api/command', { headers, data: {
      v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args: { starred: true },
      expected: { authority: { authority_id, authority_epoch }, star_revision: 0 },
    } });
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  }
  const requests = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) requests.push(request.postDataJSON().name);
  });
  await load(other, '?topic=t1');
  await load(page, '?topic=' + topic);
  await page.locator('.message-card[data-id="' + mid + '"] .card-image img').first().click();
  const header = page.locator(panel + ' .picture-star');
  await header.waitFor();
  assert.equal(await header.getAttribute('aria-pressed'), 'false');
  assert.equal(await header.locator('svg').getAttribute('width'), '15');
  assert.equal(await page.locator(panel + ' header .floating-window-action').first().getAttribute('aria-label'), 'Star picture');
  assert.equal(requests.includes('image_stars'), false);
  await header.click();
  await page.locator(row).waitFor();
  await toast('Starred picture', true);
  await page.locator(row).waitFor({ state: 'detached' });
  await header.click();
  await other.locator(row).waitFor();
  await page.locator(panel).getByRole('button', { name: 'More image actions' }).click();
  await item('Unstar picture').click();
  await page.locator(row).waitFor({ state: 'detached' });
  await other.locator(row).waitFor({ state: 'detached' });
  await page.locator(panel).getByRole('button', { name: 'More image actions' }).click();
  await item('Star picture').click();
  await page.locator(row).waitFor();
  await page.locator(row).click({ button: 'right' });
  await item('Unstar picture').click();
  await page.locator(row).waitFor({ state: 'detached' });
  await toast('Unstarred picture', true);
  await page.locator(row).waitFor();
  await page.locator(panel).getByRole('button', { name: 'Unstar picture' }).click();
  await page.locator(row).waitFor({ state: 'detached' });
  await page.locator(panel).getByRole('button', { name: 'Close window' }).click();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  const file = page.locator('.knowledge-resources [data-rail-image] img').first();
  await file.click({ button: 'right' });
  await item('Star picture').waitFor();
  await capture('knowledge-menu');
  await item('Star picture').click();
  await page.locator(row).waitFor();
  await file.click({ button: 'right' });
  await item('Unstar picture').click();
  await page.locator(row).waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: 'Feed', exact: true }).click();
  await page.locator('.message-card[data-id="' + mid + '"] .card-image img').first().click();
  await page.locator(panel).getByRole('button', { name: 'Star picture' }).click();
  await page.locator(row).waitFor();
  const original = page.url();
  const [pictureTab] = await Promise.all([initial.waitForEvent('page', { timeout: 10000 }),
    page.locator(row).click({ modifiers: ['Meta'] })]);
  await pictureTab.locator('#image-page .picture-star').waitFor();
  assert.equal(new URL(pictureTab.url()).searchParams.get('message'), mid);
  await pictureTab.close();
  assert.equal(page.url(), original);
  await page.locator(row).click();
  const pageButton = page.locator('#image-page .picture-star');
  await pageButton.waitFor();
  assert.equal(await pageButton.textContent(), '★ Starred');
  assert.equal(new URL(page.url()).searchParams.get('message'), mid);
  await pageButton.click();
  await page.getByRole('button', { name: 'Star picture', exact: true }).waitFor();
  assert.equal(await pageButton.textContent(), '☆ Star');
  await pageButton.click();
  await page.getByRole('button', { name: 'Unstar picture' }).waitFor();
  await capture('picture-page');
  await page.getByRole('link', { name: 'Open message ›' }).click();
  await page.locator('.message-card[data-id="' + mid + '"]').first().waitFor();
  checks.push({ controls: 'header, window menu, right and left rails, picture page, Undo, second tab' });
  await initial.close();

  for (const [i, path] of ['?topic=today-fixture', '?workspace=w1', '?topic=t1', '?topic=t1&page=n1416'].entries()) {
    const look = ['black', 'paper'][i % 2], density = ['regular', 'compact'][i % 2];
    const scheme = i < 2 ? 'dark' : 'light';
    const context = await screen(1440, look, density, scheme);
    page = await context.newPage();
    const views = [];
    page.on('request', r => { if (r.url().endsWith('/api/view')) views.push(r.postDataJSON()); });
    await load(page, path);
    await page.locator(row).waitFor();
    assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.look,
      document.documentElement.hasAttribute('data-rail-regular'), matchMedia('(prefers-color-scheme: dark)').matches]),
    [look, density === 'regular', scheme === 'dark']);
    const title = 'Starred picture: ' + longName;
    assert.equal(await page.locator(row).getAttribute('aria-label'), title);
    assert.equal(await page.locator(row).getAttribute('title'), title);
    const size = await page.locator(row).evaluate(el => [el.offsetHeight, el.scrollWidth, el.clientWidth, getComputedStyle(el).textOverflow]);
    assert.ok(size[1] > size[2] && size[3] === 'ellipsis', JSON.stringify(size));
    const siblings = await page.locator(row).evaluate(el => {
      const pages = el.parentElement.previousElementSibling, dossiers = pages.previousElementSibling;
      return [pages.querySelector('a.ol-page')?.offsetHeight, dossiers.querySelector('a[data-dossier-id]')?.offsetHeight];
    });
    assert.deepEqual(siblings, [size[0], size[0]]);
    const box = await open();
    const star = page.locator(panel + ' .picture-star[aria-pressed=true]');
    await star.waitFor();
    const colors = await star.evaluate(el => {
      const test = document.createElement('span');
      test.style.color = 'var(--warn)';
      el.append(test);
      const colors = [getComputedStyle(el).color, getComputedStyle(test).color];
      test.remove();
      return colors;
    });
    assert.equal(colors[0], colors[1]);
    assert.equal(await star.textContent(), '★');
    assert.ok(views.some(v => v.name === 'outline_star_pages'), JSON.stringify(views[0]));
    assert.equal(views.filter(v => v.name === 'image_stars').length, 0);
    await capture(look + '-' + density + '-' + scheme);
    const starBatches = views.filter(v => v.name === 'outline_star_pages').map(v => v.args.topic_ids);
    checks.push({ path, look, density, scheme, size, box, colors, starBatches, viewCount: views.length });
    await context.close();
  }
  for (const [look, density] of [['black', 'regular'], ['paper', 'compact']]) {
    const context = await screen(390, look, density, 'light');
    page = await context.newPage();
    await load(page, '?topic=t1');
    await page.locator('#rail-open').tap();
    const phoneRow = page.locator(row);
    await phoneRow.waitFor();
    const address = page.url();
    await phoneRow.click({ modifiers: ['Alt'] });
    await page.getByText('Widen this page to open picture windows.', { exact: true }).first().waitFor();
    assert.equal(await page.locator(panel).count(), 0);
    assert.equal(page.url(), address);
    if (engine === 'chromium') {
      const cdp = await context.newCDPSession(page), box = await phoneRow.boundingBox();
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await menu().waitFor();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else await phoneRow.click({ button: 'right' });
    for (const text of ['Copy image', 'Copy link', 'Download', 'Open message ›', 'Unstar picture']) await item(text).waitFor();
    await capture('phone-' + look);
    await item('Unstar picture').tap();
    await phoneRow.waitFor({ state: 'detached' });
    await page.locator('.kept-dossier-toast').filter({ hasText: 'Unstarred picture' }).getByRole('button', { name: 'Undo' }).tap();
    await phoneRow.tap();
    await page.locator('#image-page .picture-star').waitFor();
    assert.equal(await page.locator(panel).count(), 0);
    checks.push({ width: 390, look, density, phone: 'menu, too narrow, tap' });
    await context.close();
  }
  assert.deepEqual(faults, []);
} catch (error) {
  checks.push({ error: error.stack, url: page?.url() });
  await page?.screenshot({ path: resolve(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(resolve(out, 'report.json'), JSON.stringify({ engine, checks, faults, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
