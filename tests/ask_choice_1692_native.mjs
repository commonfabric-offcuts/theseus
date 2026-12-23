// Run in the served checkout. Arguments: output folder, chromium|webkit, optional case filter.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, filter = '.', before] = process.argv.slice(2);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];
const question = 'Which trail should we mark first?';
const note = 'Start at the upper bridge.';
const topic = 'trails';

async function seed(control, { actor, agent }, done, writing, label) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ridge survey', participants: [agent] }] });
  async function commit(args) {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  }
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id: topic, sender, read: true, body, ...extra });
  let root = null, revision = 0, reply = { divergence_reason: 'A separate trail decision.' };
  if (writing) {
    root = (await post(actor, 'Plan the bridge survey', { divergence_reason: 'A separate trip.' })).message_id;
    reply = { reply_to: root, reply_without_quote: 'For the full survey.' };
    const first = (await post(agent, 'Both trails are clear.', { ...reply, join: true })).message_id;
    await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, message_id: root,
      args: { nature: 'Decision', reply_id: first, stands: 'The bridge is open.', done_when: 'The team has a trail plan.' } });
    revision = (await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } })).cover_revision;
  }
  const options = [done ? 'North · Mark done' : label, 'South'];
  const { message_id: id } = await post(agent, question, { join: true, whole_topic: true, post_args: {
    ...reply, intent: 'ask', addressees: [actor], go_ahead: false, ask_wait: { root_id: root, cover_revision: revision,
      questions: [{ actor_id: actor, text: question, options, default: options[1], reason: null, ...(done && { closes: 0 }) }] },
  } });
  return { id, root: root ?? id, label: options[0] };
}

