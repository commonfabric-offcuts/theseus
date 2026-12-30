import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { notebookActionEnvelope } from '../web/notebook-writing.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const phone = engine === 'webkit', width = phone ? 390 : 1280, targetMs = phone ? 1000 : 500;
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 't-' + '1'.repeat(32), other = 't-' + '2'.repeat(32);
const item = '621-starred-note', words = 'The note opens while reply recovery continues.';
const reply = 'An unsent reply to keep in the composer.';
const revised = 'The note changed before its owning topic opened.';
const socketDelayed = mode === 'late-revision-no-live';
const lateRevision = mode === 'late-revision' || socketDelayed;
const racingRevision = mode === 'revision' || lateRevision, missingEditor = mode === 'editor-fallback';
const slowSheet = mode === 'slow-sheet' || mode === 'move-away';
const leavingNote = mode === 'move-away', brokenJournal = mode === 'broken-journal';
const report = { engine, width, mode, samples: [], errors: [] };
let browser, page;

try {
  const { origin, token, instance_id: instance, actor } = await control({ method: 'ready' });
  const created = await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Destination notes' }, { id: other, title: 'Starting topic' },
  ] });
  assert.ok(created.every(receipt => receipt.status === 'committed'), JSON.stringify(created));
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const boot = await api.bootstrap();
  const command = async (kind, target, args, expected) => {
    const { authority_id, authority_epoch } = boot.authority;
    const receipt = await api.command({ v: 1, instance_id: instance, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt;
  };
  await command('memory.create', { item_id: item, owner_scope: { kind: 'topic', id: topic } },
    { title: 'Starred test note', body: '## First card\n\n' + words + '\n', attachments: [], references: [] }, { item_revision: 0 });
  const noted = await api.view('memory_current', { item_id: item });
  const reviseNote = () => command('memory.revise', { item_id: item }, {
    title: 'Starred test note', body: '## First card\n\n' + revised + '\n', attachments: [], references: [],
  }, { item_revision: noted.source_ref.revision });
  const starred = await api.command(notebookActionEnvelope(boot, item, noted, 'memory.star', { starred: true }));
  assert.equal(starred.status, 'committed', JSON.stringify(starred));
  await command('draft.save', { draft_id: crypto.randomUUID() }, {
    topic_id: topic, source_ref: { kind: 'topic', id: topic }, body: reply, generation: crypto.randomUUID(),
    addressees: [], attachments: [], quotes: [],
  }, { draft_revision: 0 });

  browser = await browserType.launch({ executablePath: phone ? process.env.AIM_WEBKIT : process.env.AIM_CHROME });
  const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce' });
  await context.addInitScript(({ instance, actor, item, words, revised, racingRevision, lateRevision, topic, slowSheet, brokenJournal }) => {
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
    const delayed = new WeakSet(), original = IDBIndex.prototype.getAll;
    if (brokenJournal) {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (database, ...args) {
        if (database === 'aim-next-pending' && window.noteSample &&
            new URLSearchParams(location.search).get('topic') === topic) {
          window.noteSample.journalFailed = true;
          throw Error('Fixture: this topic’s reply journal could not open');
        }
        return open.call(this, database, ...args);
      };
    }
    IDBIndex.prototype.getAll = function (range, ...args) {
      const matchesReply = this.name === 'scopedActive' && Array.isArray(range?.lower) &&
        range.lower[1] === JSON.stringify([instance, actor, 'reply', 'topic', topic, topic]);
      if (matchesReply) delayed.add(this.objectStore.transaction);
      return original.call(this, range, ...args);
    };
    const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { ...complete, set(callback) {
      complete.set.call(this, event => {
        const sample = window.noteSample;
        if ((slowSheet || lateRevision) && sample && !sample.sheetDelayStarted && this.db.name === 'theseus-notebook-writing-v1' &&
            this.mode === 'readonly' && this.objectStoreNames.contains('writing')) {
          sample.sheetDelayStarted = performance.now();
          if (lateRevision) {
            window.resumeSheetRead = () => callback?.call(this, event);
            return;
          }
          return setTimeout(() => callback?.call(this, event), 1500);
        }
        if (!delayed.has(this)) return callback?.call(this, event);
        sample.recoveryStarted ??= performance.now();
        setTimeout(() => {
          sample.recoveryFinished ??= performance.now();
          callback?.call(this, event);
        }, 3200);
      });
    } });
    document.addEventListener('click', event => {
      if (!event.isTrusted || event.target.closest('.ol-page')?.dataset.pageId !== item) return;
      const sample = window.noteSample = { start: performance.now() };
      const frame = () => {
        const body = document.querySelector('#notebook-sheet-dialog[open] .notebook-text');
        const cards = document.querySelector('#notebook-sheet-dialog[open] .deck-cards');
        const shown = body?.getClientRects().length ? body.value : cards?.getClientRects().length ? cards.innerText : '';
        if (racingRevision && shown.includes(words)) sample.stale = true;
        if (shown.includes(racingRevision ? revised : words)) sample.shown = performance.now();
        else if (performance.now() - sample.start < 12000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, true);
  }, { instance, actor, item, words, revised, racingRevision, lateRevision, topic, slowSheet, brokenJournal });

  page = await context.newPage();
  page.setDefaultTimeout(12000);
  let delaySocket = false, heldSockets = 0;
  if (socketDelayed) await page.routeWebSocket('**/api/live', socket => {
    if (!delaySocket) socket.connectToServer();
    else heldSockets++;
  });
  const traffic = [];
  if (mode === 'revision' || missingEditor) {
    let updated = false;
    await page.route('**/api/view', async route => {
      const query = route.request().postDataJSON();
      if (query.name === 'topic_opening' && query.args.topic_id === topic && missingEditor) {
        const response = await route.fetch(), answer = await response.json();
        assert.ok(answer.editor, 'the fixture must strip actual bundled editor state');
        await route.fulfill({ response, json: { ...answer, editor: null } });
        return;
      }
      if (!updated && query.name === 'topic_opening' && query.args.topic_id === topic) {
        updated = true;
        await reviseNote();
      }
      await route.continue();
    });
  }
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (!['/api/view', '/api/command'].includes(new URL(request.url()).pathname)) return;
    const data = request.postDataJSON();
    traffic.push({ at: performance.now(), name: data.name ?? data.kind, args: data.args });
  });
  const activate = locator => phone ? locator.tap() : locator.click();
  await page.goto(origin + '/?topic=' + other);
  await page.locator('body[data-ready=true]').waitFor();
  delaySocket = socketDelayed;
  const measureOpening = !['control', 'revision', 'editor-fallback'].includes(mode) && !lateRevision;
  for (let pass = 0; pass < (['candidate', 'control'].includes(mode) ? 2 : 1); pass++) {
    if (phone) await activate(page.locator('#rail-open'));
    const star = page.locator('#outline .ol-page[data-page-id="' + item + '"]');
    await star.waitFor();
    const clock = await page.evaluate(() => performance.now()), observed = performance.now();
    const offset = traffic.length;
    const recorded = measureOpening ? page.waitForResponse(response =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.args?.records?.some(row => row.kind === 'topic_open' && row.topic_id === topic)) : null;
    recorded?.catch(() => {});
    await activate(star);
    const close = page.locator('#notebook-sheet-dialog .notebook-sheet-close');
    if (lateRevision) {
      await page.waitForFunction(() => typeof window.resumeSheetRead === 'function');
      if (socketDelayed) assert.ok(heldSockets > 0, 'a destination socket is waiting for its first frame');
      // The editor state and note have already arrived. Wait for this live
      // revision to reach the browser before releasing its local device read.
      const changed = socketDelayed ? Promise.resolve() : page.waitForResponse(async response => {
        const request = response.request();
        if (!response.ok() || new URL(request.url()).pathname !== '/api/view' ||
            request.postDataJSON()?.name !== 'changes') return false;
        const changes = await response.json().catch(() => null);
        return changes?.items?.some(change => change.resource_kind === 'memory' &&
          change.resource_id === item && change.version === noted.source_ref.revision + 1);
      });
      changed.catch(() => {});
      const receipt = await reviseNote();
      assert.equal(receipt.result.revision, noted.source_ref.revision + 1);
      await changed;
      await page.evaluate(() => window.resumeSheetRead());
    }
    if (leavingNote) {
      await page.waitForFunction(() => window.noteSample?.sheetDelayStarted);
      await activate(close);
      await activate(page.locator('#outline a[data-topic-id="' + other + '"]'));
      await page.waitForFunction(() => document.body.dataset.ready === 'true' &&
        document.getElementById('topic-title').textContent === 'Starting topic');
    } else await page.waitForFunction(() => window.noteSample?.shown);
    const observedNote = await page.evaluate(() => window.noteSample);
    const { start, shown, recoveryStarted, recoveryFinished, stale, journalFailed } = observedNote;
    const beforeWords = traffic.slice(offset).filter(entry => entry.at - observed <= shown - clock);
    const sample = { pass, shownMs: shown == null ? null : shown - start, recoveryStarted, recoveryFinished,
      reads: beforeWords.filter(entry => !entry.name.includes('.')).map(entry => entry.name) };
    report.samples.push(sample);
    if (racingRevision) assert.equal(stale, undefined, 'the superseded note never paints');
    if (recorded) {
      const response = await recorded, saved = await response.json();
      assert.equal(saved.status, 'committed', JSON.stringify(saved));
      const row = response.request().postDataJSON().args.records.find(row => row.kind === 'topic_open' && row.topic_id === topic);
      sample.record = row;
      assert.ok(row.ready_ms <= targetMs, JSON.stringify(row));
      assert.ok((row.waits_ms.recovery_discovery ?? 0) <= 50, JSON.stringify(row));
      assert.deepEqual(row.reads.map(read => read.view).filter(view => ['memory_current', 'editor_state', 'topic_opening'].includes(view)),
        ['memory_current', 'topic_opening']);
      const topicRows = traffic.slice(offset).flatMap(entry =>
        (entry.args?.records ?? []).filter(row => row.kind === 'topic_open' && row.topic_id === topic));
      assert.equal(topicRows.length, 1, 'each topic entry emits one opening record');
    }
    if (leavingNote) { assert.equal(shown, undefined); continue; }
    await activate(close);
    if (brokenJournal) { assert.equal(journalFailed, true); continue; }
    await page.waitForFunction(expected => document.getElementById('inline-writing-body')?.value === expected &&
      !document.querySelector('#inline-composer').inert && window.noteSample.recoveryFinished, reply);
    assert.ok(await page.evaluate(() => window.noteSample.recoveryFinished - window.noteSample.recoveryStarted >= 3000));
    if (pass === 0 && ['candidate', 'control'].includes(mode)) {
      if (phone) await activate(page.locator('#rail-open'));
      await activate(page.locator('#outline a[data-topic-id="' + other + '"]'));
      await page.waitForFunction(() => document.body.dataset.ready === 'true' &&
        document.getElementById('topic-title').textContent === 'Starting topic');
    }
  }
  assert.deepEqual(report.errors, []);
  for (const sample of report.samples) {
    if (mode === 'control') {
      assert.ok(sample.shownMs >= 3000 && sample.reads.includes('editor_state'), JSON.stringify(sample));
      continue;
    }
    if (leavingNote) continue;
    if (slowSheet) assert.ok(sample.shownMs >= 1500, JSON.stringify(sample));
    else if (!racingRevision) assert.ok(sample.shownMs <= targetMs, JSON.stringify(sample));
    assert.equal(sample.reads.filter(name => name === 'memory_current').length, racingRevision ? 2 : 1, JSON.stringify(sample));
    assert.ok(sample.reads.includes('topic_opening') && !sample.reads.includes('editor_state'), JSON.stringify(sample));
  }
} catch (error) {
  report.failure = error.stack ?? error.message;
  report.page = await page?.evaluate(() => ({ url: location.href, sample: window.noteSample,
    title: document.querySelector('#topic-title')?.innerText,
    sheet: document.querySelector('#notebook-sheet-dialog')?.innerText,
    notice: document.querySelector('#topic-navigation-status')?.innerText,
  })).catch(() => null);
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  report.fixtureErrors = errors();
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}
