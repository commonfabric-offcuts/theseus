// Run the same fixture against both checkouts from their repository roots.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = ''] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['replies.mjs', 'message-format.mjs', 'links.mjs']);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head, before, engine, frames: [], errors: [] };
const topic = 'harbor-routes', href = 'https://example.test/routes';
const terminal = 'See https://example.test/_docs_/a';
const cases = [
  { key: 'ask', raw: "**Harbor routes didn't finish.**", words: "Harbor routes didn't finish.", answer: 'Try again.' },
  { key: 'code', raw: 'Try `route_check` first.', words: 'Try route_check first.', answer: 'The check passed.' },
  { key: 'link', raw: 'See [the _map_](' + href + ').', words: 'See the map.', answer: 'The west entrance is open.' },
  { key: 'url', raw: terminal, words: terminal, answer: 'I found the file.' },
];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor routes' }] });
  await control({ method: 'actor_name', actor_id: agent, name: 'Scout' });
  const commit = async request => {
    const receipt = await control(request);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  for (const entry of cases) {
    const ask = entry.key === 'ask';
    const parent = await commit({ method: 'agent_message', operation_id: 'source-' + entry.key, topic_id: topic,
      sender: agent, join: ask, member: ask, whole_topic: true, read: true, body: entry.raw,
      post_args: { intent: ask ? 'ask' : 'tell', addressees: [actor], divergence_reason: 'Separate route check.',
        ...(ask && { go_ahead: false, ask_wait: { root_id: null, cover_revision: 0, questions: [
          { actor_id: actor, text: entry.raw, options: ['Try again', 'Stop'], default: 'Try again', reason: null },
        ] } }) } });
    entry.parent = parent.message_id;
    const reply = await commit({ method: 'agent_message', operation_id: 'reply-' + entry.key, topic_id: topic,
      sender: actor, reply_to: entry.parent, read: true, body: entry.answer, intent: 'tell', addressees: [agent] });
    entry.id = reply.message_id;
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', operation_id: 'open-' + entry.key,
      message_id: entry.parent, args: { level: 'open' } });
  }
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) {
    const scene = [engine, width, look].join('-'), phone = width === 390;
    if (filter && !scene.includes(filter)) continue;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push([scene, error.message]));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const frame = { scene, checks: [] };
    report.frames.push(frame);
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      frame.served = await verifyPencilBuild(page, build);
      for (const entry of cases) {
        const stack = page.locator('#messages .reply-stack[data-stack="' + entry.parent + '"]');
        const card = stack.locator('.message-card[data-id="' + entry.id + '"]');
        const line = card.locator(':scope > .message-reply-to');
        const toggle = stack.locator(':scope > .stack-record-toggle');
        if (!await card.isVisible() && await toggle.isVisible()) await toggle.click();
        if (!await line.isVisible() && await card.locator(':scope > .message-folded').isVisible())
          await card.locator(':scope > .message-folded').click();
        await line.waitFor();
        await line.evaluate(node => node.scrollIntoView({ block: 'center' }));
        const text = await line.textContent(), links = await line.locator('a').evaluateAll(nodes => nodes.map(a => a.href));
        frame.checks.push({ key: entry.key, text, links });
        assert.equal(text, 'Replying to Scout: ' + (before ? entry.raw : entry.words));
        if (!before) assert.deepEqual(links, entry.key === 'link' ? [href] : []);
        await page.screenshot({ path: join(out, scene + '-' + entry.key + '.png'), animations: 'disabled' });
      }
      console.log(scene, frame.checks);
    } catch (error) {
      await page.screenshot({ path: join(out, scene + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await page.close(); }
  }
  assert.ok(report.frames.length);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.exit = await exit;
  report.stderr = errors();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal(report.exit.code, 0);
  assert.equal(report.stderr, '');
}
