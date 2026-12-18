// Real acts, including the frames *after* the first visual response. The
// number of unrelated dossiers written to is deterministic. Report time
// separately so that a busy host cannot pass or fail functional checks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', mode = 'build'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'live-cover-1350';
  let serial = 0;
  async function commit(request) {
    const receipt = await control({ ...request, operation_id: 'refresh-' + ++serial });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  }
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station register', participants: [agent] }] });
  const post = (body, root) => commit({ method: 'agent_message', topic_id: topic, sender: agent,
    body, source: 'topic', addressees: [actor], intent: 'tell',
    ...(root ? { reply_to: root, reply_without_quote: 'A reply in this register.' }
      : { divergence_reason: 'A separate register dossier.' }) });
  const change = (id, stands) => commit({ method: 'stack_act', kind: 'stack.cover', sender: agent,
    message_id: id, args: stands === null ? { stands } : { nature: 'Tracking', waiting: [], stands } });
  const roots = [];
  let reply;
  for (let n = 1; n <= 60; n++) {
    const { message_id: id } = await post('Station ' + n + ' report.');
    roots.push(id);
    reply = (await post('The signed register is ready at station ' + n + '.', id)).message_id;
    if (n < 60) await change(id, 'Register number ' + n + '. The totals match the tally.');
  }
  const root = roots.at(-1);
  const words = number => 'Station totals.\n\n## Register entries\n\nEntry ' + number + '. Check the evening count against the signed register.';
  await change(root, words(1));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  page.on('pageerror', error => failures.push(error.message));
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const list = page.locator('#messages > .reply-stack:visible');
  const drawn = () => list.evaluateAll((rows, ids) => new Set(rows.map(row => row.dataset.stack).filter(id => ids.includes(id))).size, roots);
  const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
  const cover = stack.locator(':scope > .dossier-cover');
  await cover.getByText('Register entries', { exact: true }).waitFor();
  const replyCard = stack.locator('.message-card[data-id="' + reply + '"]:visible');
  if (!await replyCard.count()) await stack.locator(':scope > .stack-toggle').click();
  await replyCard.waitFor();
  await page.mouse.move(321, 376);
  for (let n = 0; n < 20 && await drawn() < 60; n++) {
    await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(140);
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(550);
  }
  await page.mouse.move(4, 5);
  await page.evaluate(async () => { document.activeElement.blur(); await document.fonts.ready; });
  for (const kind of ['clear', 'edit']) for (let i = 0; i < 6; i++) {
    if (results.length) await change(root, words(1));
    await cover.getByText('Entry 1.', { exact: false }).waitFor();
    const y = i % 2 * 40;
    await page.evaluate(top => scrollTo({ top, behavior: 'instant' }), y);
    await page.waitForTimeout(600);
    assert.equal(await drawn(), 60);
    assert.equal(await page.evaluate(() => scrollY), y);
    await stack.evaluate((section, { root, kind }) => {
      const sheet = () => section.querySelector(':scope > .dossier-cover');
      const previous = sheet(), siblingWrites = new Set();
      const card = section.querySelector('.message-card[data-id="' + root + '"]');
      const top = () => card.getBoundingClientRect().top;
      const before = top(), started = performance.now(), samples = [{ ms: 0, top: before }];
      let changed, initial;
      const observer = new MutationObserver(records => {
        for (const record of records) {
          const node = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
          const id = node?.closest?.('.reply-stack')?.dataset.stack;
          if (id && id !== root) siblingWrites.add(id);
        }
        if (changed === undefined && (kind === 'edit' ? sheet()?.textContent.includes('Entry 2.') : !sheet())) {
          changed = performance.now();
          initial = top();
        }
      });
      observer.observe(document.querySelector('#messages'), { childList: true, attributes: true, characterData: true, subtree: true });
      window.measurement = new Promise((resolve, reject) => {
        function frame() {
          const now = performance.now();
          samples.push({ ms: now - started, top: top() });
          if (now - started > 12000) { observer.disconnect(); reject(Error('No cover update')); return; }
          if (changed === undefined || now - changed < 1400) { requestAnimationFrame(frame); return; }
          observer.disconnect();
          const gap = Math.max(...samples.slice(1).map((sample, i) => sample.ms - samples[i].ms));
          resolve({ before, initial, gap, siblings: siblingWrites.size, same: previous === sheet(), samples });
        }
        requestAnimationFrame(frame);
      });
    }, { root, kind });
    await change(root, kind === 'clear' ? null : words(2));
    const row = await page.evaluate(() => window.measurement);
    results.push({ kind, y, ...row });
    console.log(kind, y, 'gap', row.gap.toFixed(1), 'sibling writes', row.siblings);
    assert.equal(await drawn(), 60);
    if (mode !== 'control') {
      if (row.siblings || Math.abs(row.initial - row.before) > .51) failures.push(kind + ' ' + i);
      if (kind === 'clear' && (row.before - row.samples.at(-1).top < 150 ||
          row.samples.some((frame, n) => n && frame.top > row.samples[n - 1].top + .51))) failures.push('clear jumped ' + i);
      if (kind === 'edit' && (!row.same || row.samples.some(frame => Math.abs(frame.top - row.before) > .51))) failures.push('edit moved ' + i);
    }
  }
  assert.deepEqual(failures, []);
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, version: browser?.version(), results, failures }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
