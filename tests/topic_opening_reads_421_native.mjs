// Request-list comparison using the isolated topic-opening fixture from item 385.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const engine = process.env.AIM_BROWSER ?? 'chromium';
const { AIM_PLAYWRIGHT_CORE: playwright, AIM_CHROME_FOR_TESTING: chrome,
  AIM_WEBKIT: webkit, AIM_TOPIC_OPENING_SEED: production } = process.env;
const output = process.argv[2];
const shape = process.argv[3] ?? 'both';
const delays = process.argv[4] ? [Number(process.argv[4])] : [0, 25, 50];
const settledWindow = 4_000;
assert.ok(output && playwright && ['chromium', 'webkit'].includes(engine));
assert.ok(shape === 'busy' || production, 'Supply the production-shaped disposable seed.');
assert.ok(delays.every(delay => [0, 25, 50].includes(delay)));
const api = await import(pathToFileURL(resolve(playwright, 'index.mjs')));
const executablePath = engine === 'chromium' ? chrome : webkit;
const browser = await api[engine].launch({ executablePath });
const evidence = {
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, version: browser.version(), observation_ms: settledWindow, cases: [],
};

function sortedObject(value) {
  if (Array.isArray(value)) return value.map(sortedObject);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, sortedObject(value[key])]));
  return value;
}

function listReads(requests) {
  const counts = new Map();
  for (const row of requests.filter(row => row.path === '/api/view' || row.path === '/api/bootstrap')) {
    const key = JSON.stringify([row.name ?? row.path, sortedObject(row.args ?? {})]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ request: JSON.parse(key), count }));
}

async function trace(useProduction, delay) {
  const env = { ...process.env, PYTHONPATH: process.cwd() };
  if (!useProduction) delete env.AIM_TOPIC_OPENING_SEED;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py',
    '--measure-topics', '--trace-topic-reads'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(fixture, 'exit');
  const replies = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
  const receive = async () => {
    const { done, value } = await replies.next();
    assert.equal(done, false, 'The isolated fixture is running.');
    const reply = JSON.parse(value);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    return reply;
  };
  const control = async (operation, facts) => {
    fixture.stdin.write(JSON.stringify({ operation, ...facts }) + '\n');
    return (await receive()).value;
  };
  let context;
  try {
    const { origin, viewer, topics } = await receive();
    const topic = topics[useProduction ? 'target' : 'Busy fixture topic'];
    assert.equal(topic.messages, useProduction ? 6235 : 240);
    context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 850 } });
    const cookie = await control('return_session', { person: viewer });
    await context.addCookies([{ url: origin, name: '__Host-theseus-session', value: cookie,
      secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    if (process.env.AIM_TOPIC_OPENING_CALLERS)
      await page.addInitScript(() => { globalThis.topicViewCallers = []; });
    const requests = new Map(), decoding = [], commits = [];
    const started = performance.now();
    let phase = 'opening';
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== origin || !url.pathname.startsWith('/api/')) return;
      const payload = request.method() === 'POST' ? request.postDataJSON() : null;
      requests.set(request, {
        at_ms: Math.round(performance.now() - started), phase, path: url.pathname,
        name: payload?.name ?? payload?.kind, args: payload?.args, target: payload?.target,
      });
    });
    page.on('response', response => {
      const row = requests.get(response.request());
      if (!row) return;
      row.status = response.status();
      row.done_ms = Math.round(performance.now() - started);
      if (!response.headers()['content-type']?.includes('application/json')) return;
      decoding.push(response.json().then(body => {
        row.refusal = body?.error?.code ?? null;
        if (row.name === 'changes') row.change_kinds = body.items?.map(item => item.resource_kind) ?? [];
        if (row.name === 'topic.read_through') row.receipt = {
          status: body.status, commit: body.commit_seq, result: body.result, affected: body.affected,
        };
      }, () => { row.responseUnreadable = true; }));
    });
    page.on('requestfailed', request => {
      const row = requests.get(request);
      if (row) row.failed = request.failure()?.errorText;
    });
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      try {
        const event = JSON.parse(payload);
        if (typeof event.seq === 'number') commits.push({
          seq: event.seq, browser_versions: event.browser_versions, at_ms: Math.round(performance.now() - started),
        });
      } catch { /* No timing claim for an unreadable frame. */ }
    }));
    if (delay) await page.route('**/api/**', async route => {
      await pause(delay);
      await route.continue();
    });

    await page.goto(origin + '/?topic=' + topic.id, { waitUntil: 'commit' });
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#messages .message-card').first().waitFor();
    await pause(settledWindow);
    await Promise.all(decoding);
    const callers = process.env.AIM_TOPIC_OPENING_CALLERS
      ? await page.evaluate(() => globalThis.topicViewCallers) : undefined;
    // The second phase proves an independent writer still reaches the open
    // page. Compare its requests separately from the initial opening.
    phase = 'external';
    const text = 'Independent writer after the request trace';
    const posted = await control('trace_post', {
      topic: topic.id, id: 'external', body: text,
      reason: 'A new subject from another person in the isolated fixture.',
    });
    assert.equal(posted.status, 'committed', JSON.stringify(posted.error));
    await page.locator('.open-dossier-title').filter({ hasText: text }).first().waitFor({ state: 'attached' });
    await pause(700);
    await Promise.all(decoding);

    phase = 'reply';
    const refreshed = page.waitForResponse(async response => {
      if (!response.ok() || !response.url().endsWith('/api/view') || response.request().method() !== 'POST') return false;
      const request = response.request().postDataJSON();
      if (request?.name !== 'topic_open_dossiers' || request.args.topic_id !== topic.id) return false;
      const answer = await response.json();
      return answer.items.some(row => row.root_id === posted.result.message_id && row.unread >= 2);
    });
    const replied = await control('trace_post', { topic: topic.id, id: 'reply', parent: posted.result.message_id,
      body: 'A reply in the independent writer’s dossier' });
    assert.equal(replied.status, 'committed', JSON.stringify(replied.error));
    await refreshed;
    await pause(700);
    await Promise.all(decoding);
    const rows = [...requests.values()];
    const opening = rows.filter(row => row.phase === 'opening');
    const reads = listReads(opening);
    const readThrough = opening.filter(row => row.name === 'topic.read_through');
    assert.ok(readThrough.some(row => row.receipt?.status === 'committed' && row.receipt.result.acknowledged > 0),
      'Opening actually settles a pending delivery.');
    return {
      messages: topic.messages, delay_ms: delay, commits, opening, reads, external: rows.filter(row => row.phase === 'external'),
      reply: rows.filter(row => row.phase === 'reply'),
      opening_requests: opening.length, distinct_read_requests: reads.length,
      duplicate_reads: reads.reduce((sum, item) => sum + item.count - 1, 0), callers,
    };
  } finally {
    await context?.close();
    fixture.stdin.end();
    const [code] = await exit;
    assert.equal(code, 0, 'The disposable listeners closed.');
  }
}

try {
  for (const delay of delays) for (const useProduction of [false, true]) {
    if ((shape === 'busy' && useProduction) || (shape === 'today' && !useProduction)) continue;
    const proved = await trace(useProduction, delay);
    evidence.cases.push(proved);
    console.log(`${engine} ${proved.messages} messages at ${delay} ms: ${proved.opening_requests} API requests, ${proved.duplicate_reads} duplicate reads`);
    await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
  }
} finally {
  await browser.close();
}

