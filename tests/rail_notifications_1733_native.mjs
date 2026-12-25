import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium', filter] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rails.css', 'rail-dense.css', 'outline-rail.mjs', 'outline-folders.mjs',
  'topic-navigation.mjs', 'soft-monograms.mjs', 'rail-hotkeys.mjs']);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
await mkdir(output, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
report.version = browser.version();

function badgeGeometry(badge) {
  const { height, width } = badge.getBoundingClientRect();
  const style = getComputedStyle(badge);
  const parentFills = [];
  for (let parent = badge.parentElement; parent; parent = parent.parentElement) {
    parentFills.push(getComputedStyle(parent).backgroundColor);
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pixel = canvas.getContext('2d');
  for (const fill of [...parentFills.reverse(), style.backgroundColor]) {
    pixel.fillStyle = fill;
    pixel.fillRect(0, 0, 1, 1);
  }
  const fill = Array.from(pixel.getImageData(0, 0, 1, 1).data).slice(0, 3);
  pixel.fillStyle = style.color;
  pixel.fillRect(0, 0, 1, 1);
  const ink = Array.from(pixel.getImageData(0, 0, 1, 1).data).slice(0, 3);
  const luminance = channels => channels.map(byte => byte / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, channel) => sum + value * [.2126, .7152, .0722][channel], 0);
  const [dark, light] = [luminance(fill), luminance(ink)].sort((a, b) => a - b);
  return { height, width, fontSize: style.fontSize, fontWeight: style.fontWeight,
    fill: style.backgroundColor, ink: style.color, contrast: (light + .05) / (dark + .05) };
}

async function check(width, look) {
  const phone = width === 390, label = look + '-' + width;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  let context;
  const result = { label, width, look, clicks: [] };
  report.cases.push(result);
  try {
    const { instance_id: instance, actor, agent, origin } = await control({ method: 'ready' });
    const foldedKinds = ['ask', 'gray', 'dot'];
    const workspace = id => 'badges-outcome-' + id;
    const foldedWorkspaces = await control({ method: 'navigation_workspaces',
      workspaces: foldedKinds.map(id => ({ id: workspace(id), title: 'Folded ' + id })) });
    for (const receipt of foldedWorkspaces) assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const topics = ['ask', 'gray', 'dot', 'combined', 'first', 'second', ...foldedKinds.map(id => 'folded-' + id)];
    const created = await control({ method: 'navigation_topics',
      topics: topics.map(id => ({ id: 'badges-' + id, title: 'Badges ' + id,
        workspace_id: id.startsWith('folded-') ? workspace(id.slice(7)) : 'w1' })) });
    for (const receipt of created) assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const sources = Object.fromEntries(topics.map((id, index) => [id, created[index].result.message_id]));
    let serial = 0;
    async function commit(request) {
      const receipt = await control({ operation_id: '1733-' + ++serial, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    }
    const post = (id, body, args = {}, join = true) => commit({ method: 'agent_message',
      sender: agent, topic_id: 'badges-' + id, whole_topic: true, join, body,
      post_args: { divergence_reason: 'Independent rail notification fixture.', ...args } });
    const ask = { addressees: [actor], intent: 'ask', ask_wait: {
      root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: 'Which page?',
        options: ['First', 'Second'], default: 'First', reason: null }],
    } };
    const reply = id => ({ reply_to: sources[id], reply_without_quote: 'The fixture replies to the opening message.' });
    await post('ask', 'A question for the reader', ask);
    const gray = await post('gray', 'Direct topic reply', reply('gray'));
    await post('dot', 'A named update on its own', { intent: 'tell', addressees: [actor] });
    await post('combined', 'One direct reply', reply('combined'));
    await post('combined', 'A separate question', ask, false);
    const first = await post('first', 'Oldest reply in the folder', reply('first'));
    const second = await post('second', 'Next reply in the folder', reply('second'));
    await post('folded-ask', 'One question in a folded outcome', ask);
    const outcomeReply = await post('folded-gray', 'Direct reply in a folded outcome', reply('folded-gray'));
    await post('folded-dot', 'A named update in a folded outcome', { intent: 'tell', addressees: [actor] });
    const { folder } = await commit({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
      args: { name: 'Folded replies', topic_ids: ['badges-first', 'badges-second'] } });

    context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    await context.addInitScript(({ instance, actor, look, folded }) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-highlight', '2');
      localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]),
        JSON.stringify(Object.fromEntries([['w1', true], ...folded.map(id => [id, false])])));
    }, { instance, actor, look, folded: foldedKinds.map(workspace) });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    report.assets = await verifyPencilBuild(page, build);
    const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    const topic = name => outcome.locator(`a[data-topic-id="badges-${name}"]`);
    const folded = outcome.locator(`.ol-folder[data-folder-id="${folder.id}"] > .ol-folder-name`);
    async function openRail() {
      if (await page.locator('#reader[open]').isVisible()) await press(page.locator('#reader-close'));
      if (phone && !await outcome.locator('.ol-disclosure').first().isVisible()) await press(page.locator('#rail-open'));
      if (!await topic('ask').isVisible()) await press(outcome.locator('.ol-disclosure').first());
    }
    await openRail();
    const yellow = topic('ask').locator('.rail-need'), direct = topic('gray').locator('.rail-reply');
    const mixed = topic('combined').locator('.rail-need'), folderBadge = folded.locator('.rail-reply');
    for (const badge of [yellow, direct, mixed, folderBadge]) await badge.waitFor();
    assert.equal(await yellow.textContent(), '1');
    assert.equal(await direct.getAttribute('aria-label'), '1 reply to you');
    assert.equal(await mixed.getAttribute('aria-label'), '1 question · 1 reply to you');
    assert.equal(await mixed.textContent(), '1');
    assert.equal(await topic('combined').locator('.rail-reply').count(), 0);
    assert.equal(await topic('dot').locator('.rail-need,.rail-reply').count(), 0);
    for (const row of [topic('ask'), topic('gray'), topic('dot'), topic('combined'), folded]) await row.locator('.rail-pip').waitFor();
    assert.equal(await folderBadge.textContent(), '2');
    assert.equal(await folded.getAttribute('aria-expanded'), 'false');
    const collapsedRow = kind => page.locator(`#outline .ol-outcome[data-workspace-id="${workspace(kind)}"] > .ol-row`);
    const collapsedAsk = collapsedRow('ask'), collapsedGray = collapsedRow('gray'), collapsedDot = collapsedRow('dot');
    for (const row of [collapsedAsk, collapsedGray, collapsedDot]) await row.locator('.rail-pip').waitFor();
    assert.equal(await collapsedAsk.locator('.rail-need:visible').count(), 1);
    assert.equal(await collapsedAsk.locator('.ol-conversation-waiting:visible').count(), 0);
    assert.equal(await collapsedGray.locator('.rail-reply:visible').count(), 1);
    assert.equal(await collapsedDot.locator('.rail-need:visible,.rail-reply:visible,.ol-conversation-waiting:visible').count(), 0);
    result.geometry = { yellow: await yellow.evaluate(badgeGeometry), gray: await direct.evaluate(badgeGeometry) };
    for (const style of Object.values(result.geometry)) {
      assert.ok(Math.abs(style.height - 22) <= 0.5 && style.width >= 22, JSON.stringify(style));
      assert.equal(style.fontSize, '12px');
      assert.equal(style.fontWeight, '700');
      assert.ok(style.contrast >= 4.5, JSON.stringify(style));
    }
    assert.notEqual(result.geometry.gray.fill, result.geometry.yellow.fill);
    await page.locator('#rail').screenshot({ path: join(output, label + '-rail.png') });

    async function land(badge, name, id, body) {
      await press(badge);
      await page.waitForFunction(({ name, id, body }) => {
        const target = new URL(location.href).searchParams;
        const reader = document.querySelector('#reader[open] #source-body');
        const rendered = document.querySelector(`#messages [data-id="${id}"]`);
        return target.get('topic') === 'badges-' + name &&
          (reader?.textContent.includes(body) || rendered?.classList.contains('lit') ||
           target.get('message') === id && rendered?.getClientRects().length);
      }, { name, id, body });
      result.clicks.push({ topic: name, message: id });
      await openRail();
    }
    await land(direct, 'gray', gray.message_id, 'Direct topic reply');
    await land(folderBadge, 'first', first.message_id, 'Oldest reply in the folder');
    await page.waitForFunction(id => document.querySelector(`.ol-folder[data-folder-id="${id}"] .rail-reply`)?.textContent === '1', folder.id);
    assert.equal(await folded.getAttribute('aria-expanded'), 'false');
    await page.waitForFunction(id => document.querySelector(
      `.ol-folder[data-folder-id="${id}"] > .ol-folder-name[data-current-topic]`), folder.id);
    result.geometry.selectedGray = await folderBadge.evaluate(badgeGeometry);
    assert.ok(result.geometry.selectedGray.contrast >= 4.5, JSON.stringify(result.geometry.selectedGray));
    await land(folderBadge, 'second', second.message_id, 'Next reply in the folder');
    await folderBadge.waitFor({ state: 'hidden' });
    await land(collapsedGray.locator('.rail-reply'), 'folded-gray', outcomeReply.message_id, 'Direct reply in a folded outcome');
    assert.deepEqual(pageErrors, []);
    console.log(engine, label, 'PASS', result.clicks.map(entry => entry.topic).join(', '));
  } catch (error) {
    result.error = String(error.stack ?? error);
    if (context?.pages().length) await context.pages()[0].screenshot({ path: join(output, label + '-error.png') }).catch(() => {});
    throw error;
  } finally {
    await context?.close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  for (const look of ['black', 'paper']) for (const width of [390, 1280]) {
    if (!filter || filter === look + '-' + width) await check(width, look);
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
}
