import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, expectation = 'early', engine = 'chromium', scenario = 'catalogue'] = process.argv.slice(2);
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, expectation, scenario };
let browser, page;

function instrumentOpening({ scenario, delaySource }) {
  const reads = window.openingReads = [];
  const send = window.fetch.bind(window);
  let topicEditorHeld = false, sourceReads = 0;
  window.fetch = async (input, options) => {
    const payload = typeof options?.body === 'string' ? JSON.parse(options.body) : null;
    if (payload?.name || payload?.kind) {
      reads.push({ name: payload.name ?? payload.kind, args: payload.args, at: performance.now(),
        lane: options.headers?.['X-AIM-Read-Class'] ?? 'foreground' });
    }
    if (payload?.name === 'editor_state' && payload.args.source_ref.kind === 'topic' &&
        scenario !== 'catalogue' && !topicEditorHeld) {
      topicEditorHeld = true;
      window.linkShownBeforeTopicEditor = Boolean(document.querySelector('#reader[open] #source-body')?.textContent);
      window.discoveryHeldAt = performance.now();
      await new Promise(resolve => {
        window.releaseDraftDiscovery = () => {
          window.discoveryReleasedAt = performance.now();
          resolve();
        };
      });
      if (scenario === 'editor-refused') {
        return new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'The topic composer was refused.' } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } });
      }
    }
    if (payload?.name === 'source' && delaySource && ++sourceReads === 2) {
      await new Promise(resolve => { window.releaseLinkedSource = resolve; });
    }
    const response = await send(input, options);
    if (payload?.kind === 'performance.record' && payload.args.records.some(row => row.kind === 'topic_open')) {
      const receipt = await response.clone().json();
      window.openingReceipt = receipt.status;
    }
    return response;
  };
  if (scenario !== 'catalogue') return;
  const stages = new WeakSet();
  const index = IDBObjectStore.prototype.index;
  let held = false;
  IDBObjectStore.prototype.index = function (name) {
    if (!held && this.name === 'editors' && name === 'scopedActive') {
      held = true;
      stages.add(this.transaction);
    }
    return index.call(this, name);
  };
  const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
    ...complete,
    set(callback) {
      complete.set.call(this, event => {
        if (!stages.has(this)) return callback.call(this, event);
        window.discoveryHeldAt = performance.now();
        window.releaseDraftDiscovery = () => {
          window.discoveryReleasedAt = performance.now();
          callback.call(this, event);
        };
      });
    },
  });
}

