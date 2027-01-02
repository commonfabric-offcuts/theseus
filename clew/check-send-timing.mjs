// Use the real writer, server, committed receipt and private report on an isolated board.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url)), ...only] = process.argv.slice(2);
const { AIM_PLAYWRIGHT_CORE, AIM_CHROME } = process.env;
assert(fixture && scratch && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
function instrument(scenario) {
  const fetch = window.fetch.bind(window);
  const events = window.trial = { rows: [], sent: [], answers: [] };
  addEventListener('keydown', event => {
    if (event.metaKey && event.key === 'Enter') events.pressed ??= Date.now();
  }, true);
  // Shorten only the recorder's deferred upload in this isolated fixture.
  const later = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => later(fn,
    ms === 10000 && String(fn).includes('flushTimer') ? 200 : ms, ...args);
  window.fetch = async (url, options) => {
    const path = new URL(url.url || url, location.href).pathname;
    if (!['/api/command', '/api/view'].includes(path)) return fetch(url, options);
    const { kind, name, args, instance_id, operation_id } = JSON.parse(options.body);
    if (name === 'source' && events.pressed && scenario === 'answer-source-refused') {
      return Response.json({ error: { code: 'MISSED_TEST_READ' } });
    }
    if (kind === 'submission.prepare') events.prepared = Date.now();
    if (name === 'workspace_members' && events.hold && !events.held) {
      events.held = true;
      await new Promise(resolve => { window.release = resolve; });
    }
    if (kind === 'submission.prepare' && scenario === 'reject') {
      return Response.json({ instance_id, operation_id, kind, status: 'rejected', recorded: true,
        error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } });
    }
    if (events.sent.length && name === 'topic_opening' &&
        new Headers(options.headers).get('x-aim-read-class') !== 'background' && !events.read) {
      events.read = true;
      if (scenario === 'refuse') return Response.json({ error: { code: 'MISSED_TEST_READ' } },
        { headers: { 'Server-Timing': 'aim_admission;dur=11, aim_store;dur=7' } });
      if (scenario === 'leave' || scenario === 'answer-visible') await new Promise(resolve => { window.release = resolve; });
    }
    if (scenario === 'stalled' && kind === 'performance.record' &&
        args.records.some(row => row.kind === 'send') && !events.hung) {
      events.hung = true;
      await new Promise(resolve => { window.release = resolve; });
    }
    const response = await fetch(url, options);
    if (kind === 'message.send') events.sent.push((await response.clone().json()).result.message_id);
    if (kind === 'performance.record' && args.records.some(row => row.kind === 'send')) {
      events.rows.push(...args.records.filter(row => row.kind === 'send'));
      events.answers.push((await response.clone().json()).status);
    }
    return response;
  };
}

