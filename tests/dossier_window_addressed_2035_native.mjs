// Run from the tree under test. OUTPUT chromium|webkit [--before] [--smoke]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { watchWindowReloads } from './dossier_window_reload.mjs';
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
      const report = { key, errors: [], interrupted: [], trace: [], steps: [] };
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
      const reload = watchWindowReloads(page, { engine, origin, report });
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
        await reload('restore', ready);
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
        }
        // Do not move, resize or explicitly save the window after this Tell.
        const live = await post('Please bring the spare key.', { ...reply, addressees: [actor], intent: 'tell' }, false);
        await stream.locator(row(live)).waitFor();
        const latest = [];
        for (let i = 0; i < 2; i++) {
          const arrival = await post('Workshop update ' + (i + 1), reply);
          latest.push(arrival);
          await stream.locator(row(arrival)).waitFor();
          if (!before) {
            assert.ok(await entry.isVisible());
            assert.notEqual(await card.getAttribute('data-folded'), 'true');
            assert.ok(await stream.locator(row(live)).isVisible());
          }
          report.steps.push('arrival');
        }
        await panel.screenshot({ path: join(out, key + '-arrivals.png') });

        // Hold only the named recovery request. Prove the first card and an
        // actual editable reply are independent, then measure the response.
        await page.addInitScript(({ topic, ids }) => {
          const sample = window.sample = { reads: [] };
          const hold = new Promise(resolve => { window.releaseRead = resolve; });
          const send = window.fetch;
          window.fetch = async (url, init) => {
            const payload = typeof init?.body === 'string' && JSON.parse(init.body);
            if (payload?.name !== 'topic_messages' || payload.args.topic_id !== topic) return send(url, init);
            const named = payload.args.message_ids;
            const read = { ids: named, dossier: payload.args.dossier_id, start: performance.now() };
            sample.reads.push(read);
            if (named?.some(id => ids.includes(id))) await hold;
            read.sent = performance.now();
            const response = await send(url, init);
            read.end = performance.now();
            void response.clone().arrayBuffer().then(body => { read.bytes = body.byteLength; });
            return response;
          };
          const draw = () => {
            const shown = Array.from(document.querySelectorAll('#messages .message-card, #messages .dossier-cover'))
              .some(node => {
                const r = node.getBoundingClientRect();
                return r.width && r.height && r.bottom > 0 && r.top < innerHeight && getComputedStyle(node).visibility === 'visible';
              });
            if (shown) sample.firstCard ??= performance.now();
            if (document.body?.dataset.ready === 'true' && !document.querySelector('#messages')?.inert)
              sample.ready ??= performance.now();
            if (!sample.firstCard || !sample.ready) requestAnimationFrame(draw);
          };
          requestAnimationFrame(draw);
        }, { topic: topic_id, ids: [tell, live] });
        await reload('after arrivals', ready);
        await panel.waitFor();
        const last = stream.locator(row(latest.at(-1)));
        await last.waitFor();
        await last.getByRole('button', { name: 'Reply', exact: true }).click();
        const editor = last.locator('#reply-' + latest.at(-1) + '-writing-body');
        await editor.waitFor();
        assert.ok(await editor.isEditable());
        await page.evaluate(() => {
          window.sample.reply = performance.now();
          window.releaseRead();
        });
        if (!before) {
          await entry.waitFor();
          await stream.locator(row(live)).waitFor();
          await stream.getByText('Please bring the spare key.', { exact: true }).first().waitFor();
          await entry.getByText('Your room key is at the front desk.', { exact: true }).first().waitFor();
          for (const id of [tell, live]) {
            assert.equal(await stream.locator(row(id)).getAttribute('data-cover-window-new'), null);
            assert.equal(await record.locator(row(id)).count(), 0);
          }
        } else if (cover) {
          assert.equal(await stream.locator(row(tell)).count(), 0);
          assert.equal(await stream.locator(row(live)).count(), 0);
        }
        await page.waitForFunction(() => window.sample.firstCard && window.sample.ready &&
          window.sample.reads.every(read => read.bytes > 0));
        report.reload = await page.evaluate(() => window.sample);
        const named = report.reload.reads.filter(read => read.ids?.some(id => [tell, live].includes(id)));
        if (cover && !before) assert.deepEqual(named.map(read => read.ids), [[tell, live]]);
        if (before) assert.equal(named.length, 0);
        assert.ok(await editor.isEditable());
        report.steps.push('reload after arrivals');
        await panel.screenshot({ path: join(out, key + '-editor.png') });
        if (!before) await entry.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await panel.screenshot({ path: join(out, key + '-reloaded.png') });
        assert.deepEqual(report.errors, []);
      } catch (error) {
        await page.screenshot({ path: join(out, key + '-error.png') });
        report.failure = error.message;
        throw error;
      } finally { await page.close(); }
      // A response or page error can still arrive while close is pending.
      assert.deepEqual(report.errors, []);
      report.passed = true;
      console.log(key, 'passed');
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, before, cases, errors: errors(), fixtureExit }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