try {
  const { origin, token, instance_id, actor } = await control({ method: 'ready' });
  const call = async (route, envelope) => {
    const response = await fetch(origin + '/api/' + route, {
      method: envelope ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      ...(envelope && { body: JSON.stringify(envelope) }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const { authority: { authority_id, authority_epoch } } = await call('bootstrap');
  const topic = 't-' + '1'.repeat(32);
  const other = 't-' + '2'.repeat(32);
  const openings = await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Cold link and saved writing' },
    { id: other, title: 'Waiting elsewhere' },
  ] });
  for (const opening of openings) assert.equal(opening.status, 'committed', JSON.stringify(opening));
  const linkedWords = 'Fixture conversation Cold link and saved writing';
  // The reader authored this opening message, so it is already read.
  const linked = openings[0].result.message_id;
  const question = 'Can you check the launch note?';
  const unread = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id: other,
    join: true, whole_topic: true, body: question,
    post_args: { intent: 'ask', addressees: [actor], go_ahead: false, divergence_reason: 'A separate open question for this test.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: question, options: [],
        default: null, reason: 'This fixture asks a question without choices.' }] } } });
  assert.equal(unread.status, 'committed', JSON.stringify(unread));
  const expectedAttention = await call('view', { name: 'attention', args: { workspace_id: 'w1' } });
  assert.ok(expectedAttention.unread > 0 && expectedAttention.addressed > 0);
  const draft = 'The existing unsent topic draft.';
  const saved = await call('command', { v: 1, instance_id, operation_id: randomUUID(), kind: 'draft.save',
    target: { draft_id: randomUUID() }, expected: { authority: { authority_id, authority_epoch }, draft_revision: 0 },
    args: { topic_id: topic, source_ref: { kind: 'topic', id: topic }, generation: randomUUID(),
      body: draft, attachments: [], quotes: [], addressees: [] } });
  assert.equal(saved.status, 'committed', JSON.stringify(saved));

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  const delaySource = scenario === 'editor-delayed' && expectation !== 'baseline';
  await page.addInitScript(instrumentOpening, { scenario, delaySource });
  await page.goto(origin + '/?topic=' + topic + '&message=' + linked, { waitUntil: 'commit' });
  const reader = page.locator('#reader[open] #source-body').filter({ hasText: linkedWords });
  const ready = page.locator('body[data-ready=true]');
  if (delaySource) {
    await page.waitForFunction(() => Boolean(window.releaseLinkedSource), null, { timeout: 3_000 });
    const receipt = await call('command', { v: 1, instance_id, operation_id: randomUUID(), kind: 'topic.read_through',
      target: { topic_id: other }, expected: { authority: { authority_id, authority_epoch } },
      args: { seq: unread.result.seq } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    await page.waitForFunction(() => window.openingReads.some(read => read.name === 'topic_unread'),
      null, { timeout: 3_000 });
    await page.evaluate(() => window.releaseLinkedSource());
  }
  await page.waitForFunction(() => Boolean(window.releaseDraftDiscovery), null, { timeout: 4_000 });
  report.discoveryStart = await page.evaluate(() => window.discoveryHeldAt);
  if (expectation === 'baseline') {
    assert.equal(await ready.count(), 0);
    assert.equal(await reader.count(), 0);
  } else {
    await ready.waitFor({ timeout: 3_000 });
    await reader.waitFor({ timeout: 3_000 });
    report.linkWhileHeld = await page.evaluate(() => ({
      elapsed: performance.now() - window.discoveryHeldAt, released: window.discoveryReleasedAt !== undefined,
    }));
    assert.equal(report.linkWhileHeld.released, false);
    if (scenario === 'catalogue') {
      assert.equal(await page.locator('#inline-writing-body').inputValue(), draft);
      assert.equal(await page.locator('#inline-review-versions').isDisabled(), true);
      await page.waitForFunction(unread => document.title.startsWith('(' + unread + ') '), expectedAttention.unread);
      await page.waitForFunction(() => {
        const fresh = document.querySelector('#outline-only-new'), waiting = document.querySelector('#outline-only-waiting');
        return fresh && !fresh.disabled && waiting && !waiting.disabled;
      });
      const quietArrival = await page.evaluate(() => window.openingReads);
      assert.equal(quietArrival.filter(read => read.name === 'attention').length, 1);
      assert.ok(!quietArrival.some(read => read.name === 'topic.read_through'), 'an already-read link needs no reading write to paint the counts');
    } else {
      assert.equal(await page.evaluate(() => window.linkShownBeforeTopicEditor), true,
        'the linked words are on screen before the topic editor occupies the foreground slot');
      assert.equal(await page.locator('#reader[data-editor-pending]').count(), 1);
      assert.equal(await page.locator('#reader-composer').evaluate(node => node.inert), true);
      assert.equal(await page.locator('#inline-composer').evaluate(node => node.inert), true);
    }
  }
  if (process.env.AIM_751_HOLD_MS) await page.waitForTimeout(Number(process.env.AIM_751_HOLD_MS));
  await page.evaluate(() => window.releaseDraftDiscovery());
  report.discoveryRelease = await page.evaluate(() => window.discoveryReleasedAt);
  if (process.env.AIM_751_HOLD_MS) {
    assert.ok(report.discoveryRelease - report.discoveryStart >= Number(process.env.AIM_751_HOLD_MS));
  }
  await ready.waitFor();
  await reader.waitFor();
  if (scenario === 'editor-refused') {
    await page.locator('#inline-retry').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#reader[data-editor-pending]').count(), 1);
    assert.equal(await page.locator('#reader-composer').evaluate(node => node.inert), true);
    const kept = await call('view', { name: 'editor_state', args: { topic_id: topic,
      source_ref: { kind: 'topic', id: topic }, unsent: true } });
    assert.equal(kept.draft.body, draft);
    await page.locator('#reader-close').click();
    await page.locator('#inline-retry').click();
  } else {
    await page.locator('#reader:not([data-editor-pending])[open]').waitFor();
    await page.locator('#reader-close').click();
  }
  await page.waitForFunction(draft => {
    const writing = document.querySelector('#inline-writing-body');
    return writing?.value === draft && !writing.disabled && !document.querySelector('#inline-review-versions').disabled;
  }, draft, { timeout: 4_000 });
  assert.equal(await page.locator('#inline-writing-body').inputValue(), draft);
  await page.waitForFunction(() => window.openingReceipt !== undefined);
  assert.equal(await page.evaluate(() => window.openingReceipt), 'committed');
  const reads = await page.evaluate(() => window.openingReads);
  report.opening = reads.flatMap(read => read.name === 'performance.record' ? read.args.records : [])
    .find(row => row.kind === 'topic_open');
  if (expectation !== 'baseline') {
    assert.ok(Number.isFinite(report.opening.first_card_ms));
    assert.ok(Number.isFinite(report.opening.cards_shown_ms) && report.opening.cards_shown_ms >= 0 &&
      report.opening.cards_shown_ms <= report.opening.first_card_ms);
    assert.ok(report.opening.ready_ms < report.discoveryRelease, 'the opening report finishes before discovery');
    if (scenario === 'catalogue') assert.ok((report.opening.waits_ms.recovery_discovery ?? 0) < 300);
    assert.ok(report.opening.reads.some(read => read.view === 'source' && read.trigger === 'link_destination'));
    assert.ok(report.opening.reads.some(read => read.view === 'source' && read.trigger === 'linked_reader'));
    if (delaySource) {
      assert.ok(report.opening.reads.some(read =>
        read.view === 'topic_unread' && read.trigger === 'reading'),
      'the foreground unread reread has its live reading trigger');
    }
    const stored = await call('view', { name: 'topic_open_timings', args: {} });
    assert.ok(stored.items.some(row => row.id === report.opening.id), 'Core recorded the opening with its read triggers');
  }
  report.reads = reads.map(({ name, args, at, lane }) => ({ name, at, lane,
    ...(args?.source_ref && { source: args.source_ref.kind }) }));
  assert.equal(reads.filter(row => row.name === 'topic_opening').length, 0);
  assert.equal(reads.filter(row => row.name === 'editor_state' && row.args?.source_ref?.kind === 'topic').length,
    scenario === 'editor-refused' ? 2 : 1);
  assert.deepEqual(faults, []);
} finally {
  if (page && report.reads === undefined) {
    report.browser = await page.evaluate(() => ({
      href: location.href, ready: document.body?.dataset.ready,
      reader: document.querySelector('#reader')?.open,
      source: document.querySelector('#source-body')?.textContent,
      status: document.querySelector('#status')?.textContent,
      reads: window.openingReads,
    }));
  }
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = await exit;
  report.fixtureErrors = errors();
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}
