import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['reply-stacks.mjs', 'stack-feed.mjs']);
const result = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
await mkdir(out, { recursive: true });
const browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
result.version = browser.version();

async function run(width, look) {
  const label = look + '-' + width, covered = look === 'paper', topic = 'explicit-fold-' + label;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
    colorScheme: covered ? 'light' : 'dark', reducedMotion: 'reduce' });
  const test = { width, look, covered, commands: [], pageErrors: [] };
  result.cases.push(test);
  let allowRead, allowFirstFold, refusedReply;
  const readGate = new Promise(resolve => { allowRead = resolve; });
  const firstFoldGate = new Promise(resolve => { allowFirstFold = resolve; });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => test.pageErrors.push(error.message));
  try {
    const { origin, actor, agent } = await control({ method: 'ready' });
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Fold field notes', participants: [agent] }] });
    assert.equal(created.status, 'committed');
    const root = created.result.message_id;
    let serial = 0;
    async function commit(request) {
      const receipt = await control({ operation_id: topic + '-' + ++serial, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    }
    const reply = (body, extra = {}) => commit({ method: 'agent_message', topic_id: topic, sender: agent, whole_topic: true,
      body, post_args: { addressees: [actor], intent: 'tell', reply_to: root,
        reply_without_quote: 'A reply in this isolated feed.' }, ...extra });
    const older = await reply('Earlier reply for the Record.', { read: true });
    if (covered) await commit({ method: 'stack_act', kind: 'stack.cover', sender: actor, message_id: root,
      args: { nature: 'Tracking', stands: 'Field notes are in review.', waiting: [] } });
    const first = await reply('Explicit fold before the read receipt.\n\nKeep this text until the reader folds it.');
    const saved = await reply('Explicit fold with a saved fold.\n\nIt must close without another write.');
    const sibling = await reply('A neighbor stays whole.\n\nA fold on a different card must leave this alone.');
    await commit({ method: 'stack_act', kind: 'message.fold', sender: actor, message_id: saved.message_id, args: { folded: true } });
    await commit({ method: 'stack_act', kind: 'stack.level', sender: actor, message_id: root, args: { level: 'folded' } });
    const acceptedReads = new Set();
    await context.route('**/api/command*', async route => {
      const command = route.request().postDataJSON();
      if (command.kind === 'topic.read_through') await readGate;
      if (command.kind === 'message.fold') {
        const id = command.target.message_id;
        test.commands.push([id, command.args.folded]);
        if (id === first.message_id && command.args.folded) await firstFoldGate;
        if (id === refusedReply) {
          refusedReply = undefined;
          return route.fulfill({ json: { v: 1, instance_id: command.instance_id, operation_id: command.operation_id,
            kind: command.kind, status: 'rejected', recorded: true,
            error: { code: 'FIXTURE_REFUSAL', message: 'This fold was refused in the test.' } } });
        }
      }
      try { await route.continue(); } catch (error) { if (!page.isClosed()) throw error; }
    });
    page.on('response', async response => {
      if (!response.url().endsWith('/api/command')) return;
      const command = response.request().postDataJSON();
      if (command?.kind !== 'topic.read_through') return;
      if ((await response.json().catch(() => null))?.status === 'committed') {
        for (const id of Object.keys(command.args.seen_revisions ?? {})) acceptedReads.add(id);
      }
    });
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-fold-on-swipe', 'on');
    }, look);
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    result.assets = await verifyPencilBuild(page, build);
    const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
    const toggle = section.locator(':scope > .stack-toggle');
    const record = section.locator('.stack-record-toggle');
    const card = id => section.locator(`.message-card[data-id="${id}"]`);
    const row = id => card(id).locator(':scope > .message-folded');
    const body = id => card(id).locator(':scope > .message-preview');
    const order = () => section.locator('.message-card[data-id]:visible').evaluateAll(cards => cards.map(card => card.dataset.id));
    for (const message of [first, saved, sibling]) await body(message.message_id).waitFor();
    assert.equal(await toggle.getAttribute('data-state'), 'folded');
    if (covered) {
      await record.waitFor();
      assert.equal(await record.getAttribute('aria-expanded'), 'false');
      assert.equal(await card(older.message_id).isVisible(), false);
    }
    const fold = async (message, gesture) => {
      const id = message.message_id;
      const beforeOrder = await order();
      await card(id).focus();
      const token = await card(id).evaluate(element => element.dataset.explicitFoldProbe = element.dataset.id);
      if (gesture === 'swipe') {
        await body(id).hover();
        await page.mouse.wheel(-105, 0);
      } else await card(id).locator(':scope > .message-author').click();
      await row(id).waitFor({ timeout: 5000 });
      assert.equal(await body(id).isVisible(), false);
      assert.deepEqual(await order(), beforeOrder);
      assert.equal(await card(id).getAttribute('data-explicit-fold-probe'), token);
      assert.equal(await card(id).evaluate(element => element.contains(document.activeElement)), true, 'focus stays on the acted reply');
      assert.equal(await toggle.getAttribute('data-state'), 'folded');
      if (covered) assert.equal(await record.getAttribute('aria-expanded'), 'false');
      test.lastGesture = gesture;
    };
    const labelShot = phase => page.screenshot({ path: join(out, label + '-' + phase + '.png') });
    await labelShot('before');
    const firstWrite = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'message.fold');
    await fold(first, covered ? 'swipe' : 'click');
    allowFirstFold();
    assert.equal((await (await firstWrite).json()).status, 'committed');
    assert.deepEqual(test.commands, [[first.message_id, true]]);
    await body(saved.message_id).scrollIntoViewIfNeeded();
    await page.bringToFront();
    allowRead();
    for (let tries = 0; !acceptedReads.has(saved.message_id) && tries < 100; ++tries) await page.waitForTimeout(50);
    assert.ok(acceptedReads.has(saved.message_id), 'saved-fold reply has a committed read receipt');
    await fold(saved, covered ? 'click' : 'swipe');
    assert.deepEqual(test.commands, [[first.message_id, true]], 'a saved fold makes no new write');
    assert.doesNotMatch(await page.locator('#app-status').textContent(), /Already folded/);
    await body(sibling.message_id).waitFor();
    const arrival = await reply('Another new reply arrives after both explicit folds.');
    await body(arrival.message_id).waitFor();
    await row(first.message_id).waitFor();
    await row(saved.message_id).waitFor();
    await body(sibling.message_id).waitFor();
    await labelShot('folded');

    await card(saved.message_id).focus();
    await page.keyboard.press('Meta+z');
    await body(saved.message_id).waitFor();
    assert.deepEqual(test.commands, [[first.message_id, true]], 'undo of a saved fold restores the whole card locally');
    if (covered && width === 1280) {
      await card(saved.message_id).focus();
      await page.keyboard.press('x');
      await row(saved.message_id).waitFor();
      await page.keyboard.press('Meta+z');
      await body(saved.message_id).waitFor();
      await body(saved.message_id).hover();
      await page.locator('.message-bar:visible [data-act=more]').click();
      const foldOption = page.locator('.message-menu-list [data-menu-key=fold]');
      await foldOption.waitFor();
      assert.match(await foldOption.textContent(), /^Fold\b/);
      await foldOption.click();
      await row(saved.message_id).waitFor();
      await page.keyboard.press('Meta+z');
      await body(saved.message_id).waitFor();
      await card(saved.message_id).locator('[data-reply-pill]').click();
      const editor = card(saved.message_id).locator('.card-reply-composer');
      await editor.waitFor();
      await fold(saved, 'click');
      assert.equal(await editor.isVisible(), false);
      await page.keyboard.press('Meta+z');
      await body(saved.message_id).waitFor();
      assert.deepEqual(test.commands, [[first.message_id, true]], 'keyboard, menu and empty reply folds use the saved value');
      test.savedFoldActions = ['keyboard', 'menu', 'empty reply'];
    }
    await fold(saved, 'click');
    await row(first.message_id).waitFor();
    const unfoldWrite = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'message.fold');
    await row(first.message_id).click();
    await body(first.message_id).waitFor();
    assert.equal((await (await unfoldWrite).json()).status, 'committed');
    assert.deepEqual(test.commands, [[first.message_id, true], [first.message_id, false]]);
    await row(saved.message_id).waitFor();
    if (covered && width === 1280) {
      await body(arrival.message_id).click();
      const reader = page.locator('#reader[open]');
      await reader.locator('#source-body').getByText('Another new reply arrives after both explicit folds.', { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await reader.waitFor({ state: 'hidden' });
      const refused = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.fold');
      refusedReply = arrival.message_id;
      await card(arrival.message_id).locator(':scope > .message-author').click();
      assert.equal((await (await refused).json()).status, 'rejected');
      await body(arrival.message_id).waitFor();
      await row(saved.message_id).waitFor();
      const refold = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.fold');
      await page.keyboard.press('Meta+z');
      await row(first.message_id).waitFor();
      assert.equal((await (await refold).json()).status, 'committed');
      await page.keyboard.press('Meta+z');
      await body(saved.message_id).waitFor();
      const through = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.fold_through');
      await body(arrival.message_id).hover();
      await page.keyboard.down('Alt');
      try { await page.mouse.wheel(-105, 0); } finally { await page.keyboard.up('Alt'); }
      const receipt = await (await through).json();
      assert.equal(receipt.status, 'committed');
      assert.ok(receipt.result.folds.some(fold => fold.message_id === arrival.message_id));
      assert.ok(!receipt.result.folds.some(fold => fold.message_id === saved.message_id));
      for (const message of [first, saved, sibling, arrival]) await row(message.message_id).waitFor();
      await page.keyboard.press('Meta+z');
      await body(saved.message_id).waitFor();
      await body(arrival.message_id).waitFor();
      test.extraActions = ['body reader', 'refused fold', 'Option-swipe', 'Option-swipe Undo'];
    }
    assert.equal(await toggle.getAttribute('data-state'), 'folded');
    assert.deepEqual(test.pageErrors, []);
    test.ids = { first: first.message_id, saved: saved.message_id, sibling: sibling.message_id, arrival: arrival.message_id };
    console.log(engine, label, 'PASS, retained one-line replies, no duplicate saved fold write');
  } catch (error) {
    test.error = String(error.stack ?? error);
    await page.screenshot({ path: join(out, label + '-error.png') }).catch(() => {});
    throw error;
  } finally {
    allowRead();
    allowFirstFold();
    await context.close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  for (const look of ['black', 'paper']) for (const width of [390, 1280]) {
    if (!filter || filter === look + '-' + width) await run(width, look);
  }
} finally {
  await browser.close();
  await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2));
}
