import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', mode, only] = process.argv.slice(2);
const controlBuild = mode === 'control';
const build = pencilBuild(['rail-pins.mjs', 'topic-pins.mjs', 'open-dossiers.mjs', 'freshness.mjs']);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const results = [];
let browser;
try {
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
    const phone = width === 390, label = [engine, width, look].join('-');
    if (only && !label.includes(only)) continue;
    const report = { label, errors: [], reads: [], receipts: [], checks: {} };
    results.push(report);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      const { origin, instance_id, actor, agent, token } = await control({ method: 'ready' });
      const view = (name, args = {}) => control({ method: 'agent_view', actor, name, args });
      const { authority: { authority_id, authority_epoch } } = await view('capabilities');
      let seq = 0;
      const topics = ['trail', 'harbor', 'garden', 'quiet'];
      const created = await control({ method: 'navigation_topics', topics: topics.map((id, i) =>
        ({ id, title: ['Field notes', 'Harbor walks', 'Orchard plans', 'Other business'][i], participants: [agent] })) });
      for (const receipt of created) assert.equal(receipt.status, 'committed');
      const sequences = new Map();
      const post = async (topic_id, body, reply_to, sender = agent) => {
        const result = await control({ method: 'agent_message', operation_id: 'post-' + ++seq, sender, topic_id,
          body, source: 'topic', ...(sender === agent ? { addressees: [actor] } : {}),
          ...(reply_to ? { reply_to, ...(sender === agent ? { reply_without_quote: 'Fixture trail update.' } : {}) }
            : { divergence_reason: 'Independent trail record.' }) });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        sequences.set(result.result.message_id, result.result.seq);
        return result.result.message_id;
      };
      const command = async (kind, target, args, revisions = {}) => {
        const response = await context.request.post(origin + '/api/command', {
          headers: { Authorization: 'Bearer ' + token, Origin: origin },
          data: { v: 1, operation_id: 'pin-' + ++seq, instance_id, kind, target, args,
            expected: { authority: { authority_id, authority_epoch }, ...revisions } },
        });
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt;
      };
      const pin = (topic_id, message_id, kind, pinned = true) =>
        command('topic_pin.set', { topic_id, message_id }, { kind, pinned });
      const saveLink = (title, link_revision) => command('workspace.link_set', { workspace_id: 'w1' },
        { url: 'https://example.test/trail', title, removed: false }, { link_revision });
      const link = (await saveLink('Trail map', 0)).result.link;
      await command('topic_pin.set', { topic_id: 'trail', link_seq: link.seq }, { kind: 'link', pinned: true });
      const trail = created[0].result.message_id, harbor = created[1].result.message_id;
      const garden = created[2].result.message_id;
      const seed = await post('trail', 'Start at the lower gate.', trail);
      const other = await post('trail', 'Bring a water bottle.', undefined, actor);
      const local = await post('trail', 'The west gate opens at nine.', undefined, actor);
      await pin('trail', local, 'dossier');
      await pin('harbor', harbor, 'dossier');
      for (const body of ['Footbridge', 'Hill path', 'Wildflowers', 'Bird count', 'Picnic stops', 'Tide times', 'Bus stop', 'Bench'])
        await pin('garden', await post('garden', body, garden, actor), 'message');
      const message = await post('garden', 'Meet by the plum trees.', garden);
      await pin('garden', garden, 'dossier');
      await pin('garden', message, 'message');
      const question = 'Should we meet by the orchard gate?';
      const ask = await control({ method: 'agent_message', operation_id: 'garden-ask', topic_id: 'garden',
        sender: agent, whole_topic: true, body: question, post_args: { intent: 'ask', addressees: [actor],
          go_ahead: false, divergence_reason: 'Choose a meeting point.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: actor, text: question, options: ['Yes', 'No'], default: 'Yes', reason: null },
          ] } } });
      assert.equal(ask.status, 'committed', JSON.stringify(ask));
      await pin('garden', ask.result.message_id, 'dossier');
      await pin('garden', garden, 'message');
      const press = button => phone ? button.tap() : button.click();
      const dock = page.locator('#things .things-sec[data-key=dossiers]');
      const section = dock.locator('.rail-pins'), buttons = section.locator('li button');
      let phase = 'open';
      page.on('request', request => {
        if (request.method() !== 'POST' || !request.url().endsWith('/api/view')) return;
        const { name, args } = request.postDataJSON();
        if (['topic_pins', 'rail_pins'].includes(name)) report.reads.push({ phase, name, topic: args.topic_id });
      });
      page.on('response', async response => {
        const request = response.request();
        if (request.method() !== 'POST' || !request.url().endsWith('/api/command') ||
            request.postDataJSON().kind !== 'topic.read_through') return;
        const at = phase;
        const receipt = await response.json().catch(() => null);
        if (receipt?.result?.acknowledged) report.receipts.push({ phase: at, count: receipt.result.acknowledged });
      });
      const open = async () => {
        await page.locator('body[data-ready=true]').waitFor();
        if (phone && !await page.locator('html[data-things-open]').count()) await press(page.locator('#things-open'));
        await dock.waitFor();
        if (!await dock.evaluate(el => el.open)) await press(dock.locator('.things-disclosure'));
      };
      const show = async id => {
        const stack = page.locator('#messages .reply-stack[data-dossier="' + trail + '"]');
        const toggle = stack.locator(':scope > .stack-toggle');
        if (await toggle.getAttribute('data-state') !== 'open') await toggle.click();
        const preview = stack.locator('.message-card[data-id="' + id + '"] .message-preview').first();
        await preview.waitFor();
        await preview.scrollIntoViewIfNeeded();
      };
      const count = n => page.waitForFunction(n =>
        document.querySelectorAll('#things .rail-pins li button').length === n, n);
      const shot = name => page.screenshot({ path: out + '/' + label + '-' + name + '.png' });
      await page.goto(origin + '/?topic=trail');
      await page.locator('body[data-ready=true]').waitFor();
      await verifyPencilBuild(page, build);
      if (!phone) await show(seed);
      await open();
      await buttons.first().waitFor();
      await page.waitForTimeout(1200);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
      if (!controlBuild) {
        await count(1);
        assert.match(await buttons.first().innerText(), /west gate/);
      }
      await shot('trail');
      phase = 'other-topic';
      await post('quiet', 'Rain near the summit.', created[3].result.message_id);
      await page.waitForTimeout(1800);
      phase = 'other-root';
      const unrelated = await post('trail', 'The route is open.', trail);
      if (!phone) await show(unrelated);
      await page.waitForTimeout(2100);
      report.checks.unrelatedReads = report.reads.filter(r => r.phase.startsWith('other-')).length;
      if (!controlBuild) {
        assert.equal(report.checks.unrelatedReads, 0, JSON.stringify(report.reads));
        if (!phone) assert.ok(report.receipts.some(r => r.phase === 'other-root'), 'positive unpinned receipt');
      }
      phase = 'link';
      await saveLink('Updated trail map', 1);
      await page.waitForTimeout(1700);
      report.checks.linkReads = report.reads.filter(r => r.phase === 'link' && r.name === 'topic_pins').length;
      if (!controlBuild) assert.ok(report.checks.linkReads, 'a saved link change refreshes mixed pins');
      if (!controlBuild) {
        // These two roots have no pending deliveries. Each batch emits a
        // single acts key, including when the last root is not pinned.
        report.checks.batch = [];
        for (const [revision, roots] of [[0, [local, other]], [2, [other, local]]]) {
          phase = 'trash-' + revision;
          const targets = roots.map(message_id => ({ message_id, through: sequences.get(message_id), revision }));
          const { operation_id } = await command('stack.batch', { topic_id: 'trail' },
            { act: 'stack.trash', trashed: true, targets });
          await count(0);
          phase = 'undo-' + revision;
          await command('stack.batch_undo', { topic_id: 'trail', operation_id }, {});
          await count(1);
          assert.match(await buttons.first().innerText(), /west gate/);
          report.checks.batch.push(roots[0] === local ? 'pinned first' : 'pinned last');
        }
      }
      phase = 'pinned';
      await post('trail', 'Look out for a fallen branch.', local);
      await page.waitForTimeout(1500);
      if (!controlBuild) assert.ok(report.reads.some(r => r.phase === 'pinned'), 'pinned arrival');
      // Observe each animation frame of the same-document switches, including
      // a topic whose empty list has no Pinned heading to wait for.
      const nonce = await page.evaluate(({ local, garden, message }) => {
        window.railErrors = [];
        const inspect = () => {
          const topic = new URL(location.href).searchParams.get('topic');
          const ids = [...document.querySelectorAll('#things .rail-pins li button')]
            .map(button => JSON.parse(button.dataset.railPin).at(-1));
          if (ids.some(id => (topic === 'quiet' || topic === 'garden' && id === local ||
            topic === 'trail' && (id === garden || id === message)))) window.railErrors.push({ topic, ids });
          requestAnimationFrame(inspect);
        };
        requestAnimationFrame(inspect);
        return window.railNonce = Math.random();
      }, { local, garden, message });
      const switchTo = async topic => {
        phase = topic;
        if (phone) {
          if (await page.locator('html[data-things-open]').count()) await press(page.locator('#things-close'));
          await press(page.locator('#rail-open'));
        }
        if (!await page.locator('#outline a[data-topic-id="' + topic + '"]').isVisible())
          await press(page.locator('#outline .ol-outcome > .ol-row > .ol-disclosure').first());
        await press(page.locator('#outline a[data-topic-id="' + topic + '"]'));
        await page.waitForFunction(id => new URL(location.href).searchParams.get('topic') === id &&
          document.body.dataset.ready === 'true', topic);
        await open();
        assert.equal(await page.evaluate(() => window.railNonce), nonce);
      };
      await switchTo('quiet');
      await page.waitForTimeout(750);
      if (!controlBuild) {
        await count(0);
        assert.equal(await section.isVisible(), false);
      }
      await shot('empty');
      await switchTo('garden');
      await count(8);
      const more = section.locator('.rail-pins-more');
      await more.waitFor();
      await shot('folded');
      report.checks.expansion = await more.innerText();
      await press(more);
      await buttons.nth(8).waitFor();
      await shot('all');
      report.checks.all = await buttons.count();
      report.checks.staleFrames = await page.evaluate(() => window.railErrors.length);
      if (!controlBuild) {
        assert.equal(report.checks.staleFrames, 0);
        assert.equal(report.checks.expansion, 'Show all 11');
        assert.equal(report.checks.all, 11);
        assert.equal(await section.locator('.open-dossier-detail:visible').count(), 0);
        assert.equal(await buttons.nth(1).locator('.open-dossier-unread[data-signal=waiting]').textContent(), '1');
        assert.match(await buttons.nth(2).innerText(), /Meet by the plum trees/);
        // Test 300 characters in the real row, beyond Core's name limit.
        // A concurrent badge repaint writes to the bound title span. Keep
        // that span intact and give its exact layout slot to the sample.
        const title = buttons.nth(1).locator('.open-dossier-title');
        const original = await title.textContent();
        const stressName = 'Orchard walking route and transit connections. '.repeat(7).slice(0, 300);
        await title.scrollIntoViewIfNeeded();
        const restore = await title.evaluateHandle((el, text) => {
          const sample = el.cloneNode(false);
          sample.textContent = text;
          el.replaceWith(sample);
          return () => sample.replaceWith(el);
        }, stressName);
        try {
          assert.ok(await title.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
          await shot('synthetic-300');
          assert.equal(await title.textContent(), stressName);
          report.syntheticNameLength = stressName.length;
        } finally {
          await restore.evaluate(putBack => putBack());
          await restore.dispose();
        }
        assert.equal(await title.textContent(), original);
        const ids = () => buttons.evaluateAll(rows => rows.map(row => JSON.parse(row.dataset.railPin)[1]));
        assert.deepEqual((await ids()).slice(0, 3), [garden, ask.result.message_id, message]);
        await press(more);
        await count(8);
        const menuItem = name => page.getByText(name, { exact: true }).filter({ visible: true }).last();
        const both = buttons.first();
        await both.click({ button: 'right' });
        await menuItem('Unpin dossier').waitFor();
        await menuItem('Unpin message').waitFor();
        await shot('dual');
        await press(menuItem('Unpin message'));
        const pinned = () => view('topic_pins', { topic_id: 'garden' });
        await page.waitForFunction(root => [...document.querySelectorAll('.rail-pins li button')].findIndex(
          button => JSON.parse(button.dataset.railPin)[1] === root) === 2, garden);
        assert.deepEqual((await pinned()).pins.filter(p => p.id === garden).map(p => p.kind), ['dossier']);
        await press(menuItem('Undo'));
        await page.waitForFunction(root => JSON.parse(document.querySelector('.rail-pins li button').dataset.railPin)[1] === root, garden);
        await buttons.first().click({ button: 'right' });
        await press(menuItem('Unpin dossier'));
        await page.waitForFunction(() => JSON.parse(document.querySelector('.rail-pins li button').dataset.railPin)[0] === 'message');
        assert.deepEqual((await pinned()).pins.filter(p => p.id === garden).map(p => p.kind), ['message']);
        await buttons.first().press('Shift+F10');
        await menuItem('Unpin').waitFor();
        await shot('single');
        await press(menuItem('Unpin'));
        await page.waitForFunction(root => ![...document.querySelectorAll('.rail-pins li button')].some(
          button => JSON.parse(button.dataset.railPin)[1] === root), garden);
        assert.equal((await pinned()).pins.filter(p => p.id === garden).length, 0);
        assert.ok((await ids()).includes(message));
        // A pinned reply keeps its own landing even after both root pins leave.
        for (let visit = 0; visit < 2; visit++) {
          await open();
          await press(buttons.filter({ hasText: 'Meet by the plum trees' }));
          await page.waitForFunction(id => {
            const card = document.activeElement?.closest('.message-card');
            return !document.querySelector('#reader[open]') && card?.dataset.id === id &&
              card.getClientRects().length > 0 && card.classList.contains('waiting-landing');
          }, message);
        }
        report.checks.exactReplyLandings = 2;
        // A new reply triggers verification. Remove the focused pin in
        // another client during that read, then repeat for the last pins.
        await open();
        const ring = el => {
          const style = getComputedStyle(el);
          return el === document.activeElement && el.matches(':focus-visible') &&
            style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        };
        const whileChecking = async mutate => {
          const entered = Promise.withResolvers(), release = Promise.withResolvers();
          await page.route('**/api/view', async route => {
            const request = route.request();
            const body = request.method() === 'POST' && request.postDataJSON();
            if (body?.name === 'topic_pins' && body.args?.topic_id === 'garden') {
              entered.resolve();
              await release.promise;
            }
            await route.continue();
          });
          const timer = setTimeout(() => entered.reject(new Error('No garden pin read reached the gate')), 15000);
          try {
            await Promise.all([entered.promise, post('garden', 'Another orchard note.', garden)]);
            await mutate();
          } finally {
            clearTimeout(timer);
            release.resolve();
            // Drain the paused handler before removing network interception.
            await page.unrouteAll({ behavior: 'wait' });
          }
        };
        await buttons.nth(1).focus();
        await page.keyboard.press('ArrowUp');
        assert.ok(await buttons.first().evaluate(ring));
        const [first, nextPin, arrowDown] = await ids();
        const unpin = row => pin('garden', row.id, row.kind, false);
        await whileChecking(async () => unpin((await pinned()).pins.find(row => row.id === first)));
        await page.waitForFunction(id => {
          const el = document.querySelector('#things .rail-pins li button');
          return el && JSON.parse(el.dataset.railPin)[1] === id && el === document.activeElement;
        }, nextPin);
        assert.ok(await buttons.first().evaluate(ring));
        await shot('next-pin');
        await page.keyboard.press('ArrowDown');
        assert.equal((await ids())[1], arrowDown);
        assert.ok(await buttons.nth(1).evaluate(ring));
        await whileChecking(async () => {
          for (const row of (await pinned()).pins) await unpin(row);
        });
        await section.waitFor({ state: 'hidden' });
        assert.equal((await pinned()).pins.length, 0);
        const nextHeading = dock.locator(':scope > summary');
        assert.ok(await nextHeading.evaluate(ring));
        report.afterRemoval = { nextPin, arrowDown, emptyHeading: await nextHeading.evaluate(el => el.parentElement.dataset.key) };
        assert.ok(!report.reads.some(r => r.name === 'rail_pins'));
      }
      assert.deepEqual(report.errors, []);
      report.passed = true;
    } catch (error) {
      report.failure = error.stack;
      console.error(label, error.message.slice(0, 360));
      await page.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
      // Keep the other widths and themes observable even when one case fails.
      process.exitCode = 1;
    } finally {
      await context.close();
      fixture.stdin.end();
      report.fixtureExit = await exit;
      assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
      assert.equal(errors(), '');
    }
  }
} finally {
  await browser?.close();
  await writeFile(out + '/results.json', JSON.stringify({ results, browser: browser?.version(),
    browserClosed: !browser?.isConnected() }, null, 2));
}
