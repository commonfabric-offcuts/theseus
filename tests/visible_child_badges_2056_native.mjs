// Compare the same real two-Ask tree on the control and the candidate.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const build = pencilBuild(['outline-rail.mjs', 'topic-navigation.mjs']);
const [output, side, engine = 'chromium'] = process.argv.slice(2);
assert.ok(['control', 'head'].includes(side));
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
    topics: topics.map(topic => ({ ...topic, workspace_id: id })) })) committed(receipt);
  const { folder } = committed(await control({ method: 'folder', kind: 'folder.create', operation_id: 'file-lunch',
    target: { workspace_id: id }, args: { name: 'Supplies', topic_ids: ['lunch'] } }));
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
    try {
      await page.addInitScript(({ instance, actor, id, phone }) => {
        localStorage.setItem('theseus-look', phone ? 'black' : 'paper');
        localStorage.setItem('theseus-one-outcome', '');
        localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ [id]: true }));
      }, { instance, actor, id, phone });
      await page.goto(origin + '/?topic=t1');
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      report.assets ??= await verifyPencilBuild(page, build);
      if (phone) {
        await page.locator('#rail-open').tap();
        await page.locator('#rail.open').waitFor();
      }
      const press = node => phone ? node.tap() : node.click();
      const tree = page.locator('#outline .ol-outcome[data-workspace-id="field-trip"]');
      const group = tree.locator('.ol-folder[data-folder-id="' + folder.id + '"] > .ol-folder-name');
      const disclosure = tree.locator('.ol-disclosure');
      const fresh = page.locator('#outline-only-new');
      const topicAsk = topic => tree.locator('a[data-topic-id="' + topic + '"] .rail-need');
      const balloon = tree.locator('.ol-conversation-control');
      const badge = balloon.locator('.ol-conversation-waiting');
      const check = async (stage, pass, count) => {
        const expected = side === 'control' ? 2 : count;
        await badge.waitFor({ state: expected ? 'visible' : 'hidden' });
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
      await topicAsk('route').waitFor();
      await group.locator('.rail-need').waitFor();
      for (const pass of [1, 2]) {
        await check('closed-folder', pass, 1);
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
        await check('refolded-folder', pass, 1);
      }
    } catch (error) {
      await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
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
