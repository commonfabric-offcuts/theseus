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
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const requests = [], faults = [], samples = {}, display = {}, arrivals = new Map();
let browser, page;
try {
  const { origin, actor, agent, instance_id: instance } = await control({ method: 'ready' });
  const member = await control({ method: 'outcome_change', sender: actor, member: 'fixture-other-person',
    workspace_id: 'w1', present: true, operation_id: 'tab-human' });
  assert.equal(member.status, 'committed', JSON.stringify(member));
  const topics = ['Garden', 'Test'].map((title, i) => ({ id: 't-' + String(i + 1).repeat(32), title, participants: [agent] }));
  for (const result of await control({ method: 'navigation_topics', topics })) assert.equal(result.status, 'committed');
  browser = await chromium.launch({
    executablePath: process.env.AIM_CHROME_FOR_TESTING || process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'],
  });
  page = await browser.newPage({ viewport: { width: 1380, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => faults.push(error.message));
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const unread = JSON.parse(payload).attention?.unread;
    if (Number.isSafeInteger(unread) && !arrivals.has(unread)) arrivals.set(unread, performance.now());
  }));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') requests.push(request.postDataJSON().name);
  });
  await page.addInitScript(({ actor, instance }) => {
    Object.defineProperties(document, {
      visibilityState: { get: () => window.bg ? 'hidden' : 'visible' },
      hidden: { get: () => Boolean(window.bg) },
    });
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
  }, { actor, instance });
  await page.goto(origin + '/?topic=' + topics[0].id);
  await page.locator('body[data-ready=true]').waitFor();
  const row = '.ol-topics a[data-topic-id="' + topics[1].id + '"]';
  await page.locator(row).first().waitFor({ state: 'visible' });
  const people = '.people-wide .person-row, .person-tile', cards = '#messages .message-card[data-id]';
  await page.locator(people).filter({ visible: true }).first().waitFor();
  await page.locator(cards).filter({ visible: true }).first().waitFor();
  const show = (hidden, focusFirst = false) => page.evaluate(({ hidden, focusFirst }) => {
    window.bg = hidden;
    if (!hidden && focusFirst) window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    if (!hidden && !focusFirst) window.dispatchEvent(new Event('focus'));
    return new Promise(done => requestAnimationFrame(() => done(document.title)));
  }, { hidden, focusFirst });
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
  // Check on every frame without asking the page to evaluate a string under CSP.
  const pip = count => page.evaluate(async ({ row, count }) => {
    const start = performance.now();
    while (performance.now() - start < 15000) {
      await new Promise(requestAnimationFrame);
      for (const link of document.querySelectorAll(row)) {
        const dot = link.querySelector('.rail-pip[data-lands="unread"]');
        if (dot?.getClientRects().length && getComputedStyle(dot).visibility === 'visible' &&
            link.textContent.includes(count + ' unread')) return;
      }
    }
    throw new Error('missing unread ' + count + ' in ' + document.querySelector(row)?.outerHTML);
  }, { row, count });
  // The open feed holds new dossiers above the reader's place until they
  // choose New above. Check both the actual card and the visible offer.
  const arrived = async (body, count) => {
    await page.locator(cards).filter({ hasText: body }).waitFor({ state: 'attached' });
    await page.locator('button.new-above').filter({ hasText: 'New above · ' + count + ' ↑' }).waitFor();
  };
  await page.waitForTimeout(1450);
  for (const count of [1, 2]) {
    await page.evaluate(selectors => {
      const watches = Object.entries(selectors).map(([name, selector]) => {
        const elements = [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length);
        let edits = 0;
        const observer = new MutationObserver(records => { edits += records.length; });
        for (const el of elements) observer.observe(el, { subtree: true, childList: true, characterData: true });
        return () => {
          observer.disconnect();
          return [name, { rows: elements.length, edits, retained: elements.every(el => el.isConnected) }];
        };
      });
      window.reportEdits = () => Object.fromEntries(watches.map(report => report()));
    }, { people, cards });
    let latency;
    await sample('visible' + count, async () => {
      await post(1);
      await pip(count);
      assert.ok(arrivals.has(count), 'expected live unread frame ' + count);
      latency = Math.round(performance.now() - arrivals.get(count));
    });
    const title = await page.title();
    assert.ok(title.startsWith('(' + count + ')'), title);
    display[count] = { latency, ...await page.evaluate(() => window.reportEdits()) };
    console.log('visible paint', count, JSON.stringify(display[count]));
  }
  for (const [count, focusFirst] of [[3, true], [4, false]]) {
    await show(true);
    const name = focusFirst ? 'focusFirst' : 'visibilityFirst';
    requests.length = 0;
    await post(1);
    await page.waitForTimeout(3000);
    samples['hidden' + count] = requests.slice();
    console.log('hidden', count, requests.length, JSON.stringify(requests));
    await sample(name, async () => {
      display[name] = await show(false, focusFirst);
      await pip(count);
    });
  }
  await show(true);
  const deferred = await post(0);
  for (let i = 0; i < 150 && !arrivals.has(5); ++i) await page.waitForTimeout(20);
  assert.ok(arrivals.has(5), 'hidden in-topic arrival precedes the return');
  await sample('return', async () => { await show(false); await arrived(deferred, 1); });
  await sample('here', async () => arrived(await post(0), 2));
  await sample('waiting', async () => {
    const answer = await seedAsk(control, { operation_id: 'tab-wait', sender: agent,
      topic_id: topics[1].id, body: 'Which tree should we plant?' }, actor, ['Pear', 'Apple']);
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    await page.locator(row + ' .rail-need').first().waitFor({ state: 'visible' });
    await pip(5);
  });
  assert.deepEqual(faults, []);
  if (!baseline) {
    for (const names of [samples.visible1, samples.visible2]) {
      assert.equal(names.filter(name => name === 'changes').length, 1);
      assert.deepEqual(names.filter(name => ['people', 'conversation', 'topic_dossier_counts', 'topic_open_dossiers',
        'topic_unread', 'wakes', 'pipeline_row', 'coming_up', 'for_you'].includes(name)), []);
      assert.ok(names.length <= 6, names.join(', '));
    }
    for (const count of [1, 2]) for (const part of ['people', 'cards']) {
      const { rows, edits, retained } = display[count][part];
      assert.ok(rows > 0 && retained, part + ' must stay mounted');
      assert.equal(edits, 0, part + ' changed during a sibling arrival');
    }
    for (const [count, name] of [[3, 'focusFirst'], [4, 'visibilityFirst']]) {
      assert.deepEqual(samples['hidden' + count], []);
      assert.ok(display[name].startsWith('(' + count + ')'), name + ' first frame ' + display[name]);
      assert.equal(samples[name].filter(value => value === 'attention').length, 1);
    }
  }
} finally {
  console.log(JSON.stringify({ baseline, samples, display, faults, lastRequests: requests }));
  await browser?.close();
  fixture.stdin.end();
  await exit;
  if (errors()) console.error(errors().slice(-1200));
}
