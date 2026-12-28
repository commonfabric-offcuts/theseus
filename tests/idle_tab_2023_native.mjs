// Run this same file from the base checkout with --control and from the
// candidate without it. Count real HTTP requests, including retries. Only
// document visibility is simulated, so headless tab scheduling cannot mask work.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';
import { seedAsk } from './posting_seed.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core');
const baseline = process.argv.includes('--control');
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const requests = [], faults = [], samples = {};
let browser, page;
try {
  const { origin, actor, agent, instance_id: instance } = await control({ method: 'ready' });
  const topics = ['Garden', 'Test'].map((title, i) => ({ id: 't-' + String(i + 1).repeat(32), title, participants: [agent] }));
  for (const result of await control({ method: 'navigation_topics', topics })) assert.equal(result.status, 'committed');
  browser = await chromium.launch({
    executablePath: process.env.AIM_CHROME_FOR_TESTING || process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'],
  });
  page = await browser.newPage({ viewport: { width: 1380, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => faults.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') requests.push(request.postDataJSON().name);
  });
  await page.addInitScript(({ actor, instance }) => {
    Object.defineProperties(document, {
      visibilityState: { get: () => window.bg ? 'hidden' : 'visible' },
      hidden: { get: () => Boolean(window.bg) },
    });
    localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
  }, { actor, instance });
  await page.goto(origin + '/?topic=' + topics[0].id);
  await page.locator('body[data-ready=true]').waitFor();
  const row = '.ol-topics a[data-topic-id="' + topics[1].id + '"]';
  await page.locator(row).first().waitFor({ state: 'visible' });
  const show = hidden => page.evaluate(value => {
    window.bg = value;
    document.dispatchEvent(new Event('visibilitychange'));
    if (!value) window.dispatchEvent(new Event('focus'));
  }, hidden);
  let sequence = 0;
  async function post(index) {
    const body = 'Garden arrival ' + ++sequence;
    const answer = await control({ method: 'agent_message', operation_id: 'tab-post-' + sequence,
      topic_id: topics[index].id, sender: agent, body, whole_topic: true,
      post_args: { divergence_reason: 'Independent garden update.', intent: 'tell', addressees: [actor] } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return body;
  }
  async function sample(name, act) {
    requests.length = 0;
    await act();
    // Include trailing requests beyond the one-second change throttle.
    await page.waitForTimeout(1450);
    samples[name] = requests.slice();
    console.log(name, requests.length, JSON.stringify(requests));
  }
  const pip = async count => page.waitForFunction(({ row, count }) => [...document.querySelectorAll(row)].some(link => {
    const dot = link.querySelector('.rail-pip[data-lands="unread"]');
    return dot?.getClientRects().length && getComputedStyle(dot).visibility === 'visible' &&
      link.textContent.includes(count + ' unread');
  }), { row, count });
  const arrived = body => page.getByText(body, { exact: false }).first().waitFor({ state: 'visible' });
  await page.waitForTimeout(1450);
  for (const count of [1, 2]) await sample('visible' + count, async () => {
    await post(1);
    await pip(count);
    await page.waitForFunction(n => document.title.startsWith('(' + n + ')'), count);
  });
  await show(true);
  await sample('hidden', () => post(1));
  const deferred = await post(0);
  await sample('return', async () => { await show(false); await pip(3); await arrived(deferred); });
  await sample('here', async () => arrived(await post(0)));
  await sample('waiting', async () => {
    const answer = await seedAsk(control, { operation_id: 'tab-wait', sender: agent,
      topic_id: topics[1].id, body: 'Which tree should we plant?' }, actor, ['Pear', 'Apple']);
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    await page.locator(row + ' .rail-need').first().waitFor({ state: 'visible' });
    await pip(4);
  });
  assert.deepEqual(faults, []);
  if (!baseline) {
    for (const names of [samples.visible1, samples.visible2]) {
      assert.equal(names.filter(name => name === 'changes').length, 1);
      assert.deepEqual(names.filter(name => ['people', 'conversation', 'topic_dossier_counts', 'topic_open_dossiers',
        'topic_unread', 'wakes', 'pipeline_row', 'coming_up', 'for_you'].includes(name)), []);
      assert.ok(names.length <= 6, names.join(', '));
    }
    assert.deepEqual(samples.hidden, []);
  }
} finally {
  console.log(JSON.stringify({ baseline, samples, faults, lastRequests: requests }));
  await browser?.close();
  fixture.stdin.end();
  await exit;
  if (errors()) console.error(errors().slice(-1200));
}