async function exercise(page, { origin, harbor, ask, own }, scenario) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(7000);
  await page.addInitScript(instrument, scenario);
  const answer = scenario.startsWith('answer'), mention = ['mention', 'edit'].includes(scenario);
  const orchard = mention || answer && scenario !== 'answer-away';
  await page.goto(origin + '/clew/?topic=' + (orchard ? 'orchard&message=' + (own ?? ask) : 'harbor&message=' + harbor));
  let field = page.locator('#reply[data-journal=ready] textarea');
  await field.waitFor();
  if (answer) {
    await page.waitForFunction(() => document.querySelector('#for-you-waiting').textContent.trim() === '3');
    await page.locator('#for-you').click();
    const row = page.locator('#for-you-dialog article[data-message="' + ask + '"]');
    await row.getByRole('button', { name: 'Answer in your own words' }).click();
    field = row.getByRole('textbox', { name: 'Write a reply' });
  } else if (scenario === 'thread') {
    await page.getByRole('button', { name: 'New thread', exact: true }).click();
    field = page.getByRole('textbox', { name: 'Write a new thread' });
  }
  const words = 'Private timetable for the island crossing';
  if (scenario === 'covered') {
    await page.evaluate(words => {
      const watch = new MutationObserver(() => {
        if (!document.querySelector('#messages').textContent.includes(words)) return;
        watch.disconnect();
        // Cover the sent message after the DOM update but before paint.
        requestAnimationFrame(() => {
          const shade = document.createElement('dialog');
          document.body.append(shade);
          shade.showModal();
          trial.covered = true;
        });
      });
      watch.observe(document.querySelector('#messages'), { childList: true, subtree: true });
    }, words);
  }
  if (mention) {
    await field.fill('@br');
    await page.getByRole('option').filter({ hasText: /briar/i }).first().waitFor();
    await page.evaluate(() => { trial.hold = true; });
    await field.press('Enter');
    await page.waitForFunction(() => trial.held);
    await page.keyboard.insertText(words);
    // Keep the first 300 ms of the slow lookup outside the measured press.
    await page.evaluate(() => new Promise(done => setTimeout(done, 300)));
    await field.press('Meta+Enter');
    if (scenario === 'edit') await page.keyboard.insertText('?');
    else await field.press('Meta+Enter'); // A second press during the check must not start another send.
    if (scenario === 'edit') await page.waitForFunction(() => trial.answers.length);
    await page.evaluate(async () => {
      await new Promise(done => setTimeout(done, 170));
      trial.released = Date.now();
      window.release();
    });
  } else if (scenario === 'picture') {
    await field.click();
    const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
    await page.locator('#reply input[type=file]').setInputFiles({
      name: 'private-river.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    });
    await page.locator('.reply-picture').filter({ hasText: 'private-river.png · Ready' }).waitFor();
    assert.equal(await field.inputValue(), '');
    await field.press('Meta+Enter');
  } else {
    await field.fill(words);
    await field.press('Meta+Enter');
  }
  if (scenario === 'leave') {
    await page.waitForFunction(() => window.release !== undefined);
    await page.locator('#outline a[data-topic-id=orchard]').click();
    await page.locator('#clew[data-topic=orchard]').waitFor();
    await page.evaluate(() => release());
  }
  if (scenario === 'answer-visible') {
    await page.waitForFunction(() => window.release !== undefined);
    await page.locator('#for-you-dialog .for-you-close').click();
    await page.evaluate(() => release());
  }
  if (scenario === 'stalled') {
    await page.waitForFunction(() => trial.hung);
    await field.fill(words + ' again');
    await field.press('Meta+Enter');
    await page.locator('#messages .message-card').filter({ hasText: words + ' again' }).waitFor();
    assert.equal(await page.evaluate(() => trial.sent.length), 2);
    await page.evaluate(() => release());
    await page.waitForFunction(() => trial.answers.length === 2);
    const { rows, answers } = await page.evaluate(() => trial);
    assert.deepEqual(answers, ['committed', 'committed']);
    assert.equal(new Set(rows.map(row => row.id)).size, 2);
    assert(rows.every(row => row.outcome === 'complete'));
    assert.deepEqual(errors, []);
    return { completed: rows.length };
  }
  const success = ['mention', 'reply', 'picture', 'thread', 'answer-visible'].includes(scenario);
  if (success && scenario !== 'picture') await page.locator('#messages .message-card').filter({ hasText: words }).waitFor();
  await page.waitForFunction(() => trial.answers.length, null, { timeout: 15500 });
  const { rows, sent, answers, read, pressed, released, prepared } = await page.evaluate(() => trial);
  const build = await page.evaluate(() => document.querySelector('script[src$="/app.mjs"]').src.split('/b/')[1].split('/')[0]);
  assert.deepEqual(errors, []);
  assert.deepEqual(answers, ['committed']);
  assert.equal(rows.length, 1);
  const [row] = rows;
  const dispatch = call => row.phases.find(p => p.name === 'fetch_dispatch' && p.call === call);
  const phase = (name, request) => row.phases.find(p => p.name === name && (!request || p.request === request));
  assert.equal(row.build, build);
  assert.equal(row.submission, null);
  assert.deepEqual(row.operations, []);
  assert(row.phases.every(p => !p.operation));
  if (scenario === 'picture') {
    const bubble = page.locator('#messages .message-card[data-id="' + sent[0] + '"] .message-words');
    await bubble.locator('.message-picture img').evaluate(img => img.decode());
    assert(await bubble.isVisible());
  }
  assert(![words, 'private-river.png', ...sent, own, ask, harbor].filter(Boolean).some(value => JSON.stringify(row).includes(value)));
  assert(phase('input'));
  if (mention) {
    assert(row.started_ms >= pressed && row.started_ms < released);
    assert(!JSON.stringify(row).toLowerCase().includes('briar'));
    if (scenario === 'edit') {
      assert.equal(prepared, undefined);
      assert(!sent.length && !dispatch('submission.prepare') && !phase('send_canonical_dom'));
      assert.equal(row.outcome, 'incomplete');
      assert.equal(row.failure, 'cancelled');
      assert((await field.inputValue()).endsWith('?'));
      return { outcome: row.outcome, failure: row.failure, ms: row.elapsed_ms };
    }
    assert(prepared >= released && dispatch('submission.prepare').at_ms >= 150);
  }
  if (answer) assert(dispatch('source'));
  if (scenario === 'answer-source-refused') {
    assert.equal(prepared, undefined);
    assert(!sent.length && !phase('send_canonical_dom') && !dispatch('submission.prepare'));
    assert.equal(row.outcome, 'failed');
    assert.equal(row.counts.requests, 1);
    return { outcome: row.outcome, failure: row.failure };
  }
  assert(dispatch('submission.prepare'));
  assert.equal(sent.length, scenario === 'reject' ? 0 : 1);
  if (scenario === 'answer-away') {
    assert(read && dispatch('message.send') && !dispatch('topic_opening'));
    assert.equal(row.outcome, 'incomplete');
  } else if (sent.length) {
    const command = dispatch('message.send'), opening = dispatch('topic_opening');
    assert(read && command && opening && command.request !== opening.request);
    assert(phase('response_decoded', command.request).at_ms <= opening.at_ms);
    if (scenario !== 'leave') {
      assert(phase('server_admission', opening.request));
      assert(phase('server_store', opening.request));
    }
    if (scenario === 'refuse') {
      assert.equal(phase('server_store', opening.request).duration_ms, 7);
      assert.equal(row.failure, 'refused');
    }
  }
  if (scenario === 'covered') assert(await page.evaluate(() => trial.covered));
  assert.equal(!!phase('send_canonical_dom'), success);
  if (success) {
    assert.equal(row.outcome, 'complete');
    assert(phase('send_canonical_dom').at_ms >= dispatch('topic_opening').at_ms);
    assert(phase('frame2', 'send_canonical_dom'));
  } else assert(['failed', 'incomplete'].includes(row.outcome));
  return { outcome: row.outcome, failure: row.failure, ms: row.elapsed_ms, phases: row.phases.length };
}

const cases = ['reply', 'picture', 'covered', 'stalled', 'thread', 'answer', 'answer-visible', 'answer-away', 'answer-source-refused', 'reject', 'refuse', 'leave'];
const picker = ['mention', 'edit'];
assert(only.every(name => cases.includes(name) || picker.includes(name)));

async function exerciseGroup(browser, group) {
  const selected = group.filter(name => !only.length || only.includes(name));
  if (!selected.length) return;
  const script = group === picker ? 'check-mentions.py' : 'check-for-you.py';
  const args = group === picker ? [fixture, checkout, scratch] : [fixture, scratch, '--checkout', checkout];
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL(script, import.meta.url)), ...args],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  try {
    for (const [index, scenario] of selected.entries()) {
      if (index) host.stdin.write('fresh\n');
      const info = JSON.parse((await lines.next()).value);
      assert.match(info.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.match(info.instance, /^synthetic-/);
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        console.log(browser.browserType().name(), scenario, await exercise(page, info, scenario));
      } catch (error) {
        console.error(browser.browserType().name(), scenario, error.stack, await page.evaluate(() => JSON.stringify(trial)));
        process.exitCode = 1;
      } finally { await page.close(); }
    }
  } finally {
    host.stdin.end();
    assert.deepEqual(await exit, [0, null]);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    await exerciseGroup(browser, picker);
    await exerciseGroup(browser, cases);
  } finally { await browser.close(); }
}
