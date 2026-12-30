// Run the same driver in each checkout with an isolated HTTP fixture.
// node PATH/agents_rail_2039_native.mjs chromium|webkit OUT
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out] = process.argv.slice(2);
assert(out && ['chromium', 'webkit'].includes(engine));
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, visits: [], faults: [] };
let browser, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const topic = 'agents-rail-2039', feedUrl = origin + '/?topic=' + topic;
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden schedule', participants: [agent] }] });
  let sequence = 0;
  const post = async (body, reply) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'rail-2039-' + (++sequence),
      sender: agent, topic_id: topic, source: 'topic', join: true, body, addressees: [actor], intent: 'tell',
      ...(reply ? { reply_to: reply, reply_without_quote: 'Separate fixture reply.' }
        : { divergence_reason: 'Separate fixture dossier.' }) });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const root = report.root = await post('The orchard plan');
  const reply = await post('Plant the pear trees by the fence.', root);
  const other = report.other = await post('Watering the greenhouse');
  const otherReply = await post('Water the seedlings in the morning.', other);
  for (const message of [reply, otherReply]) {
    const star = await control({ method: 'stack_act', sender: actor, message_id: message,
      kind: 'message.star', args: { starred: true }, operation_id: 'rail-2039-star-' + (++sequence) });
    assert.equal(star.status, 'committed');
  }
  for (let n = 1; n <= 35; n++) await post('Later garden note ' + n);
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.browser = browser.version();
  for (const width of [1280, 390]) {
    const phone = width === 390;
    page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.faults.push(error.stack));
    const press = element => phone ? element.tap() : element.click();
    const agents = page.getByRole('tab', { name: /^Agents/ });
    const feed = page.getByRole('tab', { name: /^Feed/, selected: true });
    const onAgents = async url => {
      await page.waitForURL(url + '&view=agents');
      await page.locator('body[data-topic-agents] #team-page').waitFor();
      assert.equal(await agents.getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('#messages').isVisible(), false);
    };
    const choose = async (label, expected = root) => {
      if (phone) await press(page.locator('#rail-open'));
      const disclosure = page.getByRole('button', { name: 'Open topics in Isolated wiring', exact: true });
      if (await disclosure.isVisible()) await press(disclosure);
      const row = page.locator('#outline .ol-dossier[data-dossier-id="' + expected + '"] .ol-dossier-words');
      await row.waitFor();
      await page.screenshot({ path: join(out, label + '-agents.png') });
      const place = await page.evaluate(() => history.state.aimPlace);
      await press(row);
      await page.waitForURL(feedUrl);
      await feed.waitFor();
      await page.locator('#messages .reply-stack[data-stack="' + expected + '"]').waitFor();
      await page.waitForFunction(id => document.activeElement?.dataset.id === id ||
        document.activeElement?.closest('.reply-stack')?.dataset.stack === id, expected);
      const result = await page.evaluate(() => {
        const focus = document.activeElement, box = focus.getBoundingClientRect();
        return { address: location.search, place: history.state.aimPlace, focus: focus.dataset.id ?? focus.className,
          visible: box.bottom > 0 && box.top < innerHeight && box.width > 0 && box.height > 0,
          agents: 'topicAgents' in document.body.dataset, reader: document.getElementById('reader').open };
      });
      report.visits.push({ label, expected, priorPlace: place, ...result });
      assert.equal(result.place, place + 1, label);
      assert.ok(result.visible && !result.agents && !result.reader, JSON.stringify(result));
      await page.screenshot({ path: join(out, label + '-feed.png') });
    };
    await page.goto(feedUrl);
    await page.locator('body[data-ready=true]').waitFor();
    const served = await page.request.get(origin + '/app.mjs');
    assert.ok(served.ok());
    const bytes = await served.body();
    assert.deepEqual(bytes, await readFile('web/app.mjs'));
    report.app = createHash('sha256').update(bytes).digest('hex');
    await press(agents);
    await onAgents(feedUrl);
    await choose(width + '-first');
    await page.goBack();
    await onAgents(feedUrl);
    await choose(width + '-repeat');
    await page.goBack();
    await onAgents(feedUrl);
    await page.goForward();
    await page.waitForURL(feedUrl);
    await feed.waitFor();
    await press(agents);
    await press(page.getByRole('tab', { name: /^Feed/ }));
    await press(agents);
    await onAgents(feedUrl);
    await choose(width + '-rapid', other);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(agents);
    await onAgents(origin + '/?topic=t1');
    await choose(width + '-cross');
    await page.goBack();
    await onAgents(origin + '/?topic=t1');
    await page.close();
  }
  assert.deepEqual(report.faults, []);
  console.log(engine, report.visits.length, 'dossier landings');
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