async function run(surface, outcome, width, look) {
  const name = [engine, surface, outcome, width, look].join('-');
  if (!new RegExp(filter).test(name)) return;
  const writing = surface === 'note', reader = surface === 'reader' || writing;
  const done = outcome.startsWith('undo'), phone = width === 390;
  const reopening = outcome.endsWith('reopen');
  const unknown = outcome.endsWith('unknown') || reopening;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark',
    reducedMotion: phone ? 'reduce' : 'no-preference' });
  const faults = [], commands = [], reads = [];
  let release, releaseRetry, archived;
  const retryHold = new Promise(resolve => { releaseRetry = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const shot = tag => page.screenshot({ path: join(output, name + '-' + tag + '.png') });
  page.on('pageerror', error => faults.push(error.message));
  page.setDefaultTimeout(7000);
  try {
    const facts = await control({ method: 'ready' });
    const { id, root, label } = await seed(control, facts, done, writing, outcome === 'plain-record' ? 'Record' : 'North');
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.route('**/api/view', route => {
      const view = route.request().postDataJSON();
      if (view.name === 'operation') reads.push(view.args.operation_id);
      return route.continue();
    });
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (!['message.choose', 'stack.aside'].includes(request.kind)) return route.continue();
      commands.push(request);
      if (commands.length === 1) {
        await hold;
        const base = { instance_id: request.instance_id, operation_id: request.operation_id };
        if (unknown) return route.fulfill({ json: { ...base, recorded: false, status: 'unknown' } });
        if (outcome === 'changed') return route.fulfill({ status: 409, json: { ...base, kind: request.kind,
          status: 'rejected', recorded: true, error: { code: 'QUESTION_CHANGED', message: 'Internal diagnostic' } } });
      }
      if (reopening && commands.length === 2) await retryHold;
      const response = await route.fetch();
      const receipt = await response.json();
      if (receipt.status !== 'committed') faults.push(JSON.stringify(receipt));
      if (receipt.result?.archived) archived = receipt.result.archived;
      await route.fulfill({ response });
    });
    const url = new URL(facts.origin);
    if (surface === 'for-you') url.searchParams.set('workspace', 'w1');
    else url.searchParams.set('topic', topic);
    if (reader) url.searchParams.set('message', id);
    await page.goto(url.href);
    await page.locator('body[data-ready=true]').waitFor();
    const dialog = page.locator('#reader[open]');
    let host = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
    if (surface === 'for-you') {
      if (phone) {
        await page.locator('#rail-open').tap();
        await page.locator('#rail .ol-for-you').tap();
      }
      else await page.locator('.for-you-window .floating-window-title').click();
      host = page.locator('.for-you-list-row[data-dossier="' + root + '"]');
    } else if (writing) {
      await dialog.locator('#reader-cover-line').click();
      host = dialog.locator('#reader-cover');
      await host.locator('.cover-ask-field:enabled').fill(note);
    } else if (reader) host = dialog.locator('#reader-ask-choices');
    const button = host.locator('button[data-option="' + label + '"]').first();
    await button.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await button.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await button.click({ trial: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await shot('ready');
    await button.evaluate(button => {
      const group = button.closest('.ask-choice-group');
      const row = button.closest('.for-you-list-row');
      button.addEventListener('click', () => {
        const start = group.getBoundingClientRect();
        requestAnimationFrame(() => {
          const status = group.querySelector('.ask-choice-status');
          window.afterChoice = {
            topDelta: group.getBoundingClientRect().top - start.top,
            widthDelta: group.getBoundingClientRect().width - start.width,
            closed: !document.querySelector('#reader[open]'),
            collapsing: row?.classList.contains('for-you-settled'), hidden: row?.hidden,
            buttonHidden: !button.getClientRects().length || getComputedStyle(button).visibility === 'hidden',
            chosen: status?.textContent, heightDelta: group.getBoundingClientRect().height - start.height,
            undo: !!document.querySelector('.kept-dossier-toast button'),
          };
        });
      }, { capture: true, once: true });
    });
    await button.click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    const frame = await page.evaluate(() => window.afterChoice);
    const result = { name, frame };
    results.push(result);
    console.log(name, JSON.stringify(frame));
    await shot('pending');
    if (before === '--before') {
      if (surface === 'reader') assert.equal(frame.closed, false);
      if (surface === 'for-you') assert.ok(!frame.hidden && !frame.collapsing);
      if (surface === 'cover') assert.equal(frame.buttonHidden, false);
      const sent = page.waitForResponse(r => r.url().endsWith('/api/command') &&
        r.request().postDataJSON().kind === 'message.choose');
      release();
      await sent;
      return;
    }
    if (surface === 'reader') assert.equal(frame.closed, true);
    if (writing) assert.equal(frame.closed, false);
    if (surface === 'for-you') {
      assert.equal(frame.collapsing, true);
      if (phone) assert.equal(frame.hidden, true);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await host.waitFor({ state: 'hidden' });
    }
    if (surface === 'cover' || writing) {
      assert.equal(frame.buttonHidden, true);
      assert.equal(frame.chosen, 'You · ' + label);
      assert.equal(frame.heightDelta, 0);
    }
    assert.equal(frame.undo, done);
    const toast = page.locator('.kept-dossier-toast');
    const undo = toast.getByRole('button', { name: 'Undo', exact: true });
    if (done && outcome !== 'undo-late') await undo.click();
    assert.equal(commands.length, 1);
    assert.equal(commands[0].kind, 'message.choose');
    assert.equal(commands[0].target.message_id, id);
    assert.deepEqual(commands[0].args, { ordinal: 0, ...(writing && { note }) });
    const response = () => page.waitForResponse(r => r.url().endsWith('/api/command') &&
      ['stack.aside', 'message.choose'].includes(r.request().postDataJSON().kind));
    const putBack = done && page.waitForResponse(r => r.url().endsWith('/api/command') &&
      r.request().postDataJSON().kind === 'stack.aside' && r.status() === 200);
    if (outcome === 'cross-reopen') {
      const nextTopic = page.locator('#rail a.nav-item[data-topic-id=t1]:visible').first();
      if (!await nextTopic.isVisible()) await page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure').click();
      await nextTopic.click();
      await page.locator('#rail a.nav-item[data-topic-id=t1][aria-current=page]:visible').first().waitFor();
      assert.equal(await page.evaluate(() => window.afterChoice?.closed), true, 'topic changed in the same document');
    }
    const answered = response();
    release();
    const reply = await answered;
    if (outcome === 'plain-record') {
      const receipt = await reply.json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.wiki_record, undefined);
      assert.equal(await toast.count(), 0);
    }
    if (outcome === 'changed') {
      await toast.filter({ hasText: 'This question changed' }).waitFor();
      await button.waitFor();
      if (writing) {
        const field = host.locator('.cover-ask-field');
        assert.equal(await field.inputValue(), note);
        assert.equal(await field.isEditable(), true);
      }
      await shot('refused');
    }
    if (unknown) {
      const failed = toast.filter({ hasText: "Couldn't save your answer." });
      await failed.waitFor();
      assert.ok(reads.includes(commands[0].operation_id));
      if (reader) await failed.getByRole('button', { name: 'Open again' }).waitFor();
      else await host.locator('.ask-choice-retry').waitFor();
      await shot('retry');
      if (reopening) {
        await failed.getByRole('button', { name: 'Open again' }).click();
        await dialog.waitFor();
        await host.locator('.ask-choice-retry').waitFor();
        await dialog.getByText(question, { exact: false }).first().waitFor({ state: 'attached' });
        await shot('reopened');
      }
      const retry = (reopening ? host : failed).getByRole('button', { name: 'Retry' });
      const retried = response();
      await retry.click();
      if (reopening) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
        result.closedOnRetry = await dialog.count() === 0;
        assert.equal(result.closedOnRetry, true, 'the active Reader closes before the retry response');
        assert.equal(commands.length, 2);
      }
      releaseRetry();
      assert.equal((await (await retried).json()).status, 'committed');
      assert.deepEqual(commands[1], commands[0]);
    }
    if (done) {
      if (outcome === 'undo-late') await undo.click();
      await putBack;
      assert.equal(archived.before.below, false);
      const restore = commands.at(-1);
      assert.equal(commands.filter(request => request.kind === 'stack.aside').length, 1);
      assert.equal(restore.expected.aside_revision, archived.aside_revision);
      assert.deepEqual(restore.args, { through: null, key: archived.before.order_key });
      result.archived = archived;
    }
    result.commands = commands.map(request => request.kind);
    assert.deepEqual(faults, []);
  } catch (error) {
    await shot('error').catch(() => {});
    console.error(name, faults, errors(), await page.locator('body').innerText().then(t => t.slice(-470)).catch(() => ''));
    throw error;
  } finally {
    release();
    releaseRetry();
    await page.close();
    fixture.stdin.end();
    await exit;
  }
}

try {
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) {
    await run('cover', 'saved', width, look);
  }
  await run('cover', 'plain-record', 390, 'paper');
  await run('for-you', 'changed', 390, 'paper');
  await run('for-you', 'unknown', 1280, 'black');
  await run('reader', 'unknown', 390, 'black');
  await run('reader', 'reopen', 1280, 'black');
  await run('reader', 'cross-reopen', 1280, 'paper');
  await run('reader', 'undo-early', 1280, 'paper');
  await run('reader', 'undo-unknown', 390, 'paper');
  await run('cover', 'undo-late', 390, 'black');
  await run('note', 'changed', 1280, 'paper');
} finally {
  await writeFile(join(output, engine + '.json'), JSON.stringify({ engine, version: browser.version(), results }, null, 2));
  await browser.close();
}
