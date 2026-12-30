import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, only] = process.argv.slice(2);
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const rows = [];
let browser;

try {
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (only && label !== only) continue;
    const row = { label, version: browser.version(), errors: [] };
    rows.push(row);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const phone = width === 390;
    let context, page;
    try {
      const facts = await control({ method: 'ready' });
      const { authority } = await control({ method: 'agent_view', actor: facts.actor, name: 'capabilities', args: {} });
      const post = async (id, body, parent) => {
        const receipt = await control({ method: 'agent_message', operation_id: id, sender: 'person', body,
          ...(parent ? { reply_to: parent } : { whole_topic: true }) });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const [other] = await control({ method: 'navigation_topics', topics: [{ id: 'pins-away', title: 'Another topic' }] });
      assert.equal(other.status, 'committed');
      const roots = [];
      for (const name of ['A map of the footpaths', 'Tide tables', 'Birdwatching stops',
        'The lighthouse lookout', 'Signs at each turn']) {
        roots.push(await post('pins-root-' + roots.length, name));
      }
      const opening = await control({ method: 'agent_message', operation_id: 'pins-map', sender: 'person',
        source: 'topic', body: 'Opening the waterfront trail', attachments: [{ name: 'Trail map.png', png: [60, 40] }] });
      assert.equal(opening.status, 'committed');
      roots.push(opening.result.message_id);
      const reply = await post('pins-reply', 'Where should we meet?', roots[5]);
      const child = await post('pins-child', 'Meet at the west gate.', reply);
      const long = 'Planning the first public walk along the restored waterfront';
      const name = await control({ method: 'stack_act', operation_id: 'pins-name', sender: facts.actor,
        kind: 'stack.name', message_id: roots[5], args: { name: long } });
      assert.equal(name.status, 'committed');
      context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
        colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
      await context.addInitScript(({ look, instance, actor }) => {
        localStorage.setItem('theseus-look', look);
        sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
        window.pinReadChecks = [];
        window.pinRequests = new Set();
        const fetchRead = window.fetch;
        window.fetch = function(url, options) {
          if (String(url).endsWith('/api/view')) {
            try {
              const { name, args } = JSON.parse(options?.body);
              window.pinReadChecks.push({ name, args, ready: document.body.dataset.ready === 'true' });
            } catch {}
          }
          const request = fetchRead.apply(this, arguments);
          if (String(url).endsWith('/api/command') || String(url).endsWith('/api/view')) {
            window.pinRequests.add(request);
            const done = () => {
              window.pinRequests.delete(request);
              window.pinIdleSince = performance.now();
            };
            request.then(done, done);
          }
          return request;
        };
      }, { look, instance: facts.instance_id, actor: facts.actor });
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      // Correlate WebKit's departing-document errors with actual cancelled
      // requests on that reload. A failed content command always fails the test.
      const viewURL = facts.origin + '/api/view', commandURL = facts.origin + '/api/command';
      let departing = null;
      page.on('pageerror', error => {
        const detail = error.stack?.split('\n')[0];
        if (engine === 'webkit' && departing && detail === 'Fetch API cannot load ' + viewURL + ' due to access control checks.')
          departing.views++;
        else if (engine === 'webkit' && departing && detail === 'Fetch API cannot load ' + commandURL + ' due to access control checks.')
          departing.commands++;
        else row.errors.push(error.message);
      });
      page.on('requestfailed', request => {
        const failure = request.failure()?.errorText;
        const cancelled = departing && (failure === 'cancelled' || failure === 'net::ERR_ABORTED');
        if (request.url() === commandURL) {
          const kind = request.postDataJSON()?.kind;
          if (cancelled && kind === 'performance.record') departing.timingReports++;
          else row.errors.push([kind, failure]);
        } else if (cancelled && request.url() === viewURL) departing.cancelledReads.push(request.postDataJSON()?.name);
      });
      const reload = async () => {
        // A fixture write can schedule more reads just as WebKit starts unloading.
        // Let the 160 ms Pins refresh and its follow-up requests settle first.
        await page.evaluate(() => { window.pinIdleSince = performance.now(); });
        await page.waitForFunction(() => !window.pinRequests.size && performance.now() - window.pinIdleSince >= 250);
        const report = departing = { views: 0, commands: 0, cancelledReads: [], timingReports: 0 };
        try { await page.reload(); } finally { departing = null; }
        (row.reloads ??= []).push(report);
        assert.ok(!report.views || report.cancelledReads.length, 'WebKit confirmed a cancelled read on this reload');
        assert.ok(report.commands <= report.timingReports, 'only a timing report may be cancelled on reload');
      };
      const target = facts.origin + '/?topic=t1';
      const strip = page.locator('#topic-pins');
      const rowsShowing = strip.locator('.topic-pin:not([hidden])');
      const title = text => strip.getByRole('button', { name: text });
      const wantRows = count => page.waitForFunction(count =>
        document.querySelectorAll('#topic-pins:not([hidden]) .topic-pin:not([hidden])').length === count, count);
      const press = button => phone ? button.tap() : button.click();
      const opened = (id = 't1') => page.waitForFunction(id => document.body?.dataset.ready === 'true' &&
        new URL(location.href).searchParams.get('topic') === id &&
        window.pinReadChecks.some(call => call.name === 'topic_pins' && call.args.topic_id === id), id);
      const measure = async () => {
        const calls = await page.evaluate(() => window.pinReadChecks);
        const summary = calls.findIndex(call => call.name === 'topic_pins' && call.args.topic_id === 't1');
        assert.ok(summary >= 0 && calls[summary].ready, 'Pins wait for the reply box');
        assert.ok(!calls.some(call => call.name === 'topic_messages' && call.args.dossier_branch), 'no eager branch reads');
        return { opening: calls.filter(call => !call.ready).map(call => call.name),
          summaries: calls.filter(call => call.name === 'topic_pins').length };
      };
      const roundTrip = async count => {
        const before = await page.evaluate(() => window.pinDocument = crypto.randomUUID());
        for (const id of ['pins-away', 't1']) {
          if (phone) await page.locator('#rail-open').tap();
          const link = page.locator(`#outline a[data-topic-id="${id}"]`);
          await link.waitFor();
          await page.evaluate(() => { window.pinReadChecks.length = 0; });
          await press(link);
          await opened(id);
          assert.equal(await page.evaluate(() => window.pinDocument), before, 'in-place topic switch');
          if (id === 'pins-away') assert.equal(await strip.isVisible(), false, 'pins stay in their own topic');
        }
        await wantRows(count);
        return measure();
      };
      await page.goto(target);
      await opened();
      assert.equal(await strip.isVisible(), false, 'an empty strip takes no space');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
      row.emptyReads = await measure();
      row.emptySwitch = await roundTrip(0);

      const stack = page.locator(`#messages .reply-stack[data-dossier="${roots[5]}"]`);
      const menuButton = stack.getByRole('button', { name: 'More for this dossier', exact: true });
      if (phone) {
        const card = stack.locator('.message-card:visible').last();
        await card.locator('.message-author').tap();
        await card.and(page.locator('.lit')).waitFor();
      } else await menuButton.focus();
      await press(menuButton);
      const menu = page.getByRole('menu', { name: 'This dossier', exact: true });
      const whole = menu.getByRole('menuitem', { name: 'Whole dossier', exact: true });
      await whole.waitFor();
      await page.screenshot({ path: out + '/' + label + '-menu.png' });
      await press(whole);
      await wantRows(1);
      await press(title(new RegExp(long)));
      await strip.getByText('Meet at the west gate.', { exact: true }).waitFor();
      await press(strip.locator('.topic-pin-fold:visible'));
      await strip.getByText('Meet at the west gate.', { exact: true }).waitFor({ state: 'detached' });

      const childCard = stack.locator(`.message-card[data-id="${child}"]:visible`);
      const bar = page.locator('.message-bar:visible');
      for (const [name, count] of [['Pin to top', 2], ['Unpin', 1]]) {
        const preview = childCard.locator('.message-preview');
        if (phone) {
          if (!await childCard.evaluate(el => el.classList.contains('lit')) || !await bar.count()) await childCard.locator('.message-author').tap();
        } else await preview.hover();
        await press(bar.locator('[data-act=more]'));
        const palette = page.locator('.message-menu-list:visible');
        const action = palette.locator('[data-menu-key=pin-message]');
        await action.waitFor();
        assert.equal(await action.getAttribute('aria-label'), name);
        assert.equal(await palette.locator('[data-menu-key=pin-dossier],[data-menu-key=pin-cover]').count(), 0);
        if (count === 2) await page.screenshot({ path: out + '/' + label + '-reply-menu.png' });
        await press(action);
        await wantRows(count);
        assert.equal(await title(/Meet at the west gate/).count(), count - 1);
      }

      const { authority_id, authority_epoch } = authority;
      const command = async (kind, target, args, expected = {}) => {
        const reply = await page.request.post(facts.origin + '/api/command', {
          headers: { Authorization: 'Bearer ' + facts.token, Origin: facts.origin },
          data: { v: 1, operation_id: kind + '-' + Math.random(), instance_id: facts.instance_id, kind, target, args,
                  expected: { authority: { authority_id, authority_epoch }, ...expected } },
        });
        const result = await reply.json();
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result;
      };
      const set = (id, kind) => command('topic_pin.set', { topic_id: 't1', message_id: id }, { kind, pinned: true });

      const cover = await control({ method: 'stack_act', operation_id: 'pins-cover', sender: facts.actor,
        kind: 'stack.cover', message_id: roots[5], args: { nature: 'Question', stands: 'The west gate opens at nine. Bring a trail map.' } });
      assert.equal(cover.status, 'committed');
      await set(roots[5], 'cover');
      await set(reply, 'message');
      const reminder = await control({ method: 'agent_message', operation_id: 'pins-reminder',
        reply_to: reply, reply_without_quote: 'A trail update.', body: 'The footbridge is open again.', read: true });
      assert.equal(reminder.status, 'committed');
      await control({ method: 'mark', operation_id: 'pins-unread', message_ids: [reminder.result.message_id], marked: true });
      await reload();
      await wantRows(3);
      assert.equal(await rowsShowing.nth(2).locator('.topic-pin-unread').innerText(), '1 new');
      await strip.scrollIntoViewIfNeeded();
      await page.screenshot({ path: out + '/' + label + '-three.png' });
      await press(rowsShowing.nth(1).locator('.topic-pin-open'));
      // The compact cover leads with one sentence. Deep dive holds the full status.
      await press(strip.locator('.topic-pin-cover .cover-deep-toggle'));
      await strip.getByText('The west gate opens at nine. Bring a trail map.', { exact: true }).waitFor();
      const inset = await strip.locator('.topic-pin-cover > .dossier-cover').evaluate(sheet => {
        const style = getComputedStyle(sheet);
        return Math.min(parseFloat(style.paddingInlineStart), parseFloat(style.paddingBlockStart));
      });
      assert.ok(inset >= 8, 'cover text has space inside its own background');
      assert.equal(await strip.locator('[data-pin-message]').count(), 0, 'cover alone cannot report message sightings');
      await page.screenshot({ path: out + '/' + label + '-cover.png' });
      await press(strip.locator('.topic-pin-fold:visible'));
      const dossierButton = rowsShowing.first().locator('.topic-pin-open');
      await press(dossierButton);
      const dossier = rowsShowing.first().locator('.topic-pin-panel');
      const opener = dossier.locator(`[data-pin-message="${roots[5]}"]`);
      await opener.getByText('Opening the waterfront trail', { exact: true }).waitFor();
      const link = opener.getByRole('link', { name: 'Open message in topic ›' });
      assert.equal(new URL(await link.getAttribute('href'), target).searchParams.get('message'), roots[5]);
      assert.ok(await dossier.locator('.topic-pin-cover').isVisible());
      await page.screenshot({ path: out + '/' + label + '-whole.png' });
      await press(dossier.locator('.topic-pin-fold'));
      await press(title(/Where should we meet\?/));
      const footer = strip.getByRole('link', { name: '2 replies · Open in topic ›', exact: true });
      await footer.waitFor();
      assert.deepEqual(await strip.locator('[data-pin-message]').evaluateAll(cards => cards.map(c => c.dataset.pinMessage)), [reply]);
      await press(strip.locator('.topic-pin-fold:visible'));
      for (const root of roots.slice(0, 4)) await set(root, 'dossier');
      await reload();
      await wantRows(5);
      row.sevenReads = await measure();
      row.sevenSwitch = await roundTrip(5);
      for (const reading of [row.emptyReads, row.sevenReads, row.emptySwitch, row.sevenSwitch]) {
        assert.equal(reading.summaries, 1, 'one Pins summary on open');
      }
      assert.equal(await rowsShowing.count(), 5);
      assert.equal(await strip.locator('[title]').count(), 0);
      await strip.scrollIntoViewIfNeeded();
      await page.screenshot({ path: out + '/' + label + '-folded.png' });
      await press(strip.getByRole('button', { name: '+2 more', exact: true }));
      await wantRows(7);
      const size = await rowsShowing.first().locator('.topic-pin-open').boundingBox();
      row.rowHeight = size.height;
      if (phone) assert.ok(size.height >= 44);
      assert.equal(await rowsShowing.first().locator('.topic-pin-kind').count(), 0);
      await page.screenshot({ path: out + '/' + label + '.png' });

      const edited = await command('message.edit', { message_id: reply }, { body: 'Meet outside the west gate' }, { message_revision: 1 });
      assert.equal(edited.result.message_revision ?? edited.result.revision, 2);
      await press(title(/Meet outside the west gate/));
      await footer.waitFor();
      await strip.locator(`[data-pin-message="${reply}"]`).getByText('Meet outside the west gate', { exact: true }).waitFor();
      await press(dossierButton);
      const dossierChild = dossier.locator(`[data-pin-message="${child}"]`);
      await dossierChild.getByText('Meet at the west gate.', { exact: true }).waitFor();
      await command('message.retract', { message_id: child }, {});
      await dossierChild.getByText('Retracted message', { exact: true }).waitFor();
      await press(dossier.locator('.topic-pin-fold'));
      assert.equal(await strip.locator(`[data-pin-message="${child}"]`).count(), 0);

      await command('message.retract', { message_id: reply }, {});
      await press(strip.locator('.topic-pin-fold:visible'));
      const retracted = title(/Retracted message/);
      await retracted.waitFor();
      assert.equal(await title(/Meet outside the west gate/).count(), 0);
      await retracted.focus();
      await page.keyboard.press('Delete');
      await retracted.waitFor({ state: 'detached' });
      const pins = await control({ method: 'agent_view', actor: facts.actor, name: 'topic_pins', args: { topic_id: 't1' } });
      assert.equal(pins.pins.length, 6);
      // A split keeps the message pin and its count without expanding into a dossier.
      const joined = roots[4];
      const sign = await post('pins-sign', 'Turn left at the bridge.', joined);
      const join = async into => {
        const receipt = await control({ method: 'stack_act', operation_id: into ? 'pins-join' : 'pins-split',
          sender: facts.actor, kind: 'stack.join', message_id: joined, args: { into } });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      };
      await join(roots[0]);
      await set(joined, 'message');
      await reload();
      await press(strip.getByRole('button', { name: '+2 more', exact: true }));
      const pinned = title(/Signs at each turn/);
      const signReply = strip.locator(`[data-pin-message="${sign}"]`);
      const signFooter = strip.getByRole('link', { name: '1 reply · Open in topic ›', exact: true });
      await press(pinned);
      await signFooter.waitFor();
      assert.equal(await signReply.count(), 0);
      await join(null);
      await pinned.and(strip.locator('[aria-expanded="false"]')).waitFor();
      for (let i = 0; i < 2; i++) {
        await press(pinned);
        await signFooter.waitFor();
        assert.deepEqual(await strip.locator('[data-pin-message]').evaluateAll(cards => cards.map(c => c.dataset.pinMessage)),
          [joined]);
        await press(strip.locator('.topic-pin-fold:visible'));
        await signFooter.waitFor({ state: 'detached' });
      }
      const preferences = await control({ method: 'agent_view', actor: facts.actor, name: 'capabilities', args: {} });
      await command('dossier_order.set', {}, { enabled: true }, { order_revision: preferences.steady_dossier_order.revision });
      await reload();
      await page.locator('#messages[data-single-dossier-view]').waitFor();
      await wantRows(5);
      for (const [index, chosen] of [[2, roots[0]], [0, roots[5]]]) {
        await rowsShowing.nth(index).locator('.topic-pin-open').press('Shift+F10');
        await press(page.getByRole('menuitem', { name: 'Open in topic' }));
        const center = page.locator(`#messages .reply-stack[data-center-dossier][data-dossier="${chosen}"]:visible`);
        await center.waitFor();
        const bounds = await strip.boundingBox();
        const card = await center.boundingBox();
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= card.y && card.y < 900,
          'Both the pins and the chosen dossier opening are in view');
      }
      await page.screenshot({ path: out + '/' + label + '-center.png' });
      row.oneDossier = true;
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack;
      if (page) row.diagnostic = await page.evaluate(() => ({
        reads: window.pinReadChecks?.map(call => call.name), strip: document.querySelector('#topic-pins')?.innerText,
        menu: [...document.querySelectorAll('[role=menu]')].map(node => node.innerText),
        stacks: [...document.querySelectorAll('#messages .reply-stack')].map(node => node.dataset.dossier),
      })).catch(() => null);
      if (page) await page.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
      throw error;
    } finally {
      await context?.close();
      fixture.stdin.end();
      row.fixtureExit = await exit;
      assert.deepEqual(row.fixtureExit, { code: 0, signal: null });
      assert.equal(errors(), '');
    }
  }
} finally {
  await browser?.close();
  await writeFile(out + '/results.json', JSON.stringify({ head, rows, browserClosed: browser ? !browser.isConnected() : null }, null, 2));
}
