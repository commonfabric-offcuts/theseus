// Run from the checkout being served. Pass OUTPUT chromium|webkit [control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const report = { engine, build: pencilBuild(['rail-topic-fold.mjs', 'topic-navigation.mjs', 'outline-rail.mjs']),
  cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};

async function check(browser, { origin, actor, instance_id, token }, phone) {
  const device = phone ? 'phone' : 'desktop';
  const workspace_id = 'garden-' + device;
  const state = { device, positions: [], changes: [] };
  report.cases.push(state);
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: phone ? 'School garden' : 'Community garden' }] }))[0]);
  const topics = ['Site plan', 'Water supply', 'Seed swap', 'Compost', 'Tools', 'Soil tests', 'Spring planting',
    'School visits', 'Harvest dates', 'Winter planting', 'Orchard', 'Seedlings']
    .map((title, i) => ({ workspace_id, title, id: workspace_id + '-' + i }));
  const ids = topics.map(item => item.id);
  const opened = (await control({ method: 'navigation_topics', topics })).map(committed);
  for (const i of [6, 9]) {
    committed(await control({ method: 'stack_act', sender: actor, message_id: opened[i].message_id,
      kind: 'message.star', args: { starred: true }, operation_id: workspace_id + '-star-' + i }));
  }
  const create = async args => committed(await control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id }, operation_id: randomUUID() })).folder.id;
  const queue = await create({ name: 'In the queue', topic_ids: [ids[10]] });
  const child = await create({ name: 'Next month', parent_id: queue, topic_ids: [ids[11]] });
  const other = await create({ name: 'Supplies' });
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 950 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', r => {
    if (r.url().endsWith('/api/command')) state.changes.push(r.postDataJSON().kind);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const { authority: { authority_id, authority_epoch } } = await (await page.request.get(origin + '/api/bootstrap', { headers })).json();
  const root = { workspace_id, scope: 'root' };
  const level = () => control({ method: 'agent_view', actor, name: 'workspace_topics', args: { ...root, order_scope: 'level' } });
  const setOrder = async order => {
    const response = await page.request.post(origin + '/api/command', { headers, data: {
      v: 1, instance_id, operation_id: randomUUID(), kind: 'outline.order_set', target: root,
      expected: { authority: { authority_id, authority_epoch }, order_revision: (await level()).order.revision },
      args: { entries: order.map(id => ({ id, kind: ids.includes(id) ? 'topic' : 'folder' })) },
    } });
    committed(await response.json());
  };

  const tree = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace_id + '"]');
  const host = tree.locator('.ol-own > .ol-topic-list');
  const fold = tree.locator('button.ol-topic-more');
  const row = id => tree.locator('a.nav-item[data-topic-id="' + id + '"]');
  const folder = id => tree.locator('.ol-folder[data-folder-id="' + id + '"] > .ol-folder-name');
  const star = i => host.locator('.ol-dossiers[data-parent-topic-id="' + ids[i] + '"] a').first();
  const press = el => phone ? el.tap() : el.click();
  const open = async el => { if (await el.getAttribute('aria-expanded') === 'false') await press(el); };
  const shot = label => page.screenshot({ path: join(out, device + '-' + label + '.png') });
  const focused = async el => assert.ok(await el.evaluate(node => document.activeElement === node), 'focus on ' + el);
  const keyTo = async (key, destination) => { await page.keyboard.press(key); await focused(destination); };
  const verify = async (expanded, next, title) => {
    const i = expanded ? 9 : 6;
    await star(i).waitFor();
    await fold.and(page.locator('[aria-expanded="' + expanded + '"]')).waitFor();
    assert.equal(await fold.textContent(), expanded ? '− Show fewer' : '＋ 3 more topics');
    assert.equal(await host.locator(':scope > a[data-topic-id]:visible').count(), expanded ? 10 : 7);
    if (phone && title) await fold.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const position = await fold.evaluate(button => {
      const { top, bottom } = button.getBoundingClientRect();
      const following = button.nextElementSibling;
      return { top, bottom, next: following?.dataset.folderId ?? null, parent: button.parentElement.className };
    });
    const stars = await star(i).boundingBox(), below = await folder(next).boundingBox();
    state.positions.push({ title, expanded, stars, below, position });
    assert.ok(stars.y + stars.height <= position.top + 1);
    if (mode === 'control') assert.ok(below.y + below.height <= position.top + 1);
    else {
      assert.equal(position.next, next);
      assert.ok(position.bottom <= below.y + 1);
    }
    if (phone) await page.locator('#rail.open').waitFor();
    if (title) {
      const height = await page.evaluate(() => innerHeight);
      assert.ok(stars.y >= 0 && below.y + below.height <= height && position.bottom <= height);
      await shot(title);
    }
  };
  const visit = async () => {
    await page.goto(origin + '/?topic=' + ids[0]);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#rail-open').tap();
    await open(tree.locator('.ol-disclosure'));
    await fold.waitFor();
    await tree.evaluate(el => el.scrollIntoView({ block: 'center' }));
  };
  const drag = async (from, to) => {
    const a = await from.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 14, a.y + a.height / 2, { steps: 4 });
    await page.locator('.ol-topic-drag-tag').waitFor();
    const button = await fold.boundingBox();
    await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 8 });
    // The fold control is still part of the continuous range below the last row.
    await page.locator('.ol-topic-drop-line').waitFor();
    const b = await to.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + 2, { steps: 8 });
    await page.mouse.move(b.x + b.width / 2 + 1, b.y + 2);
    await page.locator('.ol-topic-drop-line').waitFor();
    const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/command') &&
      r.request().postDataJSON().kind === 'outline.order_set'), page.mouse.up()]);
    committed(await response.json());
    await page.mouse.move(500, 500);
    return (await level()).order.entries.map(entry => entry.id);
  };
  try {
    const top = ids.slice(0, 10);
    await setOrder([...top, queue, other]);
    await visit();
    await verifyPencilBuild(page, report.build);
    await verify(false, queue, 'folded');
    await press(fold);
    await focused(fold);
    await verify(true, queue, 'expanded');
    await press(fold);
    await focused(fold);
    await verify(false, queue);
    if (mode === 'control') return;

    await keyTo('ArrowDown', folder(queue));
    await keyTo('ArrowUp', fold);
    await keyTo('ArrowUp', star(6));
    await keyTo('ArrowDown', fold);
    await keyTo('Enter', fold);
    await verify(true, queue);
    await keyTo('Enter', fold);
    await verify(false, queue);
    await open(folder(queue));
    await open(folder(child));
    await row(ids[11]).waitFor();
    await press(fold);
    await row(ids[11]).waitFor();
    await press(fold);
    await row(ids[11]).waitFor();
    await press(folder(queue));
    await row(ids[11]).waitFor({ state: 'hidden' });

    const mixed = [...top.slice(0, 7), queue, ...top.slice(7), other];
    if (phone) {
      assert.equal(await folder(queue).getAttribute('draggable'), 'false');
      // Touch layouts disable desktop reordering. A mouse drag must not
      // leave the application's drop cue behind or commit an order.
      const box = await row(ids[5]).boundingBox(), target = await fold.boundingBox();
      await page.mouse.move(box.x + 45, box.y + 12);
      await page.mouse.down();
      await page.mouse.move(target.x + 45, target.y + 12, { steps: 10 });
      assert.equal(await page.locator('.ol-topic-drag-tag, .ol-topic-drop-line:visible').count(), 0);
      await page.mouse.up();
      assert.ok(!state.changes.includes('outline.order_set'));
      await setOrder(mixed);
      await host.locator('[data-folder-id="' + queue + '"] + a[data-topic-id="' + ids[7] + '"]').waitFor({ state: 'attached' });
    } else {
      await press(fold);
      await verify(true, queue);
      assert.deepEqual(await drag(folder(queue), row(ids[7])), mixed);
      await verify(true, other);
      await press(fold);
    }
    await verify(false, queue, 'interleaved');
    await press(fold);
    await verify(true, other, 'interleaved-expanded');
    await focused(fold);
    await keyTo('ArrowDown', folder(other));
    await keyTo('ArrowUp', fold);
    await keyTo('Enter', fold);
    await verify(false, queue);
    await keyTo('ArrowDown', folder(queue));
    await keyTo('ArrowUp', fold);
    if (!phone) {
      const reordered = await drag(row(ids[5]), row(ids[4]));
      assert.deepEqual(reordered.slice(4, 6), [ids[5], ids[4]]);
      await verify(false, queue);
      const leading = await drag(folder(queue), row(ids[0]));
      assert.equal(leading[0], queue);
      await verify(false, other, 'leading');
    }
    state.passed = true;
  } catch (error) {
    await shot('failure').catch(() => {});
    throw error;
  } finally { await page.close(); }
}

let browser;
try {
  const ready = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const phone of [false, true]) await check(browser, ready, phone);
  assert.deepEqual(report.errors, []);
  console.log(engine, mode ?? 'candidate', 'desktop and phone passed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
