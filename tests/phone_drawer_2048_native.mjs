// From the checkout under test, pass OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
const before = mode === '--before';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['outline-rail.mjs', 'rail-drawer.mjs', 'outline-folders.mjs', 'outline-menus.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, scenes: [], errors: [] };
let browser, page;
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};

async function badgeMenu(badge) {
  const copy = page.getByRole('menuitem', { name: 'Copy Link', exact: true });
  if (engine === 'chromium') {
    await badge.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await badge.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart',
      touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
    try { await copy.waitFor(); }
    finally {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    }
  } else {
    // Playwright exposes a tap but no sustained touch in WebKit.
    await badge.click({ button: 'right' });
  }
  await copy.waitFor();
  return copy;
}

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const workspace_id = 'orchard';
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Orchard' }] }))[0]);
  const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation', args: { workspace_id } });
  const topics = ['Harvest dates', 'Apple varieties'].map((title, i) => ({ id: 'fruit-' + i, workspace_id, title }));
  const [root] = (await control({ method: 'navigation_topics', topics })).map(committed);
  const message_id = root.message_id;
  const reply = committed(await control({ method: 'agent_message', sender: agent, topic_id: topics[0].id,
    operation_id: randomUUID(), read: true, join: true, whole_topic: true, body: 'The apples will be ready in September.',
    post_args: { reply_to: message_id, reply_without_quote: 'About the whole harvest.' } }));
  const mark = () => control({ method: 'mark', marked: true, message_ids: [reply.message_id], operation_id: randomUUID() });
  committed(await control({ method: 'stack_act', sender: actor, message_id,
    kind: 'message.star', args: { starred: true }, operation_id: randomUUID() }));
  committed(await control({ method: 'folder', kind: 'folder.create', target: { workspace_id },
    args: { name: 'Planting', topic_ids: [topics[1].id] }, operation_id: randomUUID() }));
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 768, 1280]) {
    const touch = width !== 1280;
    const scene = { width, folds: [], navigations: [] };
    report.scenes.push(scene);
    const shot = name => page.screenshot({ path: join(out, width + '-' + name + '.png'), animations: 'disabled' });
    const visit = async () => {
      await page?.close();
      page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => report.errors.push(error.message));
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      if (!scene.served) scene.served = await verifyPencilBuild(page, build);
      if (touch) await page.locator('#rail-open').tap();
      const outcome = page.locator('#outline .ol-outcome[data-workspace-id="orchard"]');
      const toggle = outcome.locator('.ol-disclosure').first();
      await toggle.waitFor();
      const topic = outcome.locator('a[data-topic-id="fruit-0"]');
      return { toggle, name: outcome.locator('.ol-name .ol-title'), folder: outcome.locator('.ol-folder-name'),
        balloon: outcome.locator('.ol-conversation-control'), topic, badge: topic.locator('.rail-pip[data-lands=unread]'),
        outcomeBadge: outcome.locator('.ol-name .rail-pip[data-lands=unread]'),
        star: outcome.locator('a[data-dossier-id="' + message_id + '"] .ol-dossier-words') };
    };
    const drawer = async open => {
      assert.equal(await page.locator('#rail').evaluate(el => el.classList.contains('open')), open);
      assert.equal(await page.locator('#main').evaluate(el => el.inert), open);
      assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), String(open));
    };
    const stayed = async () => {
      await drawer(true);
      assert.equal(new URL(page.url()).search, '?topic=t1');
    };
    const landed = async (label, id) => {
      await page.waitForURL(url => url.searchParams.get('topic') === id);
      if (touch) await drawer(false);
      scene.navigations.push({ label, route: new URL(page.url()).search });
    };
    let rows = await visit();
    if (!touch || before) {
      if (touch) await rows.name.tap();
      else await rows.name.click();
      await landed('name', conversation.topic_id);
      assert.equal(await rows.toggle.getAttribute('aria-expanded'), 'true');
      if (!touch) continue;
      rows = await visit();
    }
    const flip = async (label, hit, button) => {
      const current = await button.getAttribute('aria-expanded');
      assert.ok(['false', 'true'].includes(current));
      await hit.tap();
      const expanded = current === 'false';
      await button.and(page.locator('[aria-expanded="' + expanded + '"]')).waitFor();
      await stayed();
      scene.folds.push({ label, expanded });
    };
    if (!before) {
      await flip('name', rows.name, rows.toggle);
      await shot('name');
      await flip('name', rows.name, rows.toggle);
    }
    await flip('chevron', rows.toggle, rows.toggle);
    await flip('folder', rows.folder.locator('.ol-folder-title'), rows.folder);
    await flip('folder', rows.folder.locator('.ol-folder-title'), rows.folder);
    await shot('folder');
    await mark();
    scene.menu = engine === 'chromium' ? 'touch hold and release' : 'context click';
    for (const label of ['badge', 'outcomeBadge']) {
      if (label === 'outcomeBadge') await flip('chevron', rows.toggle, rows.toggle);
      const copy = await badgeMenu(rows[label]);
      await stayed();
      await shot(label + '-menu');
      await page.keyboard.press('Escape');
      await copy.waitFor({ state: 'hidden' });
      await stayed();
      assert.equal(await rows.toggle.getAttribute('aria-expanded'), String(label === 'badge'));
    }
    const backdrop = page.locator('#rail-backdrop');
    assert.equal(await backdrop.isVisible(), width === 768);
    if (width === 390) {
      assert.equal((await page.locator('#rail').boundingBox()).width, width);
      await page.locator('#rail-close').tap();
      scene.dismiss = 'close';
    } else {
      await page.touchscreen.tap(width - 12, 200);
      scene.dismiss = 'backdrop';
    }
    await drawer(false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'rail-open');
    await shot('closed');
    for (const label of ['balloon', 'topic', 'star', 'badge', 'outcomeBadge']) {
      rows = await visit();
      if (await rows.toggle.getAttribute('aria-expanded') !== 'true') await rows.toggle.tap();
      if (label === 'badge' || label === 'outcomeBadge') {
        await mark();
        await rows.badge.waitFor();
        if (label === 'outcomeBadge') await rows.toggle.tap();
      }
      const target = label === 'topic' ? rows.topic.locator('.topic-rail-title') : rows[label];
      await target.tap();
      await landed(label, label === 'balloon' ? conversation.topic_id : topics[0].id);
    }
  }
  assert.deepEqual(report.errors, []);
  console.log(engine, report.version, mode ?? 'candidate', 'passed');
} catch (error) {
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'reports.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
