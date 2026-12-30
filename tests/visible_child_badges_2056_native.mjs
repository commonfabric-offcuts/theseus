// Compare the same real two-Ask tree on the control and the candidate.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const build = pencilBuild(['outline-rail.mjs', 'outline-folders.mjs', 'topic-navigation.mjs']);
const [output, side, engine = 'chromium'] = process.argv.slice(2);
assert.ok(['control', 'base', 'head'].includes(side)); // Before 2056, before 2070, after both.
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { side, engine, checks: [], errors: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent, instance_id: instance } = await control({ method: 'ready' });
  const id = 'field-trip';
  const [workspace] = await control({ method: 'navigation_workspaces', workspaces: [{ id, title: 'Field trip', team: [agent] }] });
  committed(workspace);
  const topics = [{ id: 'route', title: 'Trail route' }, { id: 'lunch', title: 'Lunch plans' }];
  for (const receipt of await control({ method: 'navigation_topics',
    topics: [...topics, { id: 'spare', title: 'Transport' }, { id: 'next', title: 'Trip dates' }]
      .map(topic => ({ ...topic, workspace_id: id })) })) committed(receipt);
  const { folder } = committed(await control({ method: 'folder', kind: 'folder.create', operation_id: 'file-lunch',
    target: { workspace_id: id }, args: { name: 'Supplies', topic_ids: ['lunch'] } }));
  const { folder: alias } = committed(await control({ method: 'folder', kind: 'folder.create', operation_id: 'make-alias',
    target: { workspace_id: id }, args: { name: 'Picnic' } }));
  committed(await control({ method: 'folder', kind: 'folder.place', operation_id: 'alias-lunch',
    target: { workspace_id: id }, args: { mode: 'alias', dest: alias.id, topic_ids: ['lunch'] } }));
  const { folder: maps } = committed(await control({ method: 'folder', kind: 'folder.create', operation_id: 'file-route',
    target: { workspace_id: id }, args: { name: 'Maps', topic_ids: ['route'] } }));
  for (const { id: topic } of topics) {
    const body = 'Which day works best?';
    committed(await control({ method: 'agent_message', operation_id: 'ask-' + topic, topic_id: topic, sender: agent,
      join: true, read: topic === 'route', whole_topic: true, body, post_args: {
        divergence_reason: 'Separate trip question.', addressees: [actor], intent: 'ask',
        ask_wait: { root_id: null, cover_revision: 0, questions: [
          { actor_id: actor, text: body, options: ['Monday', 'Friday'], default: 'Friday', reason: null },
        ] },
      } }));
  }
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 880 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    page.setDefaultTimeout(10000);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const held = Promise.withResolvers();
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'workspace_counts' || !args.folder_counts || !args.workspace_ids.includes(id)) return route.continue();
      const response = await route.fetch();
      held.resolve();
      await gate;
      await route.fulfill({ response });
    });
    try {
      await page.addInitScript(({ instance, actor, id, phone }) => {
        localStorage.setItem('theseus-look', phone ? 'black' : 'paper');
        localStorage.setItem('theseus-one-outcome', '');
        sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ [id]: true }));
      }, { instance, actor, id, phone });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      report.assets ??= await verifyPencilBuild(page, build);
      if (phone) {
        await page.locator('#rail-open').tap();
        await page.locator('#rail.open').waitFor();
      }
      const press = node => phone ? node.tap() : node.click();
      const tree = page.locator('#outline .ol-outcome[data-workspace-id="field-trip"]');
      const group = tree.locator('.ol-folder[data-folder-id="' + folder.id + '"] > .ol-folder-name');
      const picnic = tree.locator('.ol-folder[data-folder-id="' + alias.id + '"] > .ol-folder-name');
      const map = tree.locator('.ol-folder[data-folder-id="' + maps.id + '"] > .ol-folder-name');
      const disclosure = tree.locator('.ol-disclosure');
      const fresh = page.locator('#outline-only-new');
      const topicAsk = topic => tree.locator('a[data-topic-id="' + topic + '"] .rail-need:visible');
      const balloon = tree.locator('.ol-conversation-control');
      const badge = balloon.locator('.ol-conversation-waiting');
      const check = async (stage, pass, count, base = count) => {
        const expected = side === 'control' ? 2 : side === 'base' ? base : count;
        if (expected) await badge.filter({ hasText: expected === 2 ? /^2 Asks$/ : /^Ask$/ }).waitFor();
        else await badge.waitFor({ state: 'hidden' });
        const text = await badge.textContent();
        assert.equal(text, expected === 2 ? '2 Asks' : expected ? 'Ask' : '');
        assert.equal(await balloon.getAttribute('aria-label'), 'Field trip, its page' +
          (expected === 2 ? ', 2 Asks waiting on you' : expected ? ', 1 Ask waiting on you' : ''));
        assert.equal(await page.locator('#outline-only-waiting .n').textContent(), '2');
        report.checks.push({ width, pass, stage, text });
        if (pass === 1) await page.locator('#rail').screenshot({ path: join(output, width + '-' + stage + '.png') });
      };
      await disclosure.waitFor();
      await page.locator('#outline-only-waiting .n').filter({ hasText: /^2$/ }).waitFor();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
      await group.waitFor();
      // A folder request from the first page must still be in flight when
      // both successor pages take ownership of the retained sidebar.
      const timer = setTimeout(() => held.reject(Error('No folder response to hold')), 10000);
      try { await held.promise; } finally { clearTimeout(timer); }
      for (const dest of ['spare', 'next']) {
        await press(tree.locator('a[data-topic-id="' + dest + '"]'));
        await page.waitForURL(url => url.searchParams.get('topic') === dest);
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) await page.locator('#rail-open').tap();
        await check('pending-' + dest, 1, 2);
      }
      release();
      await group.locator('.rail-need').waitFor();
      await picnic.locator('.rail-need').waitFor();
      await map.locator('.rail-need').waitFor();
      for (const pass of [1, 2]) {
        await check('closed-folders', pass, 0, 2);
        await press(fresh);
        await map.waitFor({ state: 'hidden' });
        await group.locator('.rail-need').waitFor();
        await check('hidden-read-folder', pass, 1, 2);
        await press(fresh);
        await press(picnic.locator('.glyph'));
        await topicAsk('lunch').waitFor();
        await check('open-alias', pass, 0, 1);
        await press(picnic.locator('.glyph'));
        await press(map.locator('.glyph'));
        await topicAsk('route').waitFor();
        await check('closed-folder', pass, 0, 1);
        await press(group.locator('.glyph'));
        await topicAsk('lunch').waitFor();
        await check('open', pass, 0);
        await press(fresh);
        await topicAsk('route').waitFor({ state: 'hidden' });
        await topicAsk('lunch').waitFor();
        await check('new', pass, 1);
        await press(fresh);
        await topicAsk('route').waitFor();
        await check('restored', pass, 0);
        await press(disclosure);
        const folded = tree.locator('.ol-outcome-unread .rail-need');
        await folded.waitFor();
        assert.equal(await folded.textContent(), '2 Asks');
        assert.equal(await badge.isVisible(), false);
        if (pass === 1) await page.locator('#rail').screenshot({ path: join(output, width + '-folded.png') });
        await press(disclosure);
        await topicAsk('lunch').waitFor();
        await check('reopened', pass, 0);
        await press(group.locator('.glyph'));
        await topicAsk('lunch').waitFor({ state: 'hidden' });
        await check('refolded-folder', pass, 0, 1);
        await press(map.locator('.glyph'));
        await topicAsk('route').waitFor({ state: 'hidden' });
      }
    } catch (error) {
      await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally { release(); await context.close(); }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.stopped = await exit;
  report.stderr = errors();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(report.stopped.code, 0);
  assert.equal(report.stderr, '');
}
