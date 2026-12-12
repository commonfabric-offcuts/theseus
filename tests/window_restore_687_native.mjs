import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { instrument } from '../tools/release_speed_probe.mjs';

const [destination, base, head, mode] = process.argv.slice(2);
const quick = mode === 'quick';
const fixtureScript = fileURLToPath(new URL('../tools/release_speed_fixture.py', import.meta.url));
const out = resolve(destination);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);

async function fixture(checkout, label) {
  const directory = join(out, `${label}-fixture`);
  const child = spawn('/usr/bin/python3', ['-B', fixtureScript, checkout, directory, '--routine',
    ...(quick ? ['--quick'] : [])]);
  child.stderr.pipe(process.stderr, { end: false });
  const stopped = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await Promise.race([once(lines, 'line'), stopped.then(([code]) => {
      throw Error(`The ${label} fixture exited ${code} before it opened.`);
    })]);
    const info = JSON.parse(line);
    const { messages } = JSON.parse(await readFile(join(directory, 'ledger.json'), 'utf8'));
    const topicMessages = messages.filter(row => row.topic_id === info.target_topic);
    const roots = topicMessages.filter(row => row.reply_to === null);
    assert.ok(roots.length >= 12);
    // A plain topic reopen can follow its oldest unread dossier before the
    // pop-outs start. Settle the fixture topic's deliveries so no sample
    // accidentally opens one of the saved roots through that other path.
    const headers = { Authorization: 'Bearer isolated-release-speed', 'Content-Type': 'application/json', Origin: info.origin };
    const bootstrap = await fetch(info.origin + '/api/bootstrap', { headers }).then(response => response.json());
    assert.equal(bootstrap.actor, info.actor);
    const { authority_id, authority_epoch } = bootstrap.authority;
    const mark = await fetch(info.origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id: info.instance, operation_id: 'restore-687-settle-fixture', kind: 'topic.read_through',
      target: { topic_id: info.target_topic }, args: { seq: Math.max(...topicMessages.map(row => row.seq)) },
      expected: { authority: { authority_id, authority_epoch } },
    }) }).then(response => response.json());
    assert.equal(mark.status, 'committed', JSON.stringify(mark));
    const layout = roots.slice(6, 9).map(({ id }, index) => ({
      id, dossier: id, x: 24 + index * 405, y: 84 + index * 72, width: 385, height: 340, folded: false,
    }));
    return { info, layout, async close() { child.stdin.end(); assert.deepEqual(await stopped, [0, null]); } };
  } catch (error) {
    child.stdin.end();
    await stopped;
    throw error;
  }
}

