import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { waitForRail } from './wait_for_rail.mjs';

const [out, mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), opens: {}, commands: [], errors: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser, page, serial = 0;

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const ids = ['drag-first', 'drag-second', 'drag-third', 'drag-fourth'];
  const openings = (await control({ method: 'navigation_topics', topics: ids.map(id => ({ id, title: id })) })).map(committed);
  committed(await control({ method: 'stack_act', sender: actor, message_id: openings[2].message_id,
    kind: 'message.star', args: { starred: true }, operation_id: 'drag920-star' }));
  const folder = (kind, args) => control({ method: 'folder', kind, args,
    target: { workspace_id: 'w1' }, operation_id: 'drag920-' + ++serial }).then(committed);
  const home = (await folder('folder.create', { name: 'Home', topic_ids: ids })).folder;
  const dest = (await folder('folder.create', { name: 'Destination' })).folder;
  await folder('folder.place', { topic_ids: [ids[1]], dest: dest.id, mode: 'alias' });
  committed(await control({ method: 'agent_message', sender: agent, topic_id: ids[0], whole_topic: true, join: true,
    body: 'One unread dossier to count in the filed topic.', operation_id: 'drag920-unread',
    post_args: { divergence_reason: 'This fixture needs a separate unread dossier.' } }));

  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const topics = () => view('workspace_topics', { workspace_id: 'w1', limit: 20 });
  const counts = () => view('workspace_counts', { workspace_ids: ['w1'], folder_counts: true });
  const prior = await topics();
  const placement = (projection, id) => {
    const { home, aliases } = projection.items.find(item => item.id === id);
    return { home, aliases };
  };
  const samePlacements = async () => {
    const now = await topics();
    for (const id of ids) assert.deepEqual(placement(now, id), placement(prior, id));
  };

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.errors.push(error.message));
  let currentRead;
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/command') {
      const act = request.postDataJSON();
      if (act.kind.startsWith('folder.') || act.kind === 'outline.order_set') report.commands.push(act.kind);
    } else if (pathname === '/api/view' && currentRead) {
      const { name, args } = request.postDataJSON();
      if (args.topic_id === currentRead.id && ['topic_opening', 'topic_messages', 'editor_state'].includes(name))
        currentRead.reads.push(name);
    }
  });
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const outcome = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const box = id => outcome.locator(`.ol-folder[data-folder-id="${id}"]`);
  const head = id => box(id).locator(':scope > .ol-folder-name');
  const rows = id => box(id).locator(':scope > .ol-folder-body > .ol-folder-topics a.nav-item[data-topic-id]');
  const link = (id, topic) => rows(id).and(page.locator(`a[data-topic-id="${topic}"]`));
  const topLevel = outcome.locator(':scope > .ol-row');
  const tag = page.locator('.ol-topic-drag-tag');
  const line = page.locator('.ol-topic-drop-line');
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const flushFoot = () => waitForRail(page, () => {
    const rail = document.getElementById('rail'), bar = rail.querySelector('.ol-selection-bar');
    return Math.abs(rail.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom) < 1;
  });

  currentRead = { id: ids[2], reads: [] };
  await page.addInitScript(() => localStorage.setItem('theseus-rail-spacing', 'roomy'));
  await page.goto(origin + '/?topic=' + ids[2]);
  await ready();
  report.opens.cold = currentRead.reads;
  currentRead = null;
  const disclosure = outcome.locator('.ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  if (await head(home.id).getAttribute('aria-expanded') === 'false') await head(home.id).click();
  await rows(home.id).nth(3).waitFor();
  currentRead = { id: ids[1], reads: [] };
  await link(home.id, ids[1]).click();
  await page.waitForURL(url => url.searchParams.get('topic') === ids[1]);
  await page.getByRole('heading', { name: ids[1] }).waitFor();
  await ready();
  report.opens.switch = currentRead.reads;
  currentRead = null;

  if (mode !== 'reads-only') {
    const startDrag = async (from, to, { alt = false, edge = null, after = false, afterGroup = null } = {}) => {
      const a = await from.boundingBox();
      const x = a.x + a.width / 2, y = a.y + a.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 9, y, { steps: 3 });
      await tag.waitFor();
      if (alt) await page.keyboard.down('Alt');
      const b = await to.boundingBox();
      const end = afterGroup ? await afterGroup.boundingBox() : b;
      let yTarget = after || afterGroup ? end.y + end.height - 2 : b.y + b.height / 2;
      if (edge) {
        const next = await edge.boundingBox();
        yTarget = Math.round((b.y + b.height + next.y) / 2);
        assert(yTarget > b.y + b.height && yTarget < next.y, 'drop through the actual gap between roomy rows');
      }
      await page.mouse.move(b.x + b.width / 2, yTarget, { steps: 8 });
      await page.mouse.move(b.x + b.width / 2 + 1, yTarget);
      if (afterGroup) {
        await line.waitFor();
        const marker = await line.boundingBox(), group = await afterGroup.boundingBox();
        assert(marker.y + 1 >= group.y + group.height, 'the insertion line follows the starred children');
      } else if (edge) {
        await line.waitFor();
        const marker = await line.boundingBox();
        const next = await edge.boundingBox();
        assert.equal(marker.height, 2);
        assert(Math.abs(marker.width - b.width) < 1);
        assert(marker.y + 1 > b.y + b.height && marker.y + 1 < next.y, 'straight line sits in the gap');
      } else if (after) await line.waitFor();
      else await to.and(page.locator('[data-folder-drop="inside"]')).waitFor();
    };
    const drop = async (alt = false) => {
      await page.mouse.up();
      if (alt) await page.keyboard.up('Alt');
      await tag.waitFor({ state: 'detached' });
      await undo.waitFor();
    };
    const undoSaved = async kind => {
      const response = page.waitForResponse(each => new URL(each.url()).pathname === '/api/command' &&
        each.request().postDataJSON().kind === kind);
      await undo.click();
      committed(await (await response).json());
    };

    await link(home.id, ids[0]).click({ modifiers: ['Meta'] });
    const second = link(home.id, ids[1]);
    if (await second.getAttribute('aria-selected') !== 'true') await second.click({ modifiers: ['Meta'] });
    await page.getByText('2 selected', { exact: true }).waitFor();
    await flushFoot();
    await startDrag(link(home.id, ids[0]), head(dest.id));
    assert.match(await tag.textContent(), /2 topics/u);
    await head(dest.id).and(page.locator('[aria-expanded=true]')).waitFor();
    await page.screenshot({ path: out + '/move-open.png' });
    await drop();
    const moved = await topics();
    for (const id of ids.slice(0, 2)) assert.deepEqual(placement(moved, id), { home: dest.id, aliases: [] });
    for (const id of ids.slice(2)) assert.deepEqual(placement(moved, id), placement(prior, id));
    await head(dest.id).click();
    assert.equal((await counts()).folder_counts.w1[dest.id].unread, 1);
    await undoSaved('folder.place_undo');
    await link(home.id, ids[0]).waitFor();
    await samePlacements();
    assert.equal((await counts()).folder_counts.w1[home.id].unread, 1);

    await link(home.id, ids[0]).click({ modifiers: ['Meta'] });
    await startDrag(link(home.id, ids[2]), head(dest.id), { alt: true });
    await tag.getByText('alias ↗').waitFor();
    assert.match(await tag.textContent(), /1 topic/u);
    await page.screenshot({ path: out + '/alias-drag.png' });
    await drop(true);
    assert.deepEqual(placement(await topics(), ids[2]), { home: home.id, aliases: [dest.id] });
    await undoSaved('folder.place_undo');
    await samePlacements();

    await startDrag(link(home.id, ids[2]), topLevel);
    await drop();
    assert.deepEqual(placement(await topics(), ids[2]), { home: null, aliases: [] });
    await undoSaved('folder.place_undo');
    await link(home.id, ids[2]).waitFor();
    await samePlacements();

    const order = () => rows(home.id).evaluateAll(nodes => nodes.map(node => node.dataset.topicId));
    const placedOrder = () => view('workspace_topics', { workspace_id: 'w1', folder_id: home.id, order_scope: 'level', limit: 20 })
      .then(answer => answer.order);
    const beforeOrder = await order();
    const beforePlaced = await placedOrder();
    await page.locator('html[data-rail-roomy]').waitFor();
    const stars = box(home.id).locator(`.ol-dossiers[data-parent-topic-id="${ids[2]}"]:not(.ol-pages):has(.ol-dossier)`);
    await stars.waitFor();
    await startDrag(link(home.id, ids[0]), link(home.id, ids[2]), { afterGroup: stars });
    await page.mouse.move(500, 300);
    await page.mouse.up();
    await tag.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await link(home.id, beforeOrder[2]).click({ modifiers: ['Meta'] });
    await link(home.id, beforeOrder[3]).click({ modifiers: ['Meta'] });
    await flushFoot();
    await page.screenshot({ path: out + '/roomy-foot.png' });
    await startDrag(link(home.id, beforeOrder.at(-1)), link(home.id, beforeOrder[0]), { edge: link(home.id, beforeOrder[1]) });
    await page.screenshot({ path: out + '/between-topics.png' });
    let confirmOrder, leaveOrder;
    const orderWritten = new Promise(resolve => { confirmOrder = resolve; });
    const orderLeft = new Promise(resolve => { leaveOrder = resolve; });
    await page.route('**/api/command', async route => {
      if (route.request().postDataJSON().kind !== 'outline.order_set') return route.fallback();
      try {
        confirmOrder(await (await route.fetch()).json());
        await orderLeft;
      } finally {
        await route.abort('failed').catch(() => {});
      }
    });
    await page.mouse.up();
    committed(await Promise.race([orderWritten, page.waitForTimeout(8000)]));
    await link(home.id, ids[2]).click();
    await page.waitForURL(url => url.searchParams.get('topic') === ids[2]);
    await ready();
    leaveOrder();
    const check = page.getByRole('button', { name: 'Check change' });
    await check.or(undo).waitFor();
    if (await check.isVisible()) await check.click();
    await undo.waitFor();
    await page.unroute('**/api/command');
    assert.deepEqual(await order(), [beforeOrder[0], ...beforeOrder.slice(2), beforeOrder[1]]);
    await samePlacements();
    await undoSaved('outline.order_set');
    assert.deepEqual((await placedOrder()).entries, beforePlaced.entries);
    assert.deepEqual(await order(), beforeOrder);
    assert.equal(new URL(page.url()).searchParams.get('topic'), ids[2]);
    await link(home.id, ids[1]).click();
    await page.waitForURL(url => url.searchParams.get('topic') === ids[1]);
    await ready();
    assert.equal(await undo.count(), 0, 'a consumed order Undo does not return after navigation');
    assert.deepEqual(report.commands, ['folder.place', 'folder.place_undo', 'folder.place', 'folder.place_undo',
      'folder.place', 'folder.place_undo', 'outline.order_set', 'outline.order_set']);

    const [a, b, c, d] = await order();
    const orderSaved = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'outline.order_set');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await link(home.id, b).focus();
    let moveReceipt = orderSaved();
    await page.keyboard.press(modifier + '+ArrowUp');
    const keyboardOrder = committed(await (await moveReceipt).json()).entries;
    assert.deepEqual(await order(), [b, a, c, d]);

    await head(home.id).scrollIntoViewIfNeeded();
    await startDrag(link(home.id, b), link(home.id, c), { after: true });
    await drop();
    assert.deepEqual(await order(), [a, c, b, d]);
    moveReceipt = orderSaved();
    await page.keyboard.press(modifier + '+z');
    assert.deepEqual(committed(await (await moveReceipt).json()).entries, keyboardOrder,
      'keyboard Undo restores the order immediately before the drop');
    assert.deepEqual(await order(), [b, a, c, d]);
    assert.equal(await undo.count(), 0, 'keyboard Undo consumes the drop toast');
    moveReceipt = orderSaved();
    await page.keyboard.press(modifier + '+z');
    committed(await (await moveReceipt).json());
    assert.deepEqual(await order(), [a, b, c, d], 'the next keyboard Undo restores the preceding keyboard move');
    report.mixedOrderUndo = true;

    await head(home.id).scrollIntoViewIfNeeded();
    await startDrag(link(home.id, b), link(home.id, c), { after: true });
    await drop();
    const dragOrder = (await placedOrder()).entries;
    await link(home.id, c).focus();
    let keyboardCommitted, releaseKeyboard;
    const keyboardWritten = new Promise(resolve => { keyboardCommitted = resolve; });
    const keyboardReleased = new Promise(resolve => { releaseKeyboard = resolve; });
    const holdKeyboard = async route => {
      if (route.request().postDataJSON().kind !== 'outline.order_set') return route.fallback();
      const response = await route.fetch();
      keyboardCommitted();
      await keyboardReleased;
      await route.fulfill({ response });
    };
    await page.route('**/api/command', holdKeyboard);
    moveReceipt = orderSaved();
    await page.keyboard.press(modifier + '+ArrowUp');
    await keyboardWritten;
    const pendingCount = report.commands.length;
    try {
      await page.keyboard.press(modifier + '+z');
      await page.getByText('Wait for the current order to save.', { exact: true }).waitFor({ state: 'attached' });
      assert.equal(report.commands.length, pendingCount, 'keyboard Undo waits for the move in flight');
    } finally {
      releaseKeyboard();
    }
    const laterOrder = committed(await (await moveReceipt).json()).entries;
    await page.unroute('**/api/command', holdKeyboard);
    assert.deepEqual(await order(), [c, a, b, d]);
    const commandCount = report.commands.length;
    await undo.click();
    assert.equal(report.commands.length, commandCount, 'the older toast cannot undo the newer keyboard move');
    assert.deepEqual((await placedOrder()).entries, laterOrder);

    moveReceipt = orderSaved();
    await page.keyboard.press(modifier + '+z');
    assert.deepEqual(committed(await (await moveReceipt).json()).entries, dragOrder);
    assert.deepEqual(await order(), [a, c, b, d]);
    moveReceipt = orderSaved();
    await page.keyboard.press(modifier + '+z');
    committed(await (await moveReceipt).json());
    assert.deepEqual(await order(), [a, b, c, d], 'a confirmed later Undo makes the earlier drop eligible again');
    report.olderToastPreservedOrder = true;

    await head(home.id).scrollIntoViewIfNeeded();
    await startDrag(link(home.id, b), link(home.id, c), { after: true });
    await drop();
    const dropBeforeOtherDevice = await placedOrder();
    await control({ method: 'order_as', workspace_id: 'w1', folder_id: home.id,
      entries: [d, c, b, a].map(id => ({ kind: 'topic', id })),
      operation_id: 'drag920-other-device-out' });
    const writtenElsewhere = await control({ method: 'order_as', workspace_id: 'w1', folder_id: home.id, entries: dropBeforeOtherDevice.entries,
      operation_id: 'drag920-other-device-back' });
    assert.equal(writtenElsewhere.revision, dropBeforeOtherDevice.revision + 2);
    await undo.click();
    await page.getByText(/Your order changed (after this drop|on another device)/u).waitFor({ state: 'attached' });
    assert.deepEqual(await placedOrder(), writtenElsewhere, 'a newer revision stays even when its entries match the drop');
    report.sameIdsHigherRevisionPreserved = true;
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.message;
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
