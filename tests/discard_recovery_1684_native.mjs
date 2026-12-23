// Isolated Core + real IndexedDB. Run from the checkout being served, with
// --before on base. Only the seeded bulk-discard case injects a receipt.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['aim.css']);
const launcher = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
async function seed(token) {
  const { Api } = await import('/api.mjs'), { openJournal } = await import('/journal.mjs'), { Editor } = await import('/editor.mjs');
  const api = new Api(token), b = await api.bootstrap(), ref = { kind: 'topic', id: 't1' };
  const state = await api.view('editor_state', { source_ref: ref, topic_id: 't1' });
  const rows = [];
  for (const label of ['Sending', 'Pine', 'Oak']) {
    const journal = await openJournal({ instanceId: b.instance_id, actor: b.actor });
    try {
      const editor = new Editor({ instanceId: b.instance_id, actor: b.actor, kind: 'reply', sourceRef: ref, topicId: 't1' }, state.draft);
      editor.draft.body = label;
      editor.localVersion++;
      const attempts = [];
      const snapshot = () => ({ ...editor.snapshot(), activeAuthority: b.authority, authorityRecovery: null, attempts });
      let bytesId;
      if (label === 'Sending') {
        editor.submissions = [{ id: 'reply-test', status: 'prepared', sendOperationId: 'send-test', snapshot: structuredClone(editor.draft) }];
        attempts.push({ submissionId: 'reply-test', dispatched: true, envelope: { kind: 'message.send', operation_id: 'send-test' } });
        await journal.save(snapshot());
      } else {
        const metadata = { name: label + '.png', size: 3, type: 'image/png', last_modified: 0 };
        const entry = { selection_id: crypto.randomUUID(), origin: 'file', binding: {}, owner: { kind: 'cycle', id: editor.clientCycleId },
          version: 1, selected: true, file: metadata, bytes_ref: null, bytes_state: 'capturing', choice: null, attempts: [], ready_descriptor: null, association: null };
        editor.uploadState = { format: 2, revision: 1, client_cycle_id: editor.clientCycleId, entries: [entry], submission_links: {} };
        bytesId = JSON.stringify([editor.key, 'upload-bytes', entry.selection_id]);
        await journal.capture(editor.key, snapshot, { id: bytesId, kind: 'upload-bytes-v1', scope: JSON.stringify([b.instance_id, b.actor]),
          editorKey: editor.key, selection_id: entry.selection_id, created_by_writer: journal.writerId, metadata,
          blob: new Blob(['abc'], { type: metadata.type }) }, entry, () => true);
      }
      const row = await journal.own(editor.key);
      rows.push({ label, id: row.id, bytesId });
    } finally { journal.close(); }
  }
  return { rows, instance: b.instance_id };
}
async function inspect({ rows, resave }) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('aim-next-pending', 2);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const values = {};
    await new Promise((resolve, reject) => {
      const tx = db.transaction('editors', resave ? 'readwrite' : 'readonly'), store = tx.objectStore('editors');
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      for (const { label, id, bytesId } of rows) {
        const r = store.get(id);
        r.onsuccess = () => {
          const row = r.result;
          if (resave === label) {
            row.snapshot.draft.body += ' changed';
            row.stamp = crypto.randomUUID();
            store.put(row);
          }
          values[label] = row?.snapshot.draft.body ?? null;
        };
        if (bytesId) {
          const b = store.get(bytesId);
          b.onsuccess = () => { values[label + 'Bytes'] = b.result?.data?.byteLength ?? null; };
        }
      }
    });
    return values;
  } finally { db.close(); }
}

