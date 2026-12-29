import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const results = [];
let browser;
try {
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
    const phone = width === 390, label = [engine, width, look].join('-');
    const report = { label, errors: [], visits: [] };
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
      const post = async (topic_id, body, reply_to, sender = agent) => {
        const result = await control({ method: 'agent_message', operation_id: 'post-' + ++seq, sender, topic_id,
          body, source: 'topic', ...(sender === agent ? { addressees: [actor] } : {}),
          ...(reply_to ? { reply_to, ...(sender === agent ? { reply_without_quote: 'Fixture trail update.' } : {}) }
            : { divergence_reason: 'Independent trail record.' }) });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      const pin = async (topic_id, message_id, kind, pinned = true) => {
        const response = await context.request.post(origin + '/api/command', {
          headers: { Authorization: 'Bearer ' + token, Origin: origin },
          data: { v: 1, operation_id: 'pin-' + ++seq, instance_id, kind: 'topic_pin.set',
            target: { topic_id, message_id }, args: { kind, pinned },
            expected: { authority: { authority_id, authority_epoch } } },
        });
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      };
      await post('trail', 'Start at the lower gate.', created[0].result.message_id);
      await post('trail', 'The west gate opens at nine.');
      await post('trail', 'The high path is clear.');
      const root = created[1].result.message_id, orchard = created[2].result.message_id;
      const longName = 'Harbor route along the eastern shoreline with tide times, footbridge closures, ' +
        'wheelchair access, ferry crossings and alternate paths through the old town, ' +
        'including meeting points, emergency contacts';
      assert.equal(longName.length, 200);
      const named = await control({ method: 'stack_act', sender: actor, operation_id: 'name-harbor',
        kind: 'stack.name', message_id: root, args: { name: longName } });
      assert.equal(named.status, 'committed', JSON.stringify(named));
      for (const body of ['Footbridge', 'Hill path', 'Wildflowers', 'Bird count', 'Picnic stops', 'Tide times', 'Bus stop', 'Bench'])
        await pin('garden', await post('garden', body, orchard, 'person'), 'message');
      // Keep the message in the opening preview on both visits, even after
      // it has been read. Harbor separately exercises an off-page reply.
      const message = await post('garden', 'Meet by the plum trees.', orchard);
      const first = await post('harbor', 'Take the east path.', root);
      for (let n = 0; n < 32; n++) await post('harbor', 'Route note ' + n, first);
      const recent = await view('topic_messages', { topic_id: 'harbor', direction: 'before', limit: 30 });
      assert.equal(recent.items.length, 30);
      assert.ok(!recent.items.some(row => row.id === first));
      report.firstUnreadOutsideRecentPage = true;
      const question = 'Should we meet by the orchard gate?';
      const ask = await control({ method: 'agent_message', operation_id: 'garden-ask', topic_id: 'garden',
        sender: agent, whole_topic: true, body: question, post_args: { intent: 'ask', addressees: [actor],
          go_ahead: false, divergence_reason: 'Choose a meeting point.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: actor, text: question, options: ['Yes', 'No'], default: 'Yes', reason: null },
          ] } } });
      assert.equal(ask.status, 'committed', JSON.stringify(ask));
      await pin('garden', ask.result.message_id, 'dossier');
      await pin('harbor', root, 'dossier');
      await pin('garden', message, 'message');
      const press = button => phone ? button.tap() : button.click();
      const dock = page.locator('#things .things-sec[data-key=dossiers]');
      const section = dock.locator('.rail-pins'), buttons = section.locator('li button');
      // Keep the same document as we go from Field notes to Harbor to Orchard.
      // Reloading during each topic's follow-up reads interrupts them in WebKit.
      await page.goto(origin + '/?topic=trail');
      const open = async () => {
        await page.locator('body[data-ready=true]').waitFor();
        if (phone && !await page.locator('html[data-things-open]').count()) await page.locator('#things-open').tap();
        await dock.waitFor();
        if (!await dock.evaluate(el => el.open)) await press(dock.locator('.things-disclosure'));
        // KeyTree exposes every control in the open rail as a tree item.
        await section.getByRole('treeitem', { name: 'Show all 11', exact: true }).waitFor();
      };
      const focusedCard = (topic, id, highlight = false) => page.waitForFunction(({ topic, id, highlight }) => {
        const card = document.activeElement?.closest('.message-card');
        return new URL(location.href).searchParams.get('topic') === topic &&
          !document.querySelector('#reader[open]') && card?.dataset.id === id && card.getClientRects().length > 0 &&
          (!highlight || card.classList.contains('waiting-landing'));
      }, { topic, id, highlight });
      const pinRead = request => request.url() === origin + '/api/view' && request.method() === 'POST' &&
        request.postDataJSON().name === 'rail_pins';
      const whileChecking = async (limit, check) => {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route('**/api/view', async route => {
          if (pinRead(route.request())) await gate;
          await route.continue();
        });
        try {
          const [read, whisper] = await Promise.all([
            page.waitForRequest(pinRead),
            control({ method: 'agent_message', sender: actor, topic_id: 'quiet',
              operation_id: 'other-whisper-' + ++seq, whole_topic: true, body: 'Private trail check.',
              post_args: { addressees: [agent], whisper: true, divergence_reason: 'A separate check.' } }),
          ]);
          assert.equal(read.postDataJSON().args.limit, limit);
          assert.equal(whisper.status, 'committed', JSON.stringify(whisper));
          await dock.locator('.rail-pins[data-verifying][aria-busy=true]').waitFor();
          await check();
        } finally {
          release();
          await page.unrouteAll({ behavior: 'wait' });
        }
      };
      for (let visit = 0; visit < 2; visit++) {
        await open();
        assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
        assert.equal(await buttons.count(), 8);
        // Only Field notes has two standalone posts to group under Notices.
        // Later visits start in Orchard plans, where Pinned stands alone.
        if (visit === 0) {
          await dock.locator('[data-open-notices]').waitFor();
          assert.ok(await section.evaluate(node =>
            Boolean(node.compareDocumentPosition(node.parentElement.querySelector('[data-open-notices]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
        }
        assert.match(await buttons.first().getAttribute('aria-label'), /Meet by the plum trees/);
        assert.match(await buttons.nth(1).getAttribute('aria-label'), /Harbor route.*Harbor walks/);
        const ids = () => buttons.evaluateAll(rows => rows.map(row => JSON.parse(row.dataset.railPin)[2]));
        const before = await ids();
        assert.deepEqual(before.slice(0, 3), [message, root, ask.result.message_id]);
        assert.equal(await buttons.nth(1).locator('.open-dossier-title').textContent(), longName);
        const badge = buttons.nth(2).locator('.open-dossier-unread[data-signal=waiting]');
        await badge.waitFor();
        assert.equal(await badge.textContent(), '1');
        const more = section.locator('.rail-pins-more');
        await press(more);
        await buttons.nth(8).waitFor();
        assert.equal(await buttons.count(), 11);
        await section.getByRole('treeitem', { name: 'Show fewer', exact: true }).waitFor();
        // A tap can leave focus unringed. Reach Show fewer by keyboard.
        await buttons.last().focus();
        await page.keyboard.press('ArrowDown');
        assert.ok(await more.evaluate(button => document.activeElement === button), 'ArrowDown reaches Show fewer');
        await post('harbor', 'Trip update ' + visit, first);
        const expected = (await view('rail_pins')).items[1];
        await page.waitForFunction(n => document.querySelectorAll('#things .rail-pins li button')[1]
          ?.getAttribute('aria-label').includes(n + ' new'), expected.unread);
        assert.equal(await buttons.count(), 11);
        assert.ok(await more.evaluate(button => document.activeElement === button), 'reply must leave Enter on Show fewer');
        await page.keyboard.press('Enter');
        await section.getByRole('treeitem', { name: 'Show all 11', exact: true }).waitFor();
        assert.equal(await page.locator('#reader[open], #writing-body:visible').count(), 0);
        assert.deepEqual(await ids(), before);
        if (!visit) {
          await buttons.first().scrollIntoViewIfNeeded();
          report.dossierNameLength = longName.length;
          report.askCount = await badge.textContent();
          await page.screenshot({ path: out + '/' + label + '.png' });
          assert.equal(expected.oldest_unread.id, first);
        }
        const target = expected.oldest_unread?.id ?? root;
        if (!visit) {
          await press(more);
          await buttons.nth(10).waitFor();
          await buttons.first().focus();
          await page.keyboard.press('ArrowDown');
          assert.ok(await buttons.nth(1).evaluate(button => document.activeElement === button));
          const order = await ids();
          const geometry = () => dock.evaluate(async node => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const top = selector => node.querySelector(selector).getBoundingClientRect().top;
            return { topic: top('[data-open-dossier]'), notices: top('[data-open-notices]'),
              height: node.querySelector('.rail-pins').getBoundingClientRect().height };
          });
          const positions = report.whisper = { before: await geometry() };
          const samePlace = after => {
            for (const name of ['topic', 'notices', 'height'])
              assert.ok(Math.abs(positions.before[name] - after[name]) <= 1, name + ' jumped ' + JSON.stringify(positions));
          };
          await whileChecking(100, async () => {
            positions.during = await geometry();
            samePlace(positions.during);
            assert.equal(await section.locator('li[aria-hidden=true]:empty').count(), 11);
            assert.equal(await section.locator('button, a, [data-rail-pin], ul [aria-label], ul [title]').count(), 0);
            assert.equal(await section.locator('ul').textContent(), '');
            assert.ok(await section.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Enter');
            positions.enter = await geometry();
            samePlace(positions.enter);
            assert.equal(new URL(page.url()).searchParams.get('topic'), 'trail');
            assert.equal(await page.locator('#reader[open], #writing-body:visible').count(), 0);
            assert.ok(await section.evaluate(el => el === document.activeElement));
            await page.screenshot({ path: out + '/' + label + '-verifying.png' });
          });
          await buttons.nth(10).waitFor();
          positions.after = await geometry();
          samePlace(positions.after);
          assert.deepEqual(await ids(), order);
          assert.ok(await buttons.nth(1).evaluate(button => document.activeElement === button));
          await page.keyboard.press('Enter');
        } else await press(buttons.nth(1));
        await focusedCard('harbor', target);
        await open();
        // Once the topic is known, the shell drops the message from the URL.
        // Verify both the Reader's source request and its rendered reply.
        await Promise.all([
          page.waitForRequest(request => {
            if (request.url() !== origin + '/api/view' || request.method() !== 'POST') return false;
            const { name, args } = request.postDataJSON();
            return name === 'source' && (args.source_ref ?? args).id === message;
          }),
          press(buttons.first()),
        ]);
        const reader = page.locator('#reader[open]:not([data-editor-pending])');
        await reader.locator('#source-body').waitFor();
        assert.equal(new URL(page.url()).searchParams.get('topic'), 'garden');
        assert.match(await reader.locator('#source-body').textContent(), /Meet by the plum trees\.\s*$/);
        await press(reader.locator('#reader-close'));
        await page.locator('#reader[open]').waitFor({ state: 'hidden' });
        await focusedCard('garden', message);
        // In the current topic the pin jumps directly to the loaded card.
        // Move focus off that card first so an ignored press cannot pass.
        await open();
        assert.equal((await ids())[0], message);
        await buttons.first().focus();
        assert.ok(await buttons.first().evaluate(el => el === document.activeElement));
        await press(buttons.first());
        await focusedCard('garden', message, true);
        report.visits.push({ target, message, closeFocus: message, sameTopicFocus: message, highlighted: true });
      }
      await open();
      // Hold an ordinary badge refresh with the live controls still on
      // screen. Exercise both directions by pointer and then by keyboard.
      report.heldPresses = [];
      const more = section.locator('.rail-pins-more');
      const focused = () => more.evaluate(el => el === document.activeElement);
      for (const keyboard of [false, true]) for (const expand of [true, false]) {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const before = expand ? 'Show all 11' : 'Show fewer';
        const after = expand ? 'Show fewer' : 'Show all 11';
        await section.getByRole('treeitem', { name: before, exact: true }).waitFor();
        await page.route('**/api/view', async route => {
          if (pinRead(route.request())) await gate;
          await route.continue();
        });
        let keptFocus;
        try {
          const [read] = await Promise.all([
            page.waitForRequest(pinRead),
            post('harbor', 'Badge update ' + report.heldPresses.length, first),
          ]);
          assert.equal(read.postDataJSON().args.limit, expand ? 8 : 100);
          await dock.locator('.rail-pins[aria-busy=true]:not([data-verifying])').waitFor();
          assert.ok(await more.isEnabled());
          if (keyboard) {
            await buttons.last().focus();
            await page.keyboard.press('ArrowDown');
            assert.ok(await focused());
            await page.keyboard.press('Enter');
          } else await press(more);
          keptFocus = await focused();
          if (keyboard) assert.ok(keptFocus);
          assert.equal(await more.textContent(), before);
          assert.equal(await buttons.count(), expand ? 8 : 11);
        } finally {
          release();
          await page.unrouteAll({ behavior: 'wait' });
        }
        await section.getByRole('treeitem', { name: after, exact: true }).waitFor();
        assert.equal(await buttons.count(), expand ? 11 : 8);
        if (keptFocus) assert.ok(await focused(), 'held press must preserve button focus');
        if (keyboard && expand) await page.screenshot({ path: out + '/' + label + '-held.png' });
        report.heldPresses.push({ keyboard, before, after, keptFocus });
      }
      // Core caps names at 200. Keep the separate 300-character layout stress
      // capture out of the real-data screenshots and navigation assertions.
      const stressName = longName +
        ', trail conditions and public transport for walkers arriving at our stop before their first crossing';
      assert.equal(stressName.length, 300);
      const title = buttons.nth(1).locator('.open-dossier-title');
      await title.scrollIntoViewIfNeeded();
      await title.evaluate((el, text) => { el.textContent = text; }, stressName);
      assert.ok(await title.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
      await page.screenshot({ path: out + '/' + label + '-synthetic-300.png' });
      assert.equal(await title.textContent(), stressName);
      report.syntheticNameLength = stressName.length;

      // A real unpin on another client while verification is paused must
      // leave a visible keyboard path even when the last pin disappears.
      const ring = el => {
        const style = getComputedStyle(el);
        return el === document.activeElement && el.matches(':focus-visible') &&
          style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      };
      await buttons.nth(1).focus();
      await page.keyboard.press('ArrowUp');
      assert.ok(await buttons.first().evaluate(ring));
      await whileChecking(8, () => pin('garden', message, 'message', false));
      await page.waitForFunction(id => {
        const button = document.querySelector('#things .rail-pins li button');
        return button && JSON.parse(button.dataset.railPin)[2] === id && button === document.activeElement;
      }, root);
      assert.ok(await buttons.first().evaluate(ring));
      await page.screenshot({ path: out + '/' + label + '-next-pin.png' });
      await page.keyboard.press('ArrowDown');
      assert.ok(await buttons.nth(1).evaluate(ring));
      assert.equal(JSON.parse(await buttons.nth(1).getAttribute('data-rail-pin'))[2], ask.result.message_id);
      const remaining = await view('rail_pins', { limit: 100 });
      assert.equal(remaining.total, 10);
      // An ordinary untagged topic keeps only Dossiers visible. Other
      // views can have a following heading, covered in the unit test.
      assert.equal(await page.locator('#things .things-sec[data-key=dossiers] ~ .things-sec > summary:visible').count(), 0);
      const nextHeading = dock.locator(':scope > summary');
      await nextHeading.waitFor();
      await whileChecking(8, async () => {
        for (const row of remaining.items) await pin(row.topic_id, row.id, row.kind, false);
      });
      await section.waitFor({ state: 'hidden' });
      assert.equal((await view('rail_pins')).total, 0);
      assert.ok(await nextHeading.evaluate(ring));
      report.afterRemoval = { nextPin: root, arrowDown: ask.result.message_id,
        emptyHeading: await nextHeading.evaluate(el => el.parentElement.dataset.key) };
      await page.screenshot({ path: out + '/' + label + '-empty-pins.png' });
      assert.deepEqual(report.errors, []);
      report.passed = true;
    } catch (error) {
      report.failure = error.stack;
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