async function measure(browser, { info, layout }, variant) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(instrument, info);
    await context.addInitScript(({ instance, actor, topic, layout }) => {
      const saved = layout.map(record => ({ ...record, seen: Date.now() }));
      const storageKey = 'theseus-message-windows:' + JSON.stringify([instance, actor]);
      localStorage.setItem(storageKey, JSON.stringify({ [topic]: saved }));
      const observed = window.windowRestoreSample = { writingReady: null, restoreStart: null, restoredAt: null, opening: [] };
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (this === localStorage && key === storageKey && document.body?.dataset.ready === 'true')
          observed.restoreStart ??= performance.now();
        return getItem.call(this, key);
      };
      const opening = () => {
        if (document.body?.dataset.ready !== 'true' || document.querySelector('#messages')?.inert) return;
        observed.writingReady ??= performance.now();
        observed.opening = [...document.querySelectorAll('#messages [data-stack]')].map(node => node.dataset.stack);
        readyObserver.disconnect();
      };
      const readyObserver = new MutationObserver(opening);
      readyObserver.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ready', 'inert'] });
    }, { ...info, topic: info.target_topic, layout });
    const page = await context.newPage();
    await page.goto(info.origin + '/?topic=' + info.target_topic);
    await page.waitForFunction(ids => {
      const panel = id => document.querySelector(`.message-window[data-window-message="${CSS.escape(id)}"]`);
      return window.windowRestoreSample.writingReady !== null && ids.every(id => panel(id)?.querySelector('.message-card'));
    }, layout.map(record => record.id));
    const sample = await page.evaluate(({ ids, topic }) => {
      const state = window.windowRestoreSample;
      state.restoredAt = performance.now();
      const panels = [...document.querySelectorAll('.message-window[data-window-message]')].filter(node => ids.includes(node.dataset.windowMessage));
      const reads = window.speedTrace.reads.filter(row => row.name === 'topic_messages' && row.args.topic_id === topic &&
        (ids.includes(row.args.dossier_id) || row.args.message_ids?.some(id => ids.includes(id))));
      return { ...state,
        reads,
        throughWritingReady: window.speedTrace.reads.filter(row => row.started <= state.writingReady).length,
        throughRestored: window.speedTrace.reads.filter(row => row.started <= state.restoredAt).length,
        panels: panels.map(node => {
          const { x, y, width } = node.getBoundingClientRect();
          return { id: node.dataset.windowMessage, x, y, width, z: Number(node.style.zIndex) };
        }),
      };
    }, { ids: layout.map(record => record.id), topic: info.target_topic });
    assert.deepEqual(sample.panels.map(panel => panel.id), layout.map(record => record.id));
    for (const [i, panel] of sample.panels.entries()) {
      const saved = layout[i];
      assert.ok(!sample.opening.includes(saved.id), 'each restored dossier was outside the opening feed');
      for (const key of ['x', 'y', 'width']) assert.ok(Math.abs(panel[key] - saved[key]) <= 2, `${panel.id} saved ${key}`);
      if (i > 0) assert.ok(panel.z > sample.panels[i - 1].z, 'Windows keep the saved stacking order');
    }
    assert.ok(Number.isFinite(sample.restoreStart), 'the restore start was recorded');
    const attempts = sample.reads.filter(read =>
      read.started >= sample.restoreStart && read.args.exchange_layout && read.args.limit === 30);
    const history = layout.map(({ id }) => attempts.find(read => read.args.dossier_id === id && read.status === 200));
    assert.ok(history.every(read => Number.isFinite(read?.finished)),
      'each saved root needed a history read: ' + JSON.stringify(sample.reads));
    assert.equal(attempts.filter(read => read.status === 200).length, layout.length,
      'one successful history read per restored dossier');
    sample.history = history;
    sample.busyRetries = attempts.filter(read => read.status === 503).length;
    const firstFinish = Math.min(...history.map(read => read.finished));
    sample.overlap = history.every(read => read.started < firstFinish);
    await page.screenshot({ path: join(out, `${variant}.png`) });
    return sample;
  } finally { await context.close(); }
}

const fixtures = [], report = { quick, base: [], head: [] };
let browser;
try {
  fixtures.push(await fixture(base, 'base'));
  fixtures.push(await fixture(head, 'head'));
  assert.equal(fixtures[0].info.messages, fixtures[1].info.messages);
  report.messages = fixtures[0].info.messages;
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (let i = 0; i < (quick ? 1 : 3); i++) {
    for (const label of i % 2 ? ['head', 'base'] : ['base', 'head']) {
      report[label].push(await measure(browser, fixtures[label === 'base' ? 0 : 1], `${label}-${i + 1}`));
    }
  }
  assert.ok(report.base.every(sample => !sample.overlap), 'the serial control must fail the overlap check');
  assert.ok(report.head.every(sample => sample.overlap), 'all required candidate reads start before the first finishes');
  assert.ok(Math.max(...report.head.map(sample => sample.throughWritingReady)) <=
    Math.max(...report.base.map(sample => sample.throughWritingReady)), 'opening view maximum did not increase');
} finally {
  try { await browser?.close(); }
  finally {
    for (const result of await Promise.allSettled(fixtures.map(one => one.close()))) {
      if (result.status === 'rejected') process.exitCode = 1;
    }
    await writeFile(join(out, 'restore-comparison.json'), JSON.stringify(report, null, 2) + '\n');
  }
}
