// Run this driver from either checkout. Only the isolated fixture serves the browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode = 'candidate', look = 'black'] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['ask-snooze.mjs', 'ask-choice-controls.mjs', 'open-dossiers.mjs', 'one-dossier-workflow.mjs']);
const fixture = fileURLToPath(new URL('./fixtures/ask_snooze_1588.py', import.meta.url));
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', fixture, '--single-dossier']);
const core = fixtureControl(child);
const run = method => core.control({ method });
const report = { mode, engine, look, commands: [], steps: [], errors: [] };
const page = await browser.newPage({ viewport: { width: 1440, height: 900 },
  colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
page.setDefaultTimeout(6500);
await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
let reloading = false;
report.navigationCancellations = [];
page.on('pageerror', error => {
  const line = error.stack?.split('\n')[0] || error.message;
  if (engine === 'webkit' && reloading &&
      line === 'Fetch API cannot load ' + new URL(page.url()).origin + '/api/view due to access control checks.')
    report.navigationCancellations.push(line);
  else report.errors.push(line);
});
page.on('request', request => {
  if (!request.url().endsWith('/api/command')) return;
  const { kind, target, args } = request.postDataJSON();
  if (['ask.snooze', 'ask.unsnooze', 'stack.clear_new'].includes(kind)) report.commands.push({ kind, target, args });
});
const center = page.locator('#messages .reply-stack[data-center-dossier]:visible');
const centered = id => center.and(page.locator('[data-dossier="' + id + '"]'));
const rail = id => page.locator('button[data-open-dossier="' + id + '"]:visible').first();
const notices = page.locator('.kept-dossier-toast:visible');
const waitForGold = (id, gold) => rail(id).locator('..').locator('[data-signal="waiting"]').waitFor({ state: gold ? 'visible' : 'detached' });
const counts = async count => {
  const value = new RegExp('^' + count + '$');
  await page.locator('.topic-header-wait[aria-label="' + count + ' for you"]').waitFor();
  await page.locator('#outline-only-waiting .n').filter({ hasText: value }).waitFor({ state: 'attached' });
  await page.locator('#outline a.nav-item[data-topic-id=t1] .rail-need').filter({ hasText: value }).waitFor({ state: 'attached' });
};
const shot = async label => {
  await page.screenshot({ path: join(out, label + '.png') });
  report.steps.push({ label, root: await center.evaluateAll(nodes => nodes.map(n => n.dataset.dossier)),
    notices: await notices.allTextContents() });
  console.log(label);
};
const changeTopic = async id => {
  const link = page.locator('#outline a.nav-item[data-topic-id="' + id + '"]');
  if (!await link.isVisible()) await page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]').click();
  await link.click();
  await page.waitForURL(url => url.searchParams.get('topic') === id);
  await page.locator('body[data-ready=true]').waitFor();
};
const open = async id => {
  if (!await centered(id).count()) await rail(id).click();
  await centered(id).waitFor();
  await waitForGold(id, true);
};
const snooze = async (id, { stay = false, last = false } = {}) => {
  await open(id);
  const before = report.commands.length;
  await pressSnooze();
  await notices.filter({ hasText: 'Snoozed until' }).waitFor();
  if (!stay) await waitForGold(id, false);
  await rail(id).waitFor();
  if (mode === 'control' || stay) {
    await centered(id).waitFor();
  } else {
    await centered(id).waitFor({ state: 'hidden' });
    if (last) await page.locator('#messages .one-dossier-caught-up:visible').waitFor();
    else {
      await center.waitFor();
      await waitForGold(await center.getAttribute('data-dossier'), true);
    }
  }
  assert.equal(await notices.count(), 1);
  assert.match(await notices.textContent(), /^Snoozed until .+ ·Undo$/);
  assert.equal(await notices.getByRole('button', { name: 'Undo', exact: true }).count(), 1);
  const acts = report.commands.slice(before);
  assert.deepEqual(acts.map(x => x.kind), stay || mode === 'control' ? ['ask.snooze'] : ['ask.snooze', 'stack.clear_new']);
  assert.equal(acts[0].target.message_id, id);
  if (acts[1]) assert.equal(acts[1].target.message_id, id);
  assert.ok((await run('view')).snoozed.items.some(item => item.message_id === id));
};
const undo = async (id, expected = id, root = id) => {
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON().kind === 'ask.unsnooze'),
    notices.getByRole('button', { name: 'Undo', exact: true }).click(),
  ]);
  const receipt = await response.json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  await notices.waitFor({ state: 'hidden' });
  if (expected) {
    await centered(expected).waitFor();
    await waitForGold(root, true);
    if (expected === id) {
      await centered(id).locator('.ask-snooze-line, .cover-wait-snoozed').first().waitFor({ state: 'detached' });
      await centered(id).locator('.ask-snooze:visible').first().waitFor();
      assert.doesNotMatch(await centered(id).innerText(), /You snoozed this until|Snoozed ·/);
    }
  }
  assert.ok(!(await run('view')).snoozed.items.some(item => item.message_id === id));
};
// Delay delivery of one real Core receipt while the reader changes state.
// Other commands, including Wake now, must still reach the fixture.
async function delayReceipt(kind, click, during) {
  const url = '**/api/command';
  const selected = request => request.url().endsWith('/api/command') && request.postDataJSON().kind === kind;
  let failure;
  const handler = async route => {
    if (!selected(route.request())) return route.continue();
    const response = await route.fetch();
    try {
      assert.equal((await response.json()).status, 'committed');
      await during();
    } catch (error) { failure = error; }
    await route.fulfill({ response });
  };
  await page.route(url, handler);
  try {
    const [receipt] = await Promise.all([
      page.waitForResponse(res => selected(res.request()), { timeout: 15000 }), click(),
    ]);
    await receipt.finished();
    if (failure) throw failure;
  } finally { await page.unroute(url, handler); }
}
const visibility = value => page.evaluate(value => {
  if (value === 'visible') {
    delete document.visibilityState;
    delete document.hidden;
  } else {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  }
  document.dispatchEvent(new Event('visibilitychange'));
}, value);
const pressSnooze = async (host = center) => {
  await host.locator('.ask-snooze:visible').first().click();
  await page.locator('dialog.ask-snooze-menu[open] button').first().click();
};
try {
  const { owner, ids } = await run('ready');
  await page.goto(owner + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  report.served = await verifyPencilBuild(page, build);
  await open(ids.options);
  await shot('before');
  for (const [index, kind] of ['options', 'options', 'plain', 'go'].entries()) {
    await snooze(ids[kind]);
    await counts(4);
    await shot(kind + '-' + index + '-snoozed');
    await undo(ids[kind]);
    await counts(5);
    await shot(kind + '-' + index + '-undo');
  }
  if (mode !== 'control') {
    await open(ids.options);
    await delayReceipt('ask.snooze', pressSnooze, () => visibility('hidden'));
    await notices.filter({ hasText: 'Snoozed until' }).waitFor();
    assert.equal(await centered(ids.options).count(), 1);
    assert.equal(report.commands.at(-1).kind, 'ask.snooze');
    await visibility('visible');
    await centered(ids.options).waitFor({ state: 'hidden' });
    await center.waitFor();
    assert.equal(report.commands.at(-1).kind, 'stack.clear_new');
    await shot('visible-again');
    await undo(ids.options);
    await snooze(ids.options);
    const other = await center.getAttribute('data-dossier') === ids.plain ? ids.go : ids.plain;
    await open(other);
    await undo(ids.options, other);
    await shot('another-dossier');
    await snooze(ids.options);
    await changeTopic('t2');
    await undo(ids.options, null);
    assert.ok(page.url().includes('topic=t2'));
    await shot('another-topic');
    await changeTopic('t1');
    await waitForGold(ids.options, true);
    await center.waitFor();
    assert.equal(await run('only-options'), 4);
    // Let the previous topic's reads and writes finish before replacing the page.
    await page.waitForLoadState('networkidle');
    reloading = true;
    try { await page.reload(); }
    finally { reloading = false; }
    await page.locator('body[data-ready=true]').waitFor();
    await snooze(ids.options, { last: true });
    await shot('caught-up');
    await undo(ids.options);
    await shot('back-from-caught-up');
    const later = await run('later');
    await centered(ids.options).getByText('Can we open this Friday?', { exact: true }).first().waitFor({ timeout: 15000 });
    await shot('two-asks');
    await snooze(ids.options, { stay: true });
    await waitForGold(ids.options, true);
    assert.deepEqual((await run('view')).items.map(row => row.wait.ask_id), [later]);
    await counts(1);
    await center.locator('.ask-snooze-line').filter({ hasText: 'You snoozed this until' }).first().waitFor({ state: 'attached' });
    await shot('second-awake');
    const reply = center.locator('.message-card[data-id="' + later + '"]');
    await delayReceipt('stack.clear_new', () => pressSnooze(reply), async () => {
      assert.equal(report.commands.at(-2).target.message_id, later);
      // Wait for both timers before clicking. A newer For you read can
      // otherwise move the first button between pointer down and up.
      await page.locator('.topic-header-wait[data-answer-only]').click();
      await page.locator('.for-you-window button[data-wake="' + later + '"]').waitFor();
      const [wake] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON().kind === 'ask.unsnooze'),
        page.locator('.for-you-window button[data-wake="' + ids.options + '"]').click(),
      ]);
      const receipt = await wake.json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.message_id, ids.options);
      await waitForGold(ids.options, true);
      await page.locator('.for-you-window button[data-wake="' + ids.options + '"]').waitFor({ state: 'detached' });
      assert.deepEqual((await run('view')).items.map(row => row.wait.ask_id), [ids.options]);
    });
    await page.keyboard.press('Escape');
    await counts(1);
    await reply.locator('.ask-snooze-line').first().waitFor({ state: 'attached' });
    assert.equal(await centered(ids.options).count(), 1);
    await shot('awake-before-clear');
    await undo(later, ids.options, ids.options);
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  await shot('failure').catch(() => {});
  console.error(report.steps.at(-1), report.commands.slice(-3), report.errors, core.errors().slice(-1400));
  throw error;
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  child.stdin.end();
  await browser.close();
  assert.equal((await core.exit).code, 0, core.errors());
}
