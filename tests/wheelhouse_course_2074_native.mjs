// From a checkout, pass OUTPUT and chromium or webkit. On Release 1235 append "control".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode = 'head'] = process.argv.slice(2);
assert.ok(['head', 'control'].includes(mode));
const build = pencilBuild(['wheelhouse.mjs', 'message-format.mjs', 'wheelhouse.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async args => {
    const result = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const topic = 'harbor', map = 'https://example.test/map';
  const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor access', participants: [agent] }] });
  assert.equal(seed.status, 'committed');
  const root = seed.result.message_id;
  const text = 'Use [the map](' + map + ') for **visitors** at `B2`?';
  const { message_id: ask } = await commit({ method: 'agent_message', topic_id: topic, sender: agent,
    body: '@reader, ' + text, read: true, whole_topic: true,
    post_args: { intent: 'ask', addressees: [actor], reply_to: root, reply_without_quote: 'The whole plan.',
      ask_wait: { root_id: root, cover_revision: 0, questions: [
        { actor_id: actor, text, options: ['Use it', 'Not yet'], default: 'Use it', reason: null },
      ] } } });
  await commit({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
    args: { headline: 'Plan the harbor visit.', moves: [] } });

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const attempt of [1, 2]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => failures.push(error.message));
    const press = target => phone ? target.tap() : target.click();
    const reads = [];
    page.on('request', request => {
      if (request.url() !== origin + '/api/view') return;
      const { name, args } = request.postDataJSON();
      if (['topic_opening', 'topic_messages', 'dossier_cover_revisions', 'source'].includes(name))
        reads.push({ name, args });
    });
    await page.goto(origin + '/?workspace=w1');
    await page.locator('body[data-ready=true]').waitFor();
    const card = page.locator('#outcome-wheelhouse');
    const row = card.locator('a.wh-step-wait[data-wh-focus="course:' + root + '"]');
    await row.waitFor();
    const close = page.getByRole('button', { name: 'Close For you', exact: true });
    if (await close.isVisible()) await press(close);
    await page.evaluate(() => document.fonts.ready);
    await verifyPencilBuild(page, build);
    await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
    const words = row.locator('.wh-step-words > span');
    const result = { width, attempt, text: await words.textContent(), href: await row.getAttribute('href'),
      bounds: await row.boundingBox(), previewReads: reads.splice(0), reads };
    results.push(result);
    await page.screenshot({ path: join(out, width + '-' + attempt + '.png') });
    assert.equal(result.text, 'waits on you: ' + (mode === 'control' ? text : 'Use the map for visitors at B2?'));
    assert.equal(await row.locator('a, button').count(), 0);
    assert.equal(await words.locator('*').count(), 0);
    assert.equal(result.href, '?topic=' + topic + '&message=' + root);
    assert.ok(result.bounds.x >= 0 && result.bounds.x + result.bounds.width <= width);
    // The rich question already loads its Ask by ID. Course needs no read of the root.
    assert.deepEqual(result.previewReads, [
      { name: 'topic_messages', args: { topic_id: topic, message_ids: [ask], position_format: 'root-table-v1' } },
    ]);
    // The rich question keeps its separate resource link. The entire Course preview opens the root.
    await card.locator('.wh-wait[data-ask="' + ask + '"] a.for-you-link[href="' + map + '"]').first().waitFor();
    await press(words);
    await page.waitForURL(url => url.searchParams.get('topic') === topic);
    await page.locator('#messages .message-card[data-id="' + root + '"]').waitFor({ state: 'attached' });
    assert.deepEqual(reads.filter(r => r.name === 'topic_opening').map(r => r.args.message_id), [root]);
    assert.equal(page.context().pages().length, 1);
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, mode, build, results, failures }, null, 2));
  assert.equal((await exit).code, 0, errors());
}
