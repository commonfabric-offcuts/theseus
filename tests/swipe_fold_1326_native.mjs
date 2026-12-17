// Native wheel gestures against an isolated Core. Delay background reads, never
// the foreground confirmation. No command or conflict receipt is simulated.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const { [engine]: type } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const scenario of ['reply', 'opposite', 'replacement']) {
    if (only && scenario !== only) continue;
    const topic = 'swipe-' + scenario;
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript(() => localStorage.setItem('theseus-fold-on-swipe', 'on'));
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const result = { scenario, errors: [], commands: [], checks: 0 };
    results.push(result);
    let hold = false, release;
    const gate = new Promise(resolve => { release = resolve; });
    const request = response => new URL(response.url()).pathname === '/api/command' && response.request().postDataJSON();
    const snapshot = name => page.screenshot({ path: join(out, scenario + '-' + name + '.png') });
    page.on('pageerror', e => result.errors.push(e.message));
    try {
      const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop', participants: [agent] }] });
      const root = created.result.message_id;
      const posted = await control({ method: 'agent_message', sender: agent, topic_id: topic, join: true, read: true,
        source: 'topic', operation_id: topic + '-source', reply_to: root, reply_without_quote: 'Workshop observation.',
        body: 'The lamp is ready for the reading room.\n\nPlease check the light before the doors open.', addressees: [actor] });
      const id = posted.result.message_id;
      const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const toggle = section.locator(':scope > .stack-toggle');
      const card = section.locator(`.message-card[data-id="${id}"]`);
      const words = card.locator(':scope > .message-preview');
      const status = page.locator('#app-status');
      await context.route('**/api/view*', async route => {
        const { name, args } = route.request().postDataJSON();
        if (hold && scenario === 'reply' && name === 'topic_messages') await gate;
        if (hold && name === 'message_acts') {
          if (args.limit === 1 && args.cursor === posted.result.seq + 1) ++result.checks;
          else { result.held = true; await gate; }
        }
        await route.continue();
      });
      await context.route('**/api/command*', async route => {
        const cmd = route.request().postDataJSON();
        if (cmd.kind === 'message.fold') {
          result.commands.push([cmd.target.message_id, cmd.expected.fold_revision, cmd.args.folded]);
          if (scenario !== 'reply') {
            for (const folded of [true, false]) {
              const other = await control({ method: 'stack_act', kind: 'message.fold', message_id: id, sender: actor,
                operation_id: topic + '-other-' + folded, args: { folded } });
              assert.equal(other.status, 'committed');
            }
          }
        }
        await route.continue();
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-fold-on-swipe'), 'on');
      const open = async () => {
        if (await toggle.getAttribute('data-state') !== 'open') await toggle.click();
        await words.waitFor();
      };
      await open();
      await page.evaluate(() => {
        const line = document.getElementById('app-status');
        window.foldNotices = [];
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes)
            if (node.nodeType === 3) window.foldNotices.push(node.textContent);
        }).observe(line, { childList: true });
      });
      if (scenario === 'reply') {
        await words.click();
        await page.locator(`#reply-${id}-writing-body`).fill('The reading light works well.');
        hold = true;
        const [sent] = await Promise.all([page.waitForResponse(r => request(r)?.kind === 'message.send'),
          page.locator(`#reply-${id}-send`).click()]);
        assert.equal((await sent.json()).status, 'committed');
        const { acts } = await control({ method: 'acts_as', reader: actor, topic_id: topic });
        assert.equal(acts.items.find(row => row.message_id === id)?.acts.folded, true);
        await open();
      }
      hold = true;
      await words.scrollIntoViewIfNeeded();
      await words.hover({ position: { x: 34, y: 12 } });
      // Either the one-card read or a visible refusal ends the wait. Let the
      // original page finish its refresh as well, so we can detect a stuck line.
      const actsRead = r => new URL(r.url()).pathname === '/api/view' && r.request().postDataJSON()?.name === 'message_acts';
      const resolved = Promise.race([
        page.waitForResponse(r => actsRead(r) && r.request().postDataJSON().args.limit === 1),
        status.locator('.page-notice-close').waitFor(),
      ]);
      const [response] = await Promise.all([page.waitForResponse(r => request(r)?.kind === 'message.fold'),
        page.mouse.wheel(-100, 0), resolved]);
      assert.equal((await response.json()).error?.code, 'REVISION_CONFLICT');
      if (scenario !== 'reply') {
        await status.locator('.page-notice-close').waitFor();
        assert.match(await status.textContent(), /was not saved: it changed on another tab or device/);
        await snapshot('conflict');
        if (scenario === 'replacement') await status.evaluate(line => { line.textContent = 'Newer notice'; });
      }
      const fresh = page.waitForResponse(r => actsRead(r) && r.request().postDataJSON().args.limit !== 1);
      hold = false;
      release();
      await fresh;
      if (scenario === 'reply') await card.locator('.message-folded').waitFor();
      else await words.waitFor();
      if (scenario === 'opposite') await status.waitFor({ state: 'hidden' });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      if (scenario === 'replacement') assert.equal(await status.textContent(), 'Newer notice');
      result.notices = await page.evaluate(() => window.foldNotices);
      if (scenario === 'reply') assert.ok(!result.notices.some(s => /not saved|could not check/i.test(s)), JSON.stringify(result));
      assert.deepEqual(result.commands, [[id, 0, true]]);
      if (scenario === 'reply') assert.equal(result.checks, 1);
      assert.deepEqual(result.errors, []);
      await snapshot('settled');
    } catch (e) {
      result.failure = e.stack;
      result.notices = await page.evaluate(() => window.foldNotices);
      await snapshot('failed');
      console.error(scenario, e.message);
    } finally { release(); await context.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results }, null, 2));
}
assert.ok(results.length && results.every(result => !result.failure), 'inspect report.json');
