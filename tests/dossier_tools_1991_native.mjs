// Run from either checkout with node /path/to/this/file OUT webkit|chromium.
// Use real touches on a byline and then the tool it reveals. Focusing a card
// first would keep the tools visible and mask the lost click in WebKit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'))[engine];
const report = { build: pencilBuild(['reply-stacks.mjs', 'stack-look.css']), cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'garden-workshop';
const stack = id => '#messages > .reply-stack[data-dossier="' + id + '"]';
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function seed({ agent, actor }) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden workshop' }] });
  let serial = 0;
  const commit = async input => {
    const receipt = await control({ topic_id: topic, operation_id: 'garden-' + ++serial, ...input });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  };
  const post = (body, parent) => commit({ method: 'agent_message', sender: agent, join: true, read: true,
    whole_topic: true, body, post_args: parent
      ? { reply_to: parent.message_id, reply_without_quote: 'The whole seed list.' }
      : { divergence_reason: 'A separate workshop task.' } });
  const single = await post('Bring a watering can.');
  const three = await post('Collect seeds for the garden.');
  await post('Sunflowers are ready.', three);
  await post('We have plenty of basil.', three);
  const archived = await post('Reserve the greenhouse.');
  const reply = await post('The room is booked.', archived);
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.aside',
    message_id: archived.message_id, args: { through: reply.seq } });
  for (let i = 0; i < 6; ++i) await post('Planting plan for bed ' + (i + 1));
  return { single: single.message_id, three: three.message_id, archived: archived.message_id };
}

async function gutter(page) {
  const where = await page.evaluate(() => {
    for (let y = 56; y < innerHeight - 130; y += 20) {
      const hit = document.elementFromPoint(7, y);
      if (hit && !hit.closest('.reply-stack, button, a, input, textarea, [role=button], [role=menu]')) return y;
    }
  });
  assert.ok(where, 'a clear place to dismiss');
  await page.touchscreen.tap(7, where);
  await settle(page);
}

async function reveal(page, section) {
  const byline = section.locator('.stack-tab-details .stack-who').first();
  await byline.waitFor();
  await byline.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await settle(page);
  if (await section.locator('.lit').count()) await gutter(page);
  await byline.tap();
  await settle(page);
}

async function trace(button, inset) {
  return button.evaluate((el, inset) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const x = left + (inset ?? width / 2), y = top + (inset ?? height / 2);
    const onTool = target => el.contains(target);
    const name = node => node?.dataset?.tool ?? (node?.className || node?.localName);
    const here = () => ({ visible: getComputedStyle(el).opacity, hit: onTool(document.elementFromPoint(x, y)),
      focus: name(document.activeElement) });
    const events = [];
    const listener = e => events.push({ type: e.type, trusted: e.isTrusted, tool: onTool(e.target),
      target: name(e.target.closest('button') ?? e.target), ...here() });
    const kinds = ['pointerdown', 'touchstart', 'touchend', 'mousedown', 'focusout', 'mouseup', 'click'];
    for (const kind of kinds) document.addEventListener(kind, listener, true);
    const opens = [];
    const observer = new MutationObserver(records => {
      for (const record of records) if (record.oldValue !== 'true') opens.push(record.target.dataset.tool);
    });
    observer.observe(el, { attributes: true, attributeFilter: ['aria-expanded'], attributeOldValue: true });
    window.finishTap = () => {
      observer.disconnect();
      for (const kind of kinds) document.removeEventListener(kind, listener, true);
      return { events, opens };
    };
    return { x, y, width, height, ...here() };
  }, inset);
}

