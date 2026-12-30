// Run from the tree under test. OUTPUT chromium|webkit [--before] [--smoke]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), smoke = flags.includes('--smoke');
const build = pencilBuild(['dossier-window-record.mjs', 'message-windows.mjs', 'stack-order.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of smoke ? ['paper'] : ['paper', 'black']) for (const colorScheme of smoke ? ['light'] : ['light', 'dark']) {
    for (const cover of [false, true]) {
      const key = [look, colorScheme, cover ? 'cover' : 'dossier'].join('-'), topic_id = 'workshop-' + key;
      const report = { key, errors: [], steps: [] };
      cases.push(report);
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Workshop plans', participants: [agent] }] });
      async function commit(fields) {
        const receipt = await control({ operation_id: crypto.randomUUID(), topic_id, ...fields });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      }
      const post = (body, post_args, read = true) => commit({ method: 'agent_message', sender: agent,
        whole_topic: true, body, post_args, read });
      // Agent-created dossiers start with a cover. Use a person's opening for the bare window.
      const root = cover ? await post('Plans for Saturday', { divergence_reason: 'A new workshop.' })
        : await commit({ method: 'agent_message', sender: 'person', whole_topic: true, read: true, body: 'Plans for Saturday' });
      if (cover) await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
        args: { nature: 'Tracking', stands: 'Two rooms are booked.' } });
      const reply = { reply_to: root, reply_without_quote: 'Workshop details.' };
      const tell = await post('Your room key is at the front desk.', { ...reply, addressees: [actor], intent: 'tell' });
      const other = await post('The workshop begins at ten.', reply);
      const page = await browser.newPage({ viewport: { width: 1280, height: 940 }, colorScheme, reducedMotion: 'reduce' });
      page.setDefaultTimeout(11000);
      page.on('pageerror', e => report.errors.push(e.message));
      try {
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        await page.goto(origin + '/?topic=' + topic_id);
        const ready = page.locator('body[data-ready=true]');
        await ready.waitFor();
        report.served = await verifyPencilBuild(page, build);
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
        const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
        const more = stack.locator(':scope > .stack-tools').getByRole('button', { name: 'More for this dossier' });
        await more.focus();
        await more.click();
        await page.getByRole('menuitem', { name: 'Floating window', exact: true }).click();
        const panel = page.locator('[data-window-' + (cover ? 'cover' : 'dossier') + '="' + root + '"]');
        const stream = panel.locator('.cover-window-messages'), record = panel.locator('.cover-window-record');
        const row = id => '[data-floating-entry][data-id="' + id + '"]';
        const entry = stream.locator(row(tell));
        const card = entry.and(page.locator('.message-card')).or(entry.locator('.message-card'));
        const toggle = panel.locator('.cover-window-record-toggle');
        const check = async phase => {
          await panel.waitFor();
          if (before && !cover) await record.locator(row(tell)).waitFor({ state: 'attached' });
          if (!before) await entry.waitFor();
          assert.equal(await entry.count(), before ? 0 : 1);
          assert.equal(await record.locator(row(other)).count(), cover ? 0 : 1);
          if (!before) {
            assert.equal(await entry.getAttribute('data-cover-window-new'), null);
            assert.notEqual(await card.getAttribute('data-folded'), 'true');
            await entry.getByText('Your room key is at the front desk.', { exact: true }).first().waitFor();
          }
          if (cover) assert.equal(await toggle.isVisible(), false);
          else assert.equal(await toggle.getAttribute('aria-label'), before ? 'Record · 2' : 'Record · 1');
          report.steps.push(phase);
          await panel.screenshot({ path: join(out, key + '-' + phase + '.png') });
        };
        await check('open');
        await page.reload();
        await ready.waitFor();
        await check('restored');
        if (!before) {
          for (let i = 0; i < 2; i++) {
            for (const folded of [true, false]) {
              const receipt = page.waitForResponse(response => {
                const req = response.request();
                return req.method() === 'POST' && req.url().endsWith('/api/command') && req.postDataJSON().kind === 'message.fold';
              }, { timeout: 11000 });
              await card.press('x');
              assert.equal((await (await receipt).json()).status, 'committed');
              await card.locator(':scope > .message-folded').waitFor({ state: folded ? 'visible' : 'detached' });
            }
            report.steps.push('fold and unfold');
          }
          await panel.locator('.message-window-title').focus();
          for (let i = 0; i < 2; i++) {
            const arrival = await post('Workshop update ' + (i + 1), reply, false);
            await stream.locator(row(arrival)).waitFor();
            assert.ok(await entry.isVisible());
            assert.notEqual(await card.getAttribute('data-folded'), 'true');
            report.steps.push('arrival');
          }
          await panel.screenshot({ path: join(out, key + '-arrivals.png') });
        }
        assert.deepEqual(report.errors, []);
        report.passed = true;
        console.log(key, 'passed');
      } catch (error) {
        await page.screenshot({ path: join(out, key + '-error.png') });
        report.failure = error.message;
        throw error;
      } finally { await page.close(); }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, before, cases, errors: errors(), fixtureExit }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
