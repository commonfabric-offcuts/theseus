import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-selection.mjs', 'menu-door.mjs', 'message-menu.mjs',
  'notebook-menu.mjs', 'things-rail.mjs', 'image-rail-menu.mjs', 'archive-shelf.mjs', 'rails.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;
const guard = setTimeout(() => { browser?.close().catch(() => {}); }, 90000);
guard.unref();

try {
  const { origin, actor, instance_id, token } = await control({ method: 'ready' });
  const topic_id = 't1';
  let operation = 0;
  const commit = async args => {
    const receipt = await control({ topic_id, sender: actor, operation_id: '247-' + ++operation, ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (body, args) => commit({ method: 'agent_message', source: 'topic', read: true,
    divergence_reason: 'Independent phone rail fixture', body, ...args });
  const dossier = await post('Trail conditions');
  const tagged = await post('Route checkpoints');
  await commit({ method: 'stack_act', kind: 'stack.tag', message_id: tagged.message_id,
    args: { name: 'Trail', applied: true } });
  const archived = await post('Earlier notes');
  const archiveSource = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id, message_ids: [archived.message_id] } });
  await commit({ method: 'stack_act', kind: 'stack.aside', message_id: archived.message_id,
    args: { through: archiveSource.items[0].seq } });
  await commit({ method: 'agent_page', item_id: 'phone-route', title: 'Route Notes', body: 'Notes from the trail.' });
  await post('Trail attachments', { attachments: [
    { name: 'phone-trail.png', image: 'screen.png' },
    { name: 'phone-guide.pdf', pdf: '%PDF-1.4\n%%EOF\n' },
    { name: 'phone-packing.txt', text: 'Packing notes.' },
  ] });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init?.headers, Origin: origin } }));
  const boot = await api.bootstrap();
  const { authority_id, authority_epoch } = boot.authority;
  const links = ['Trail Guide', 'Field Journal', 'River Notes'];
  for (const [index, title] of links.entries()) {
    const receipt = await api.command({ v: 1, instance_id, operation_id: '247-link-' + index,
      kind: 'workspace.link_set', target: { workspace_id: 'w1' },
      expected: { authority: { authority_id, authority_epoch }, link_revision: 0 },
      args: { url: origin + '/trail-reference/' + index, title, removed: false } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    window.trustedRailTouches = 0;
    document.addEventListener('pointerdown', event => {
      if (event.isTrusted && event.pointerType === 'touch' && event.target.closest?.('#things')) window.trustedRailTouches++;
    }, true);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const writes = [];
  const selectionReads = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) writes.push(request.postDataJSON().kind);
    if (request.url().endsWith('/api/view') && ['dossier_selection', 'memory_selection'].includes(request.postDataJSON().name))
      selectionReads.push(request.postDataJSON().name);
  });
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  report.served = await verifyPencilBuild(page, build);
  const css = await readFile('web/rails.css', 'utf8');
  assert.match(css, /a\[data-rail-file\],a\[data-outcome-link\]\)\{-webkit-touch-callout:none\}/);
  report.calloutSupported = await page.evaluate(() => CSS.supports('-webkit-touch-callout', 'none'));
  await page.locator('#things-open').tap();
  const rail = page.locator('#things'), bar = rail.locator('.things-selection-bar');
  const done = bar.getByRole('button', { name: 'Done' });
  const menu = page.locator('.message-menu-list[role=menu]');
  const cdp = engine === 'chromium' && await context.newCDPSession(page);
  const center = async row => {
    await row.waitFor();
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const box = await row.boundingBox();
    assert.ok(box);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const openFrom = async (row, label) => {
    const selector = menu.getByRole('menuitem', { name: label, exact: true });
    const point = await center(row);
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      try { await selector.waitFor({ timeout: 5000 }); }
      finally { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    } else {
      // The desktop WebKit driver has native taps and no separate touch-down command.
      await row.focus();
      await page.keyboard.press('Shift+F10');
    }
    await selector.waitFor({ timeout: 5000 });
    return selector;
  };
  const tap = async row => {
    if (!cdp) return row.tap();
    const point = await center(row);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const showSection = async selector => {
    const section = rail.locator(selector).first();
    await section.waitFor();
    if (!await section.evaluate(el => el.open)) await section.locator(':scope > summary button').first().tap();
  };
  const photo = rail.locator('a[data-rail-image][title*="phone-trail.png"]');
  const pdf = rail.getByRole('treeitem', { name: 'phone-guide.pdf', exact: true });
  const file = rail.getByRole('treeitem', { name: 'phone-packing.txt', exact: true });
  const pageRow = rail.locator('a[data-page-id="phone-route"]');
  const openRow = rail.locator(`[data-open-dossier="${dossier.message_id}"]`);
  const archivedRow = rail.locator(`.shelf-dossier[data-id="${archived.message_id}"]`);
  const tagSwitch = rail.locator('.tag-switch[data-tag-key=trail]');
  const filterBar = rail.locator('.rail-tag-bar');
  const linkRows = links.map(title => rail.getByRole('treeitem', { name: title, exact: true }));
  await bar.waitFor({ state: 'hidden' });
  await showSection('details[data-key=notebook]');
  await pageRow.tap();
  await page.locator('#notebook-sheet-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#notebook-sheet-dialog[open]').waitFor({ state: 'hidden' });
  if (!await page.locator('html[data-things-open]').count()) await page.locator('#things-open').tap();

  for (const [name, row, section] of [
    ['Open dossier', openRow, 'details[data-key=dossiers]'], ['Archived dossier', archivedRow],
    ['Notebook page', pageRow, 'details[data-key=notebook]'],
    ['Image', photo, 'details[data-key=images]'], ['PDF', pdf], ['Download', file],
    ['Saved link', linkRows[0], 'details[data-key=previews]'],
  ]) {
    if (section) await showSection(section);
    assert.equal(await row.getAttribute('aria-selected'), null);
    const callout = await row.evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-touch-callout'));
    if (report.calloutSupported) assert.equal(callout, 'none');
    const select = await openFrom(row, 'Select');
    await tap(select);
    await bar.getByText('1 selected', { exact: true }).waitFor();
    assert.equal(await row.getAttribute('aria-selected'), 'true');
    const hit = await done.boundingBox();
    assert.ok(hit && hit.width >= 44 && hit.height >= 44, JSON.stringify(hit));
    await tap(done);
    await bar.waitFor({ state: 'hidden' });
    assert.equal(await rail.getAttribute('aria-multiselectable'), null);
    assert.equal(await page.locator('html[data-things-open]').count(), 1);
    report.cases.push({ name, callout, done: [hit.width, hit.height] });
  }

  await tagSwitch.tap();
  await filterBar.getByText('1 here', { exact: true }).waitFor();
  const taggedRow = rail.locator(`[data-open-dossier="${tagged.message_id}"]`);
  await taggedRow.waitFor();
  assert.equal(await rail.locator('.archive-trash').isHidden(), true);
  for (const section of ['prs', 'waiting', 'tools', 'pipeline'])
    assert.equal(await rail.locator(`details[data-key=${section}]`).isHidden(), true);
  await tap(await openFrom(taggedRow, 'Select'));
  await bar.getByText('1 selected', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'hidden' });
  await filterBar.getByText('1 here', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await filterBar.waitFor({ state: 'hidden' });
  await openRow.waitFor();

  const navigate = () => context.pages().length;
  const tabs = navigate();
  await tap(await openFrom(linkRows[0], 'Select'));
  await tap(linkRows[1]);
  await tap(linkRows[2]);
  await bar.getByText('3 selected', { exact: true }).waitFor();
  assert.equal(navigate(), tabs);
  assert.equal(await rail.locator('a[data-outcome-link][aria-selected=true]').count(), 3);
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(light => {
      if (light) document.documentElement.dataset.look = 'paper';
      else delete document.documentElement.dataset.look;
    }, colorScheme === 'light');
    await page.screenshot({ path: output + '/phone-selection-' + colorScheme + '.png' });
  }
  await openFrom(linkRows[0], 'Copy links');
  await menu.getByText('3 links selected', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await rail.getAttribute('aria-multiselectable'), 'true');
  await tap(linkRows[1]);
  await bar.getByText('2 selected', { exact: true }).waitFor();
  await tap(pdf);
  await bar.getByText('1 selected', { exact: true }).waitFor();
  assert.equal(await pdf.getAttribute('aria-selected'), 'true');
  assert.equal(await linkRows[0].getAttribute('aria-selected'), null);
  assert.equal(navigate(), tabs);
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('html[data-things-open]').count(), 1);
  await page.keyboard.press('Escape');
  await page.locator('html[data-things-open]').waitFor({ state: 'detached' });
  await page.locator('#things-open').tap();
  await (await openFrom(linkRows[0], 'Open')).waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(selectionReads, [], 'the idle Links menu adds no selection read');
  assert.equal(await rail.getAttribute('aria-multiselectable'), null);
  const tab = context.waitForEvent('page', { timeout: 5000 });
  await tap(linkRows[0]);
  await (await tab).close();
  assert.equal(await rail.getAttribute('aria-multiselectable'), null);
  assert.equal(writes.filter(kind => kind === 'stack.batch' || kind.startsWith('workspace.link_batch')).length, 0);
  report.trustedTouches = await page.evaluate(() => window.trustedRailTouches);
  assert.ok(report.trustedTouches >= 12);
  report.hold = cdp ? 'trusted touch start and end' : 'keyboard opens menu, trusted touch chooses Select and toggles';
  report.passed = true;
  await context.close();
} finally {
  clearTimeout(guard);
  if (browser) await browser.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixtureExit: await exit, fixtureErrors: errors() };
  await writeFile(output + '/results.json', JSON.stringify(report, null, 2));
  assert.equal(report.cleanup.browserClosed, true);
  assert.deepEqual(report.cleanup.fixtureExit, { code: 0, signal: null });
  assert.equal(report.cleanup.fixtureErrors, '');
}
console.log(engine + ' passed phone rail selection');