// Prepare a real reply, then lose the send and close the tab before its
// first receipt lookup can succeed. The next tab has no mocked responses.
async function interrupted(facts, width, look) {
  const name = [engine, width, look, 'resume'].join('-'), prefix = join(output, name);
  const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone, isMobile: phone });
  const press = locator => phone ? locator.tap() : locator.click();
  const report = { name, browser: browser.version(), sends: [], decisions: [], checks: [], errors: [] };
  context.setDefaultTimeout(9000);
  context.on('page', page => page.on('pageerror', error => report.errors.push(error.message)));
  context.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/command') {
      const data = request.postDataJSON();
      if (data.kind === 'message.send') report.sends.push(data.operation_id);
      if (data.kind === 'submission.resolve') {
        report.decisions.push(data.args.send_operation_id);
        report.checksAtResolve = report.checks.length;
      }
    }
    if (path === '/api/view') {
      const data = request.postDataJSON();
      if (data.name === 'operation') report.checks.push(data.args.operation_id);
    }
  });
  try {
    const { topic_id } = await control({ method: 'agent_topic', operation_id: 'lost-' + name, title: 'Workshop notes', body: 'A place for notes.' });
    const read = (name, args) => control({ method: 'agent_view', actor: facts.actor, name, args });
    const words = 'Please bring the notes on Thursday.';
    const open = async () => {
      const page = await context.newPage();
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await page.goto(facts.origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      const field = page.locator('#inline-writing-body');
      if (!await field.isVisible()) {
        if (phone) await press(page.locator('#things-open'));
        await press(page.locator('#new-message'));
        await field.waitFor();
      }
      return page;
    };
    const first = await open();
    await first.route(url => url.pathname === '/api/command', route => route.request().postDataJSON().kind !== 'message.send' ? route.continue() :
      route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'Could not confirm delivery.', retryable: false } } }));
    await first.route(url => url.pathname === '/api/view', route => !report.sends.includes(route.request().postDataJSON().args?.operation_id) ? route.continue() :
      route.fulfill({ status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY', retryable: true } } }));
    await first.locator('#inline-writing-body').fill(words);
    const lookup = first.waitForResponse(response => response.url().endsWith('/api/view') && response.status() === 503 &&
      report.sends.includes(response.request().postDataJSON().args?.operation_id));
    await press(first.locator('#inline-send'));
    await (await lookup).finished();
    await first.close();
    const [operation_id] = report.sends;
    assert.ok(operation_id);
    report.before = await read('operation', { operation_id });
    assert.equal(report.before.recorded, false);
    const page = await open(), field = page.locator('#inline-writing-body');
    assert.equal(await field.inputValue(), '');
    report.served = await verifyPencilBuild(page, build);
    await press(page.locator('#inline-review-versions'));
    const card = page.locator('#review-content > div > section').filter({ hasText: 'From a closed tab' });
    await card.waitFor();
    if (!before) {
      await press(card.getByRole('button', { name: 'Check confirmation', exact: true }));
      await page.getByText('Confirmation unknown. This copy is kept.', { exact: true }).waitFor();
    }
    const resume = card.getByRole('button', { name: 'Resume interrupted work', exact: true });
    if (phone) await page.waitForTimeout(350); // Let the native tap highlight fade for the screenshot.
    await page.screenshot({ path: prefix + '.png', animations: 'disabled' });
    assert.equal(await page.getByRole('button', { name: /^Discard/ }).count(), 0);
    assert.equal(await resume.count(), 1, 'The uncertain closed copy must still offer Resume');
    assert.ok(await resume.isEnabled());
    assert.deepEqual(report.decisions, []);
    assert.deepEqual(report.errors, []);
    const checks = report.checks.length;
    await press(resume);
    await page.locator('#inline-save-state').filter({ hasText: "Didn't send. Send again." }).waitFor();
    assert.equal(await field.inputValue(), words);
    await page.screenshot({ path: prefix + '-restored.png', animations: 'disabled' });
    report.after = await read('operation', { operation_id });
    assert.equal(report.after.recorded, true);
    assert.equal(report.after.status, 'rejected');
    assert.equal(report.after.error.code, 'SEND_NOT_RECEIVED');
    assert.ok(!(await read('topic_messages', { topic_id })).items.some(item => item.body === words));
    assert.deepEqual(report.sends, [operation_id]);
    assert.deepEqual(report.decisions, [operation_id]);
    assert.ok(report.checks.slice(checks, report.checksAtResolve).includes(operation_id));
    assert.ok(report.checks.slice(report.checksAtResolve).includes(operation_id));
    // The unchanged release also reports this once on desktop WebKit when
    // Resume replaces the empty field. Preserve it for the paired comparison.
    if (engine === 'webkit' && !phone && report.errors.length) {
      assert.deepEqual(report.errors, ['ResizeObserver loop completed with undelivered notifications.']);
      report.resizeNotice = report.errors.pop();
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.failure = String(error);
    await context.pages().at(-1)?.screenshot({ path: prefix + '-failed.png', animations: 'disabled' }).catch(() => {});
    throw error;
  } finally {
    await writeFile(prefix + '.json', JSON.stringify(report, null, 2));
    await context.close();
  }
}

async function check(facts, width, look) {
  const name = [engine, width, look].join('-'), prefix = join(output, name);
  const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone, isMobile: phone });
  const page = await context.newPage(), writer = await context.newPage(), errors = [];
  const press = locator => phone ? locator.tap() : locator.click();
  const shot = async suffix => {
    if (phone) await page.waitForTimeout(350); // Keep system tap feedback out of the evidence.
    await page.screenshot({ path: prefix + '-' + suffix + '.png', animations: 'disabled' });
  };
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.message));
  const report = { name, before, errors, browser: browser.version() };
  try {
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      const original = IDBObjectStore.prototype.delete, ids = new WeakMap();
      window.deletions = [];
      IDBObjectStore.prototype.delete = function (key) {
        if (!ids.has(this.transaction)) {
          const group = [];
          ids.set(this.transaction, group);
          this.transaction.addEventListener('complete', () => window.deletions.push(group));
        }
        ids.get(this.transaction).push(key);
        return original.call(this, key);
      };
    }, look);
    await writer.route('**/isolated', route => route.fulfill({ contentType: 'text/html', body: '<title>Journal fixture</title>' }));
    await writer.goto(facts.origin + '/isolated');
    const { rows, instance } = await writer.evaluate(seed, facts.token);
    const read = resave => writer.evaluate(inspect, { rows, resave });
    let recorded = false;
    await page.route(url => url.pathname === '/api/view', route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'operation' || args.operation_id !== 'send-test') return route.continue();
      return route.fulfill({ json: { instance_id: instance, operation_id: args.operation_id, recorded,
        ...(recorded ? { kind: 'message.send', status: 'rejected', error: { code: 'SEND_NOT_RECEIVED' } } : { status: 'unknown' }) } });
    });
    await page.goto(facts.origin + '/?topic=t1');
    const field = page.locator('#inline-writing-body'), pill = page.locator('#inline-review-versions');
    const review = page.locator('#version-review');
    const action = (label, root = review) => root.getByRole('button', { name: label, exact: true });
    const card = label => page.locator('#review-content > div > section').filter({ has: page.getByText(label, { exact: true }) });
    const all = action('Discard all saved copies'), close = action('Close'), undo = action('Undo');
    await pill.waitFor();
    await field.fill('Newer field ' + name);
    assert.equal(await field.inputValue(), 'Newer field ' + name);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    await press(pill);
    await card('Oak').waitFor();
    await shot('copies');
    assert.ok(await action('Resume interrupted work', card('Oak')).isDisabled());
    if (before) {
      assert.equal(await action('Discard this copy').count(), 0);
      report.reproduced = true;
      return;
    }
    await all.waitFor();
    assert.equal(await action('Discard this copy', card('Sending')).count(), 0);
    assert.ok(await action('Resume interrupted work', card('Sending')).isDisabled());
    assert.ok(await action('Check confirmation', card('Sending')).isVisible());
    const initial = await read();
    for (let i = 0; i < 2; ++i) {
      await press(all);
      await undo.waitFor();
      assert.ok(await card('Sending').isVisible());
      assert.equal(await action('Discard this copy').count(), 0);
      assert.deepEqual(await read(), initial);
      if (i === 1) {
        await press(action('Retry'));
        await undo.waitFor();
        await card('Sending').waitFor();
        assert.equal(await card('Pine').isVisible(), false);
        assert.equal(await card('Oak').isVisible(), false);
        report.undoAcrossRetry = true;
      }
      await press(undo);
      await all.waitFor();
      assert.deepEqual(await read(), initial);
    }
    await press(action('Discard this copy', card('Pine')));
    await read('Pine');
    await press(close);
    await press(pill);
    await review.getByText('This copy changed and was kept.', { exact: true }).waitFor();
    await card('Pine changed').waitFor();
    report.resaved = await read();
    assert.equal(report.resaved.PineBytes, 3);
    await shot('changed');
    await press(action('Check confirmation', card('Sending')));
    await review.getByText('Confirmation unknown. This copy is kept.', { exact: true }).waitFor();
    assert.equal(await action('Discard this copy', card('Sending')).count(), 0);
    recorded = true;
    await press(action('Check confirmation', card('Sending')));
    await action('Discard this copy', card('Sending')).waitFor();
    await press(all);
    await review.getByText('Nothing left to recover', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'review-keep');
    await shot('undo');
    if (look === 'paper' && width === 1440) {
      await undo.waitFor({ state: 'hidden', timeout: 15000 });
      await pill.waitFor({ state: 'hidden' });
      await review.getByText('Nothing left to recover', { exact: true }).waitFor();
      report.expired = true;
    }
    await press(close);
    await pill.waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), 'Newer field ' + name);
    report.after = await read();
    assert.ok(Object.values(report.after).every(value => value === null));
    const deleted = await page.evaluate(() => window.deletions);
    assert.ok(rows.filter(row => row.bytesId).every(row => deleted.some(keys => keys.includes(row.id) && keys.includes(row.bytesId))));
    if (width === 390 && look === 'black') {
      // A reload without an explicit sheet close releases writer locks.
      // No deferred delete may be replayed by the incoming document.
      const fresh = await writer.evaluate(seed, facts.token);
      const retained = () => writer.evaluate(inspect, { rows: fresh.rows });
      const saved = await retained();
      await page.reload();
      await press(pill);
      await press(all);
      await undo.waitFor();
      await page.reload();
      await pill.waitFor();
      await press(pill);
      await card('Pine').waitFor();
      assert.deepEqual(await retained(), saved);
      report.reloadKept = true;
    }
    assert.deepEqual(errors, []);
    report.passed = true;
  } catch (error) {
    report.failure = String(error);
    await shot('failed');
    throw error;
  } finally {
    await writeFile(prefix + '.json', JSON.stringify(report, null, 2));
    await context.close();
  }
}
try {
  await mkdir(output, { recursive: true });
  const facts = await control({ method: 'ready' });
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) {
    await interrupted(facts, width, look);
    if (!process.argv.includes('--interrupted-only')) await check(facts, width, look);
    console.log(engine, width, look, before ? 'reproduced' : 'passed');
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  await exit;
}
