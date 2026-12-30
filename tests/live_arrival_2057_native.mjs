// Run from the checkout with AIM_CHROME and AIM_PLAYWRIGHT_CORE.
// Count real style resolutions on existing cards. The number of elements
// rechecked matters here, independent of the speed of the machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);

async function traceCards(page, act) {
  const cdp = await page.context().newCDPSession(page);
  const cards = new Map(), visited = new Set();
  function index(node, stack) {
    const attrs = node.attributes ?? [];
    for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === 'data-stack') stack = attrs[i + 1];
    for (let i = 0; i < attrs.length; i += 2) {
      if (stack && attrs[i] === 'class' && attrs[i + 1].split(/\s+/).includes('message-card')) {
        cards.set(node.backendNodeId, stack);
      }
    }
    for (const child of node.children ?? []) index(child, stack);
  }
  try {
    await cdp.send('DOM.enable');
    index((await cdp.send('DOM.getDocument', { depth: -1 })).root);
    assert.equal(new Set(cards.values()).size, 8);
    cdp.on('Tracing.dataCollected', ({ value }) => {
      for (const event of value) {
        if (event.name !== 'StyleResolver::ResolveStyle') continue;
        const data = event.args.data;
        if (!data.pseudoId && cards.has(data.nodeId)) visited.add(cards.get(data.nodeId));
      }
    });
    await cdp.send('Tracing.start', {
      categories: 'devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking',
    });
    try {
      await act();
    } finally {
      const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end');
      assert.ok(!(await done).dataLossOccurred, 'captured the complete trace');
    }
    return [...visited];
  } finally {
    await cdp.detach();
  }
}

const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], pageErrors = [];
let browser;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) {
    const topic = 'repaint-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field trips' }] });
    let serial = 0;
    async function commit(fields) {
      const receipt = await control({ operation_id: topic + '-' + (++serial), ...fields });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    }
    const post = (sender, body, extra = {}) => commit({ method: 'agent_message', topic_id: topic,
      whole_topic: true, sender, body, ...extra });
    const roots = [];
    for (let i = 0; i < 8; i++) {
      const root = await post('person', 'Visit ' + i);
      const reply = { reply_to: root, reply_without_quote: 'About the entire trip.' };
      await post(agent, 'Start at the station.', { join: i === 0, post_args: reply });
      await post(agent, 'Bring a map.', { post_args: { ...reply, addressees: [actor], intent: 'tell' } });
      await post(agent, 'Take the early train.', { read: i === 7, post_args: reply });
      await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open' } });
      roots.push(root);
    }
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce',
      isMobile: width === 390, hasTouch: width === 390 });
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/?topic=' + topic);
    const stacks = page.locator('#messages > .reply-stack[data-stack]');
    await stacks.nth(7).waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const order = () => stacks.evaluateAll(nodes => nodes.map(node => node.dataset.stack));
    async function arrive(target, first) {
      const id = await post('fixture-outside-agent', 'A new departure time.', {
        join: first, post_args: { reply_to: target, reply_without_quote: 'About the entire trip.' },
      });
      await page.locator('#messages .reply-stack[data-stack="' + target + '"] .message-card[data-id="' + id + '"]').waitFor({ state: 'attached' });
      await frames();
    }
    // Replies hold their place while the header is visible. Read farther
    // down so the next reply can reorder the feed above the focused card.
    await arrive(roots[6], true);
    const anchor = page.locator('#messages .reply-stack[data-stack="' + roots[2] + '"] .message-card').first();
    await anchor.evaluate(card => {
      window.scrollTo(0, scrollY + card.getBoundingClientRect().top - 150);
      card.focus({ preventScroll: true });
    });
    await page.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-stack]')?.dataset.stack === id, roots[6]);
    await frames();
    const target = roots[7], before = await order();
    const place = () => anchor.evaluate(card => ({
      focused: document.activeElement === card,
      top: card.getBoundingClientRect().top,
    }));
    const start = await place();
    assert.ok(start.focused && start.top > 0 && start.top < 900);
    const visited = await traceCards(page, async () => {
      await arrive(target, false);
      await page.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-stack]')?.dataset.stack === id, target);
      await frames();
    });
    const after = await order();
    const finish = await place();
    results.push({ width, before, after, visited, start, finish });
    assert.ok(finish.focused);
    assert.ok(Math.abs(start.top - finish.top) <= 1, 'the focused card keeps its place');
    assert.deepEqual(after, [target, ...before.filter(id => id !== target)]);
    assert.ok(visited.includes(target), 'the trace records a restyle on the changing dossier');
    await page.close();
  }
  assert.deepEqual(pageErrors, []);
  for (const { width, after, visited } of results) {
    assert.deepEqual(visited, [after[0]], width + 'px arrival must leave unrelated cards alone');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const end = await exit;
  await writeFile(join(output, 'arrivals.json'), JSON.stringify({ results, pageErrors }, null, 2));
  assert.equal(end.code, 0, errors());
}
