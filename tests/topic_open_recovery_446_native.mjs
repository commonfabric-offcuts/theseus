import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, expectation = 'early'] = process.argv.slice(2);
const engine = process.env.AIM_BROWSER ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const processFixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(processFixture);
const report = { engine, expectation, samples: [] };
let browser;

function observeOpening({ key, place, phase, duration, unread }) {
  if (place) sessionStorage.setItem(key, JSON.stringify(place));
  const timing = window.openingRecoveryTrace = { reads: {}, commands: [] };
  const wait = () => new Promise(resolve => setTimeout(resolve, duration));
  document.addEventListener('focusin', event => {
    if (unread && event.target.closest('[data-id]')?.dataset.id === unread) timing.focusedUnread ??= performance.now();
  });
  const fetch = window.fetch;
  window.fetch = async (input, options) => {
    const payload = typeof options?.body === 'string' ? JSON.parse(options.body) : null;
    const name = payload?.name;
    if (name) {
      const read = timing.reads[name] ??= { count: 0 };
      read.start ??= performance.now();
      read.count++;
    }
    if (payload?.kind) timing.commands.push(payload.kind);
    const answer = await fetch(input, options);
    if (name) timing.reads[name].end ??= performance.now();
    if (payload?.kind === 'performance.record' && payload.args.records.some(row => row.kind === 'topic_open')) {
      const receipt = await answer.clone().json();
      timing.openingReports ??= [];
      timing.openingReports.push({ status: receipt.status, row: payload.args.records[0] });
    }
    return answer;
  };

  const requestLock = navigator.locks.request.bind(navigator.locks);
  let refused = false;
  navigator.locks.request = (name, options, callback) => {
    if (!name.startsWith('aim-next-recovery-writer:') || typeof callback !== 'function')
      return requestLock(name, options, callback);
    timing.lockStart ??= performance.now();
    if (phase === 'refused' && !refused) {
      refused = true;
      return wait().then(() => {
        timing.lockEnd = performance.now();
        throw Error('Injected recovery refusal.');
      });
    }
    return requestLock(name, options, async granted => {
      if (phase === 'lock') await wait();
      timing.lockEnd ??= performance.now();
      return callback(granted);
    });
  };

  const open = indexedDB.open.bind(indexedDB);
  const success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
  indexedDB.open = (name, version) => {
    if (name !== 'aim-next-pending') return open(name, version);
    timing.databaseStart = performance.now();
    const request = open(name, version);
    Object.defineProperty(request, 'onsuccess', {
      set(callback) {
        success.set.call(request, async event => {
          if (phase === 'database') await wait();
          timing.databaseEnd = performance.now();
          callback.call(request, event);
        });
      },
    });
    return request;
  };

  const stages = new WeakMap(), store = IDBObjectStore.prototype;
  const get = store.get, index = store.index;
  store.get = function (...args) {
    if (this.name === 'editors' && timing.editorStart === undefined) {
      timing.editorStart = performance.now();
      stages.set(this.transaction, 'editor');
    }
    return get.apply(this, args);
  };
  store.index = function (name) {
    if (this.name === 'editors' && name === 'scopedActive' && timing.discoveryStart === undefined) {
      timing.discoveryStart = performance.now();
      stages.set(this.transaction, 'discovery');
    }
    return index.call(this, name);
  };
  const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
    ...complete,
    set(callback) {
      complete.set.call(this, async event => {
        const stage = stages.get(this);
        if (stage === phase) await wait();
        if (stage) timing[stage + 'End'] = performance.now();
        callback.call(this, event);
      });
    },
  });

  const frame = () => {
    const feed = document.querySelector('#messages');
    const card = feed?.querySelector('.message-card');
    if (card?.getClientRects().length && getComputedStyle(card).visibility === 'visible') {
      timing.firstCard ??= performance.now();
      timing.busyAtFirstCard ??= feed.getAttribute('aria-busy');
      const field = document.querySelector('#inline-writing-body');
      timing.writingEnabledAtFirstCard ??= Boolean(!feed.inert || (field && !field.disabled && !field.closest('[inert], [hidden]')));
    }
    if (document.body?.dataset.ready === 'true' && timing.ready === undefined) {
      timing.ready = performance.now();
      const field = document.querySelector('#inline-writing-body');
      timing.writableAtReady = Boolean(field && !field.disabled && !field.readOnly && !field.closest('[inert]'));
      timing.reviewDisabledAtReady = document.querySelector('#inline-review-versions')?.disabled;
    }
    if (!timing.ready && performance.now() < 15000) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

try {
  const { origin, token, instance_id, actor } = await control({ method: 'ready' });
  const call = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const { authority: { authority_id, authority_epoch } } = await call('bootstrap');
  const topic = 't-' + '6'.repeat(32);
  const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Recovery timing fixture' }] });
  const oldest = opening.result.message_id;
  const command = async (kind, target, args, revision = {}) => {
    const receipt = await call('command', { v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
      expected: { ...revision, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  for (let index = 0; index < 14; index++)
    await command('message.post', { topic_id: topic }, { body: 'Opening fixture dossier ' + index });
  const draft = 'An unsent topic draft';
  await command('draft.save', { draft_id: randomUUID() }, {
    topic_id: topic, source_ref: { kind: 'topic', id: topic }, generation: randomUUID(),
    body: draft, addressees: [], attachments: [], quotes: [],
  }, { draft_revision: 0 });
  const key = JSON.stringify(['theseus.topicPlace', instance_id, actor, topic]);
  const place = { root: oldest, offset: 45 };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, reducedMotion: 'reduce' });
  const url = origin + '/?topic=' + topic;
  const secondTab = await context.newPage();
  await secondTab.goto(url);
  await secondTab.locator('body[data-ready=true]').waitFor();
  assert.equal(await secondTab.locator('#inline-writing-body').inputValue(), draft);
  const cases = ['lock', 'database', 'editor', 'discovery'].map(phase => ['saved', phase]);
  if (expectation !== 'baseline') for (const arrival of ['fresh', 'unread'])
    for (const phase of ['lock', 'editor', 'discovery', 'refused']) cases.push([arrival, phase]);
  if (expectation !== 'baseline') cases.push(['saved', 'refused']);
  const spanFor = { lock: 'journal_lock', database: 'journal_database', editor: 'initial_editor',
    discovery: 'recovery_discovery', refused: 'journal_lock' };
  for (const [arrival, phase] of cases) {
    const page = await context.newPage();
    const assertSavedPlace = () => page.waitForFunction(({ root, offset }) => {
      const saved = document.querySelector(`#messages > .reply-stack[data-stack="${root}"]`);
      return saved && Math.abs(saved.getBoundingClientRect().top - offset) <= 2;
    }, place);
    let unread;
    if (arrival === 'unread') {
      await page.bringToFront();
      const receipt = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id: topic, join: true,
        whole_topic: true, body: 'Unread on ' + phase,
        post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'An independent unread arrival for this timing check.' } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      unread = receipt.result.message_id;
    }
    if (arrival === 'saved') {
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
    }
    await page.addInitScript(observeOpening, { key, place: arrival === 'saved' ? place : null, phase, duration: 3300, unread });
    try {
      if (arrival === 'saved') await page.reload({ waitUntil: 'commit' });
      else await page.goto(url + (unread ? '&at=unread' : ''), { waitUntil: 'commit' });
      await page.locator('body[data-ready=true]').waitFor();
      await page.waitForFunction(() => window.openingRecoveryTrace?.ready);
      if (expectation !== 'baseline') await page.waitForFunction(() => window.openingRecoveryTrace?.openingReports?.length);
      const timed = phase === 'refused' ? 'lock' : phase;
      await page.waitForFunction(name => window.openingRecoveryTrace?.[name + 'End'] !== undefined, timed);
      const result = await page.evaluate(() => window.openingRecoveryTrace);
      const burst = result.reads.topic_opening.end;
      report.samples.push({ arrival, phase, firstCardAfterBurst: result.firstCard - burst, ...result });
      assert.ok(result[timed + 'End'] - result[timed + 'Start'] >= 3200, 'the intended wait was delayed');
      if (expectation === 'baseline') {
        assert.ok(result.firstCard - burst > 3000, 'existing startup waits before drawing a saved-place feed');
      } else {
        assert.ok(result.firstCard - burst <= 300, 'the admitted cards draw within 300 ms of the opening response');
        assert.ok(result[timed + 'End'] > result.firstCard);
        if (phase === 'discovery') {
          assert.ok(result.ready < result.discoveryEnd, 'other saved versions do not hold the editor open');
          assert.equal(result.writableAtReady, true, 'the local draft is ready to edit');
          assert.equal(result.reviewDisabledAtReady, true, 'the startup list owns the recovery cursor');
          if (unread) assert.ok(result.focusedUnread < result.discoveryEnd, 'unread focus lands while discovery continues');
        } else {
          assert.equal(result.writingEnabledAtFirstCard, false);
          assert.equal(result.busyAtFirstCard, 'true');
        }
        assert.equal(await page.locator('#messages').getAttribute('aria-busy'), null);
        for (const view of ['marks', 'pipeline_row']) assert.ok(result.reads[view]?.start < result[timed + 'End'], view);
        assert.equal(result.reads.topic_opening.count, 1);
        assert.equal(result.reads.editor_state, undefined);
        assert.equal(result.commands.filter(kind => kind === 'draft.save').length, 0);
        assert.equal(result.openingReports.length, 1);
        const [{ status, row }] = result.openingReports;
        assert.equal(status, 'committed');
        if (phase === 'discovery') assert.ok(row.waits_ms.recovery_discovery < 300, JSON.stringify(row.waits_ms));
        else assert.ok(row.waits_ms[spanFor[phase]] >= 3200, JSON.stringify(row.waits_ms));
        if (phase === 'refused') {
          assert.deepEqual(Object.keys(row.waits_ms), ['journal_lock']);
          assert.equal(await page.locator('#messages').evaluate(feed => feed.inert), true);
          assert.equal(await page.locator('#inline-writing-body').isDisabled(), true);
          if (arrival === 'saved') await assertSavedPlace();
          await page.locator('#new-message').click();
          await page.locator('#inline-retry').click();
          await page.waitForFunction(() => !document.querySelector('#messages').inert);
        } else {
          assert.deepEqual(Object.keys(row.waits_ms).sort(), [...new Set(Object.values(spanFor))].sort());
        }
      }
      assert.equal(await page.locator('#inline-writing-body').inputValue(), draft);
      if (unread) await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, unread);
      if (arrival === 'saved' && phase !== 'refused') await assertSavedPlace();
    } finally {
      await page.close();
    }
  }
  if (expectation !== 'baseline') {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const read = IDBIndex.prototype.getAll;
      let refused = false;
      IDBIndex.prototype.getAll = function (...args) {
        if (this.name === 'scopedActive' && !refused) {
          refused = true;
          throw new Error('Injected recovery listing refusal');
        }
        return read.apply(this, args);
      };
    });
    try {
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator('#new-message').click();
      const retry = page.getByRole('button', { name: 'Retry recovery', exact: true });
      await retry.waitFor();
      const field = page.locator('#inline-writing-body');
      assert.equal(await field.inputValue(), draft);
      assert.equal(await page.locator('#inline-send').isDisabled(), true);
      const edited = draft + ' with a local edit';
      await field.fill(edited);
      await retry.click();
      await retry.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => !document.querySelector('#inline-send').disabled);
      assert.equal(await field.inputValue(), edited);
      assert.equal(await page.locator('#inline-send').isEnabled(), true);
      report.retryPreservedNewWriting = true;
    } finally {
      await page.close();
    }
  }
  if (expectation !== 'baseline') {
    const destination = 't-' + '7'.repeat(32), from = 't-' + '8'.repeat(32);
    await control({ method: 'navigation_topics', topics: [
      { id: destination, title: 'Unread destination with a saved image' }, { id: from, title: 'Previous topic' },
    ] });
    const publication = randomUUID();
    const sent = await control({ method: 'agent_message', operation_id: publication, topic_id: from,
      sender: 'person', source: 'topic', body: 'Published image', attachments: [{ name: 'retained.png', png: [24, 18] }] });
    assert.equal(sent.status, 'committed');
    let target;
    for (let index = 0; index < 28; index++) {
      const receipt = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id: destination,
        join: index === 0, whole_topic: true, read: index === 27, body: 'Unread fixture dossier ' + index,
        post_args: { divergence_reason: 'Independent unread fixture dossier.' } });
      assert.equal(receipt.status, 'committed');
      if (!index) target = receipt.result.message_id;
    }
    const saved = 'A topic draft with a saved image';
    await command('draft.save', { draft_id: randomUUID() }, {
      topic_id: destination, source_ref: { kind: 'topic', id: destination }, generation: randomUUID(),
      body: saved, addressees: [], attachments: [{ id: publication + '-media-0' }], quotes: [],
    }, { draft_revision: 0 });
    const page = await context.newPage(), hold = 'retained-image-read';
    let armed = false;
    try {
      await page.bringToFront();
      await page.goto(origin + '/?topic=' + from);
      await page.locator('body[data-ready=true]').waitFor();
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
      await command('message.mark', { message_id: target }, { marked: true }, { mark_revision: 0 });
      const badge = page.locator('#outline a[data-topic-id="' + destination + '"] .unread-count[data-lands]').first();
      await badge.filter({ hasText: /^1$/ }).waitFor();
      await control({ method: 'read_hold', hold_id: hold, name: 'media', phase: 'callback' });
      armed = true;
      await badge.click();
      let held;
      for (let attempt = 0; attempt < 100 && !held; attempt++) {
        const { events } = await control({ method: 'admission_events' });
        held = events.find(event => event.event === 'hold-enter' && event.hold_id === hold);
        if (!held) await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.equal(held?.read_class, 'background', 'the saved attachment is being checked off the foreground lane');
      await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, target, { timeout: 2000 });
      await badge.waitFor({ state: 'hidden', timeout: 2000 });
      assert.equal(await page.locator('#inline-writing-body').inputValue(), saved);
      report.heldImageAllowedUnread = true;
    } finally {
      if (armed) await control({ method: 'read_release', hold_id: hold });
      await page.close();
    }
  }
  await context.close();
} finally {
  await browser?.close();
  processFixture.stdin.end();
  await exit;
  report.fixtureErrors = errors();
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}
