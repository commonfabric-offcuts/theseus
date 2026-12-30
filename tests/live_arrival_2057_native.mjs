// Run from the checkout with AIM_CHROME and AIM_PLAYWRIGHT_CORE.
// Track style resolutions in each dossier, including descendants of cards.
// A sibling selector ending in a bare tag (even on a different surface)
// can spare the card itself and still visit every button when a section moves.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const dossierCount = 40;

async function traceDossiers(page, act) {
  const cdp = await page.context().newCDPSession(page);
  const owners = new Map(), visited = new Set();
  function index(node, stack) {
    const attrs = node.attributes ?? [];
    for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === 'data-stack') stack = attrs[i + 1];
    if (stack && node.nodeType === 1) owners.set(node.backendNodeId, stack);
    for (const child of node.children ?? []) index(child, stack);
  }
  try {
    await cdp.send('DOM.enable');
    index((await cdp.send('DOM.getDocument', { depth: -1 })).root);
    assert.equal(new Set(owners.values()).size, dossierCount);
    cdp.on('Tracing.dataCollected', ({ value }) => {
      for (const event of value) {
        if (event.name !== 'StyleResolver::ResolveStyle') continue;
        visited.add(event.args.data.nodeId);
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
    // Include elements inserted or replaced during the arrival as well.
    index((await cdp.send('DOM.getDocument', { depth: -1 })).root);
    return [...new Set([...visited].map(id => owners.get(id)).filter(Boolean))];
  } finally {
    await cdp.detach();
  }
}

// Exercise the other owner of the Feed's right edge after the trace has
// stopped. A draft is opened on Knowledge and stays open back on the Feed.
async function checkDraftSplit(page) {
  const rail = page.locator('#things');
  const layout = page.locator('.workspace-layout');
  async function checkSurface(docked) {
    assert.equal(await rail.isVisible(), !docked, 'the draft replaces the rail only while docked');
    // At 1279px the rail is visible even if a stale dock flag still hides
    // the background joining it to the Feed. Check the painted rule too.
    const joined = await layout.evaluate(node => getComputedStyle(node, '::before').content !== 'none');
    assert.equal(joined, !docked, 'the Feed joins the rail whenever the draft leaves the split');
  }
  await rail.waitFor();
  await checkSurface(false);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.locator('#topic-knowledge .knowledge-add').click();
  await page.getByRole('menuitem', { name: 'New page', exact: true }).click();
  const draft = page.locator('.notebook-draft-sheet[open]');
  await draft.getByRole('textbox', { name: 'Page title' }).waitFor();
  await page.getByRole('tab', { name: /^Feed/ }).click();
  await page.locator('body:not([data-topic-knowledge])').waitFor({ state: 'attached' });
  for (const width of [1280, 1279, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const docked = width === 1280;
    await page.locator('.notebook-draft-sheet[open]' + (docked ? '.notebook-docked' : ':modal')).waitFor();
    await checkSurface(docked);
  }
  await draft.getByRole('button', { name: 'Close, keeping your writing' }).click();
  await draft.waitFor({ state: 'detached' });
  await checkSurface(false);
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
    for (let i = 0; i < dossierCount; i++) {
      const root = await post('person', 'Visit ' + i);
      const reply = { reply_to: root, reply_without_quote: 'About the entire trip.' };
      await post(agent, 'Start at the station.', { join: i === 0, post_args: reply });
      await post(agent, 'Bring a map.', { post_args: { ...reply, addressees: [actor], intent: 'tell' } });
      await post(agent, 'Take the early train.', { read: i === dossierCount - 1, post_args: reply });
      await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open' } });
      roots.push(root);
    }
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce',
      isMobile: width === 390, hasTouch: width === 390 });
    page.on('pageerror', error => pageErrors.push(error.message));
    if (width === 1280) await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const stacks = page.locator('#messages > .reply-stack[data-stack]');
    await stacks.first().waitFor({ state: 'attached' });
    // The first page alone does not reproduce the broad style invalidation.
    const earlier = page.getByRole('button', { name: 'Show earlier dossiers', exact: true });
    for (let shown = await stacks.count(); shown < dossierCount; shown = await stacks.count()) {
      await earlier.click();
      await stacks.nth(shown).waitFor({ state: 'attached' });
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await frames();
    const cards = stacks.locator('.message-card[data-id]');
    assert.equal(await cards.evaluateAll(nodes => nodes.filter(card => card.getClientRects().length).length), 3 * dossierCount);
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
    const first = roots.at(-2), target = roots.at(-1);
    await arrive(first, true);
    const anchor = page.locator('#messages .reply-stack[data-stack="' + roots[10] + '"] .message-card').first();
    await anchor.evaluate(card => {
      window.scrollTo(0, scrollY + card.getBoundingClientRect().top - 150);
      card.focus({ preventScroll: true });
    });
    await page.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-stack]')?.dataset.stack === id, first);
    await frames();
    const before = await order();
    const place = () => anchor.evaluate(card => ({
      focused: document.activeElement === card,
      top: card.getBoundingClientRect().top,
    }));
    const start = await place();
    assert.ok(start.focused && start.top > 0 && start.top < 900);
    const visited = await traceDossiers(page, async () => {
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
    if (width === 1280) await checkDraftSplit(page);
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