async function touch(page, id, row, actor) {
  const section = page.locator(stack(id));
  const tool = section.locator(':scope > .stack-tools > [data-tool=' + row.tool + ']');
  const menu = page.getByRole('menu', { name: 'This dossier', exact: true });
  const commands = row.commands = [];
  let restore;
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) {
      const { kind, target, args } = request.postDataJSON();
      if (kind === 'stack.aside') {
        commands.push([target.message_id, args.through]);
        restore = request.response();
      }
    }
  });
  const archived = async () => (await control({ method: 'agent_view', actor, name: 'stack_positions',
    args: { topic_id: topic, message_ids: [id] } })).items[0].stack_position.below;
  if (row.tool === 'archive') assert.equal(await archived(), true);
  await reveal(page, section);
  assert.equal(await section.locator('.lit').count(), 0, 'the byline alone reveals the tools on the first tap');
  assert.equal(await tool.getAttribute('aria-label'), row.tool === 'menu' ? 'More for this dossier' : 'Bring back');
  const before = row.before = await trace(tool, row.inset);
  assert.equal(before.visible, '1');
  assert.ok(before.hit && before.width >= 44 && before.height >= 44, JSON.stringify(before));
  await page.screenshot({ path: join(out, row.key + '-before.png') });
  await page.touchscreen.tap(before.x, before.y);
  await settle(page);
  const { events, opens } = row.trace = await page.evaluate(() => window.finishTap());
  await page.screenshot({ path: join(out, row.key + '-after.png') });
  for (const kind of ['touchstart', 'mousedown', 'mouseup', 'click']) {
    const matching = events.filter(e => e.type === kind);
    assert.equal(matching.length, 1, kind);
    const [event] = matching;
    assert.ok(event.trusted && event.tool && event.visible === '1' && event.hit, JSON.stringify(event));
  }
  if (row.tool === 'menu') {
    await menu.waitFor();
    assert.deepEqual(opens, ['menu']);
    assert.equal(await menu.count(), 1);
    // A tall dossier menu leaves only a narrow strip above the sheet.
    const { y } = await menu.boundingBox();
    assert.ok(y > 2);
    await page.touchscreen.tap(7, y / 2);
    await menu.waitFor({ state: 'hidden' });
    // Dismissal can return focus to the first card and leave its tools visible.
    if (await tool.evaluate(el => getComputedStyle(el).opacity === '0')) await reveal(page, section);
    await tool.tap();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.deepEqual(commands, []);
  } else {
    assert.deepEqual(commands, [[id, null]]);
    assert.equal((await (await restore).json()).status, 'committed');
    assert.equal(await archived(), false);
    assert.equal(await menu.count(), 0);
  }
}

async function otherInputs(browser, origin, id, phone) {
  const page = await browser.newPage({ viewport: { width: phone ? 390 : 1280, height: 844 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => report.errors.push(error.message));
  const section = page.locator(stack(id));
  const button = section.locator(':scope > .stack-tools > [data-tool=menu]');
  const menu = page.getByRole('menu', { name: 'This dossier', exact: true });
  try {
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await button.waitFor();
    if (!phone) {
      await button.focus();
      for (const key of ['Enter', 'Space']) {
        assert.ok(await button.evaluate(el => el.matches(':focus')));
        await page.keyboard.press(key);
        await menu.waitFor();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await page.waitForFunction(el => el.matches(':focus'), await button.elementHandle());
      }
      report.keyboard = true;
      return;
    }
    await reveal(page, section);
    if (engine === 'chromium') {
      const { x, y } = await trace(button);
      const cdp = await page.context().newCDPSession(page);
      try {
        const finger = (type, dy) => cdp.send('Input.dispatchTouchEvent',
          { type, touchPoints: dy == null ? [] : [{ x, y: y - dy }] });
        await finger('touchStart', 0);
        for (const dy of [25, 55, 80, 100]) await finger('touchMove', dy);
        await finger('touchEnd');
        await page.waitForFunction(({ el, y }) => el.getBoundingClientRect().bottom < y,
          { el: await button.elementHandle(), y });
        const { events, opens } = await page.evaluate(() => window.finishTap());
        assert.ok(!events.some(e => e.type === 'click') && opens.length === 0);
        report.drag = true;
      } finally { await cdp.detach(); }
    }
    // The card itself is a second, independent way to reveal the tools.
    const card = section.locator('.message-card:visible').first();
    await card.locator('.message-author').first().tap();
    await section.locator('.lit').first().waitFor();
    await button.tap();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    report.litCard = true;
  } finally { await page.close(); }
}

let browser;
try {
  const facts = await control({ method: 'ready' });
  const ids = await seed(facts);
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const shape of ['single', 'three', 'archived']) {
    for (const inset of shape === 'archived' ? [null] : [null, 12]) {
      const id = ids[shape], key = shape + '-' + (inset ?? 'center');
      const row = { key, inset, tool: shape === 'archived' ? 'archive' : 'menu' };
      report.cases.push(row);
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true,
        isMobile: true, reducedMotion: 'reduce' });
      page.setDefaultTimeout(5000);
      page.on('pageerror', error => report.errors.push(error.message));
      try {
        await page.goto(facts.origin + '/?topic=' + topic + (shape === 'archived' ? '&message=' + id + '&land=dossier' : ''));
        await page.locator('body[data-ready=true]').waitFor();
        report.served ??= await verifyPencilBuild(page, report.build);
        await touch(page, id, row, facts.actor);
        console.log(key, 'passed');
      } catch (error) {
        row.error = String(error);
        console.error(key, row.error);
        await page.screenshot({ path: join(out, key + '-failure.png') });
      } finally { await page.close(); }
    }
  }
  for (const phone of [false, true]) await otherInputs(browser, facts.origin, ids.three, phone);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.cases.filter(r => r.error).map(r => r.key), []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
