// Run with Chrome for Testing. Arguments: fresh evidence directory, pre-Conversation
// checkout, Conversation checkout. The quick fixtures never supply gate readings.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sampleWindowSpeed } from '../tools/release_speed_probe.mjs';
import { bounded } from './native-calls.mjs';

const [out, control, conversation] = process.argv.slice(2);
assert.ok(out && control && conversation);
const script = fileURLToPath(new URL('../tools/release_speed_fixture.py', import.meta.url));
const bare = '/?workspace=w';
const legacy = bare + '&legacy=1';

async function checkBareLink(browser, server) {
  const page = await browser.newPage();
  try {
    const workspace = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.name === 'workspace');
    await page.goto(server.origin + bare);
    const id = (await (await workspace).json()).workspace.conversation_id;
    assert.ok(id);
    await page.waitForURL(url => url.search === '?topic=' + id);
    await page.locator('body[data-ready=true] #outcome-menu').waitFor();
    assert.equal(await page.locator('#outcome-page').isVisible(), false);
    console.log('Bare link opened Conversation', id);
  } finally { await page.close(); }
}

async function checkGrid(browser, server, expected, breakGrid = false) {
  const requests = [];
  let removed = false;
  const observed = {
    async newContext(options) {
      const context = await browser.newContext(options);
      context.on('request', request => {
        if (request.isNavigationRequest()) requests.push(request.url());
      });
      if (breakGrid) {
        context.on('console', message => { if (message.text() === 'removed grid cards') removed = true; });
        await context.addInitScript(() => {
          if (!location.search.includes('workspace=w')) return;
          new MutationObserver(() => {
            const cards = document.querySelectorAll('.outcome-topic-cards a.outcome-topic-card');
            if (cards.length) console.log('removed grid cards');
            for (const card of cards) card.remove();
          }).observe(document, { childList: true, subtree: true });
        });
      }
      return context;
    },
  };
  const sample = sampleWindowSpeed(observed, server);
  if (breakGrid) {
    await assert.rejects(sample, error => {
      assert.match(error.message, /Opening was incomplete: /);
      const { outcome, endpoint } = JSON.parse(error.message.split('Opening was incomplete: ')[1]);
      assert.equal(outcome, true);
      assert.equal(endpoint.outcomeCards, 0);
      assert.equal(endpoint.firstCard, null);
      assert.equal(endpoint.topicReadyAttr, 'true');
      return true;
    });
    assert.ok(removed, 'the mutation removed real grid cards');
  } else {
    const { outcome } = await sample;
    for (const key of ['firstCard', 'ready', 'cardsAttached', 'navigationShown', 'titlePainted'])
      assert.ok(Number.isFinite(outcome[key]), key);
    assert.ok(outcome.reads.length);
  }
  const topic = server.origin + '/?topic=' + server.target_topic;
  assert.deepEqual(requests, [topic, topic, server.origin + expected]);
  console.log(expected, breakGrid ? 'refused missing grid without retry' : 'measured grid');
}

async function checkTree(browser, checkout, name, expected) {
  const child = spawn('/usr/bin/python3', ['-B', script, checkout, join(out, name), '--routine', '--quick'],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const stopped = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function read() {
    const line = await bounded(lines.next(), 'speed fixture');
    assert.ok(!line.done, 'fixture closed before answering');
    return JSON.parse(line.value);
  }
  try {
    const server = await read();
    server.commitWindowEdit = () => { child.stdin.write('window commit\n'); return read(); };
    await checkGrid(browser, server, expected);
    if (expected === legacy) {
      await checkBareLink(browser, server);
      await checkGrid(browser, server, expected, true);
      await checkGrid(browser, server, expected);
    }
  } finally {
    child.stdin.end();
    assert.deepEqual(await bounded(stopped, 'fixture close'), [0, null]);
  }
}

await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
try {
  await checkTree(browser, control, 'control', bare);
  await checkTree(browser, conversation, 'conversation', legacy);
} finally { await browser.close(); }
