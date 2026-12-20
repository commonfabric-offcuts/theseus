import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { checkWheelhouseLabels } from './wheelhouse_labels.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse-heartbeat.mjs', 'wheelhouse-activity.mjs', 'wheelhouse.css', 'app.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const other = 'p-' + '1'.repeat(32);
  await control({ method: 'second_reader', actor_id: other, workspace_id: 'w1' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  await control({ method: 'coordinator', operation_id: 'trail-coordinator', coordinator: agent });
  const target = 'The trail map reaches every ranger before the morning briefing.';
  for (const [kind, args] of [['target.propose', { text: target + '\nCheck again on Friday.' }],
    ['check.define', { check: { check_id: 'map', name: 'Map delivery', kind: 'pass', source: 'reported', position: 1, group_name: 'Checks' } }]]) {
    const receipt = await control({ method: 'targets', kind, args, operation_id: crypto.randomUUID() });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  await control({ method: 'targets', kind: 'release', operation_id: 'trail-release', record: {
    release: 127, commit: 'a'.repeat(40), items: [], source: 'backfill',
    deployed_at: new Date(Date.now() - 7 * 3600000).toISOString().replace(/\.\d{3}Z$/, '+00:00') } });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390, 1440]) for (const look of ['black', 'paper']) {
    const phone = width === 390, topic = `trail-${look}-${width}`;
    const nearby = topic + '-weather';
    const title = 'Week of Dec 14 • Trail plans';
    const [seed, weather] = await control({ method: 'navigation_topics', topics: [
      { id: topic, title, participants: [agent, other] },
      { id: nearby, title: 'Weather', participants: [agent] },
    ] });
    assert.equal(seed.status, 'committed');
    assert.equal(weather.status, 'committed');
    const forecast = await control({ method: 'agent_pulse', operation_id: crypto.randomUUID(),
      topic_id: nearby, sender: agent, revision: 0, args: { headline: 'Clear skies this weekend.' } });
    assert.equal(forecast.status, 'committed', JSON.stringify(forecast));
    const ago = hours => Math.floor(Date.now() - hours * 3600000);
    const reports = [];
    for (const hours of [22, 19, 18, 18, 15, 12, 11, 11, 11, 10, 9, 6, 6, 6]) {
      const post = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
        topic_id: topic, sender: 'person', whole_topic: true, read: true, at_ms: ago(hours),
        body: 'Trail conditions at the ridge, ' + hours + ' hours ago.' });
      assert.equal(post.status, 'committed', JSON.stringify(post));
      reports.push(post.result.message_id);
    }
    const act = async (message_id, kind, args) => {
      const receipt = await control({ method: 'stack_act', operation_id: crypto.randomUUID(), sender: agent, message_id, kind, args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    };
    const ask = async (text, permission = false, reader = actor) => {
      const receipt = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
        topic_id: topic, sender: agent, body: text, whole_topic: true, read: reader !== actor, at_ms: ago(permission ? 0 : 4.5),
        post_args: { intent: 'ask', addressees: [reader], go_ahead: permission, divergence_reason: 'Separate trail decision.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: reader, text, options: permission ? [] : ['North', 'South'], default: permission ? null : 'North', reason: permission ? 'The rangers need your approval.' : null },
          ] } } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    let revision = 0;
    const update = async (headline, moves = []) => {
      const receipt = await control({ method: 'agent_pulse', operation_id: crypto.randomUUID(), topic_id: topic,
        sender: agent, revision, args: { headline, moves } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      revision = receipt.result.revision;
    };
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1100 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(9000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const caught = page.locator('#messages .one-dossier-caught-up'), card = page.locator('#messages .wheelhouse');
    const center = id => page.locator(`#messages [data-center-dossier][data-dossier="${id}"]`);
    const press = button => phone ? button.tap() : button.click();
    const request = card.getByRole('button', { name: 'Update now', exact: true });
    const dots = card.locator('.wh-update .item-waiting');
    const revisions = [];
    let saveGate;
    // Register once for this page. Removing a route while its request is
    // resuming can let the browser handle the same request twice.
    await page.route('**/api/command', async route => {
      if (saveGate && route.request().postDataJSON()?.kind === 'topic.pulse_cadence') {
        saveGate.arrived = true;
        await saveGate.promise;
      }
      await route.continue();
    });
    page.on('request', entry => {
      if (new URL(entry.url()).pathname !== '/api/command') return;
      const command = entry.postDataJSON();
      if (command?.kind === 'topic.pulse_refresh') revisions.push(command.expected.pulse_revision);
    });
    const shot = phase => page.screenshot({ path: join(out, `${topic}-${phase}.png`), animations: 'disabled' });
    const putAway = async id => {
      await press(caught.locator('[data-dossier-arrival]'));
      await center(id).waitFor();
      assert.equal(await card.count(), 0);
      await page.locator('#topic-target').waitFor();
      await press(center(id).locator('button[data-center-put-away]'));
    };
    try {
      await page.goto(origin + '/?topic=' + topic);
      await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
      await verifyPencilBuild(page, build);
      await card.locator('.wh-empty').waitFor();
      const chip = card.locator('.wh-heartbeat');
      const menu = card.getByRole('menu', { name: 'Keep this Wheelhouse current' });
      const choice = name => menu.getByRole('menuitemradio', { name });
      // Measure the live menu and card in one frame across freshness repaints.
      const fits = async () => {
        const bounds = await page.evaluate(() => {
          const el = document.querySelector('#messages .wheelhouse .wh-heartbeat-menu');
          const box = el.getBoundingClientRect(), outer = el.closest('.wheelhouse').getBoundingClientRect();
          const chip = el.closest('.wheelhouse').querySelector('.wh-heartbeat').getBoundingClientRect();
          return [el.clientWidth - el.scrollWidth, box.left - outer.left, outer.right - box.right,
            outer.bottom - box.bottom, box.top - chip.bottom, innerHeight - box.bottom];
        });
        assert.ok(bounds.every(gap => gap >= 0), JSON.stringify(bounds));
      };
      await card.getByRole('button', { name: /Wheelhouse updates · By hand/ }).waitFor();
      await shot('empty');
      await press(chip);
      await choice('By hand').waitFor();
      await fits();
      assert.equal(await choice('By hand').getAttribute('aria-checked'), 'true');
      await press(card.locator('.wh-mark'));
      await menu.waitFor({ state: 'detached' });
      // The initial live reread can replace the whole card. Measure the
      // mounted button and its glyph together, in the same browser frame.
      const size = await page.waitForFunction(() => {
        const el = document.querySelector('#messages .wheelhouse .wh-update');
        if (!el?.getClientRects().length) return null;
        const { width, height } = el.getBoundingClientRect();
        return [width, height, el.querySelector('svg')?.getAttribute('width')];
      });
      assert.deepEqual(await size.jsonValue(), [36, 36, '15']);
      await press(request);
      await dots.waitFor();
      await shot('empty-waiting');
      await checkWheelhouseLabels(card);
      assert.equal((await api.view('topic_pulse', { topic_id: topic })).refresh.pending, true);
      const headline = 'The footbridge is open again and two trail decisions are ready for you.';
      await update(headline);
      await card.getByText(headline, { exact: true }).waitFor();
      const header = await card.locator('.wh-top').evaluate(top => {
        const mark = top.querySelector('.wh-mark'), title = top.querySelector('.wh-title');
        const lines = el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
        return { mark: lines(mark), title: lines(title), text: title.textContent,
          truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
          fits: top.scrollWidth <= top.clientWidth };
      });
      assert.deepEqual(header, { mark: 1, title: 1, text: '· ' + title, truncated: phone, fits: true });
      await request.waitFor();
      const secondTab = phone ? null : await context.newPage();
      try {
        if (secondTab) {
          secondTab.setDefaultTimeout(9000);
          secondTab.on('pageerror', error => errors.push(error.message));
          await secondTab.goto(page.url());
          await secondTab.locator('.wheelhouse .wh-update svg').waitFor();
          await page.bringToFront();
        }
        if (phone) await press(request);
        else {
          // Return belongs to the composer until a keyboard user sees a ring.
          const tab = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
          if (await request.evaluate(el => el === document.activeElement)) await page.keyboard.press('Shift+' + tab);
          for (let i = 0; i < 60 && !await request.evaluate(el => el.matches(':focus-visible')); ++i)
            await page.keyboard.press(tab);
          assert.ok(await request.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
          await page.keyboard.press('Enter');
        }
        await dots.waitFor();
        if (secondTab) {
          await secondTab.bringToFront();
          await secondTab.locator('.wheelhouse .wh-update .item-waiting').waitFor();
          await page.bringToFront();
        }
        const pending = (await api.view('topic_pulse', { topic_id: topic })).refresh;
        assert.ok(pending.pending && pending.requested_ms);
        if (!phone) {
          assert.ok(await card.locator('.wh-update').evaluate(el => el === document.activeElement));
          await page.keyboard.press('Enter');
        }
        await update(headline);
        assert.equal(revision, 1);
        assert.deepEqual((await api.view('topic_pulse', { topic_id: topic })).refresh, pending);
        assert.deepEqual(revisions, [0, 1]);
        await dots.waitFor();
        await shot('card-waiting');
      } finally { await secondTab?.close(); }
      assert.equal(await page.locator('#topic-target').isVisible(), false);
      assert.equal(await card.locator('.wh-goal').evaluate(el => el.firstChild.textContent), target);
      assert.equal(await card.locator('.wh-checks').textContent(), '1 not run yet');
      assert.equal(await card.locator('.wh-wait').count(), 0);
      const missing = card.locator('.wh-missing'), steps = card.locator('.wh-step');
      assert.equal(await steps.count(), 0);
      assert.equal(await missing.textContent(), '15 dossiers have no next step');
      await shot('no-waits');
      for (const [name, now, next] of [
        ['Storm cleanup', 'Move the branches.', 'Reopen the hillside path.'],
        ['North footbridge', 'Check the guardrail before walkers cross the bridge.', ''],
        ['Ranger briefing', 'Draft the route.', 'Print the new trail map for the gate.'],
      ]) {
        const id = reports.shift();
        await act(id, 'stack.name', { name });
        await act(id, 'stack.cover', { nature: 'Build', sections: {
          how: `| Slot | Work |\n| --- | --- |\n| Now | ${now} |\n| Next | ${next} |`,
        } });
      }
      const theirs = await ask('Which campsite should we use?', false, other);
      await act(theirs, 'stack.name', { name: 'Overnight stop' });
      const first = await ask('Which trail should we mark first?');
      await act(first, 'stack.name', { name: 'Trail markers' });
      await putAway(first);
      await card.locator('.wh-wait').waitFor();
      const second = await ask('Send the new map to the rangers?', true);
      await act(second, 'stack.name', { name: 'Map delivery' });
      await putAway(second);
      const moves = [
        { root_id: second, words: 'The map is ready to send to the rangers for tomorrow’s briefing.' },
        { root_id: first, words: 'The north trail reopened at noon after the team cleared the last fallen tree.' },
      ];
      await update(headline, moves);
      await request.waitFor();
      assert.equal((await api.view('topic_pulse', { topic_id: topic })).refresh.pending, false);
      await card.locator('.wh-move').nth(1).waitFor();
      await card.locator('.wh-wait').nth(1).waitFor();
      await card.locator('.cover-answer[data-answer="yes"]').waitFor();
      await card.locator('.wh-person').waitFor();
      assert.equal(await card.locator('.wh-word').textContent(), 'Not on target yet');
      assert.equal(await card.locator('.wh-counts .wh-box').count(), 3);
      assert.equal(await card.locator('.wh-graph circle').count(), 3);
      assert.equal(await card.locator('.wh-graph [stroke-dasharray]').count(), 1);
      assert.doesNotMatch(await card.innerText(), /pulse/i);
      const projection = await api.view('topic_pulse', { topic_id: topic });
      assert.equal(projection.course.length, 5);
      assert.equal(projection.course_missing, 12);
      assert.equal(await missing.textContent(), '12 dossiers have no next step');
      const labels = await card.locator('h4').allTextContents();
      const waitsAt = labels.indexOf('Waiting on you · 2');
      assert.deepEqual(labels.slice(waitsAt, waitsAt + 3),
        ['Waiting on you · 2', 'Course · next steps', 'Log · latest moves']);
      const course = await steps.evaluateAll(rows => rows.map(row => {
        const { searchParams } = new URL(row.href);
        const words = row.querySelector('.wh-step-words');
        return { topic: searchParams.get('topic'), id: searchParams.get('message'), text: row.textContent,
          marker: getComputedStyle(row, '::before').content, fits: words.scrollWidth <= words.clientWidth + 1 };
      }));
      assert.deepEqual(course, projection.course.map(step => ({
        topic, id: step.root_id, fits: true, marker: step.source === 'wait' ? '""' : '"→"',
        text: step.title + ' · ' + (step.source === 'wait' ? 'waits on ' + (step.waits_on === actor ? 'you' : 'Cynthia') + ': ' : '') + step.next,
      })));
      assert.equal(await card.locator('.wh-step-wait').count(), 3);
      const north = card.locator('button[data-option="North"]');
      await north.waitFor();
      await checkWheelhouseLabels(card);
      assert.equal((await north.boundingBox()).height, 30);
      const log = await card.locator('.wh-move-words').evaluateAll(rows => rows.map(row => ({
        text: row.textContent, fits: row.scrollWidth <= row.clientWidth + 1 && row.scrollHeight <= row.clientHeight + 1,
        wrapped: row.offsetHeight > parseFloat(getComputedStyle(row).fontSize) * 2,
      })));
      for (const [index, move] of moves.entries()) {
        assert.ok(log[index].text.endsWith(move.words));
        assert.ok(log[index].fits && (!phone || log[index].wrapped), 'The full Log move must be readable on the card');
      }
      for (let round = 0; round < 2; ++round) {
        await press(chip);
        await choice('By hand').waitFor();
        if (phone) await press(choice('After activity'));
        else {
          await page.keyboard.press('ArrowDown');
          // A live cadence read may replace the menu while restoring the focused choice.
          await choice('After activity').and(page.locator(':focus')).waitFor();
          await page.keyboard.press('Enter');
        }
        await card.getByRole('button', { name: /After activity · hourly/ }).waitFor();
        await card.locator('.wh-next time').waitFor();
        assert.match(await card.locator('.wh-next').textContent(), /^Next update after new activity, not before /);
        await press(chip);
        await choice('After activity').waitFor();
        assert.equal(await choice('After activity').getAttribute('aria-checked'), 'true');
        assert.match(await menu.locator('.wh-writer').textContent(), /coordinator/);
        assert.doesNotMatch(await menu.textContent(), /pulse|· change/i);
        assert.equal(await chip.locator('svg').getAttribute('width'), '15');
        await fits();
        await checkWheelhouseLabels(card);
        await shot('schedule');
        if (!phone) {
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'detached' });
          assert.ok(await chip.evaluate(el => el === document.activeElement));
          await press(chip);
        }
        // Keep the real command pending while trying the chip again.
        const sizeOfChip = () => chip.evaluate(el => [el.offsetWidth, el.offsetHeight]);
        const beforeSave = await sizeOfChip();
        saveGate = Promise.withResolvers();
        try {
          await press(choice('Every morning'));
          await card.getByRole('button', { name: 'Saving Wheelhouse schedule…' }).waitFor();
          await checkWheelhouseLabels(card);
          assert.equal(await chip.getAttribute('aria-disabled'), 'true');
          assert.ok(await chip.evaluate(el => Number(getComputedStyle(el).opacity) < 1));
          assert.deepEqual(await sizeOfChip(), beforeSave);
          if (phone) await chip.tap({ force: true });
          else {
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
          }
          assert.equal(await menu.count(), 0);
          assert.equal(await chip.getAttribute('aria-expanded'), 'false');
          if (!round) await shot('saving');
          assert.ok(saveGate.arrived, 'the schedule request reached the paused route');
        } finally {
          saveGate.resolve();
          saveGate = null;
        }
        await card.getByText('Next update at 7 AM Pacific if anything moved').waitFor();
        await checkWheelhouseLabels(card);
        await press(chip);
        await press(choice('By hand'));
        await card.locator('.wh-next').filter({ hasText: 'Updates by hand' }).waitFor();
        assert.equal((await api.view('topic_pulse', { topic_id: topic })).heartbeat.revision, 3 * (round + 1));
      }
      await press(chip);
      await press(choice('After activity'));
      await card.locator('.wh-next time').waitFor();
      await shot('card');
      // A late activity read can replace the card while Playwright scrolls
      // it for either preview. Reacquire only a detached target, once.
      const preview = async action => {
        try { await action(); } catch (error) {
          if (!error.message.includes('Element is not attached to the DOM')) throw error;
          await action();
        }
      };
      await preview(() => missing.scrollIntoViewIfNeeded());
      assert.equal(await missing.textContent(), '12 dossiers have no next step');
      await shot('course');
      // The card lives inside a scrolling pane. Give it enough vertical room
      // for a complete preview without changing the width under test.
      const viewport = page.viewportSize();
      await page.setViewportSize({ width, height: Math.ceil((await card.boundingBox()).height) + 650 });
      await preview(() => card.screenshot({ path: join(out, `${topic}-whole.png`), animations: 'disabled' }));
      await page.setViewportSize(viewport);
      const longer = 'The team repaired the bridge and marked the eastern approach, but the rangers need your approval to send the map before tomorrow’s briefing.';
      await north.focus();
      await update(longer, moves);
      await card.getByText(longer, { exact: true }).waitFor();
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
      assert.equal(await north.evaluate(el => el === document.activeElement), true);
      await shot('long');
      const dock = page.locator('#open-dossiers-popup[open]');
      const step = steps.filter({ hasText: 'Map delivery' });
      await step.focus();
      await update(headline, moves);
      await card.getByText(headline, { exact: true }).waitFor();
      assert.equal(await step.evaluate(el => el === document.activeElement), true);
      for (let pass = 0; pass < 2; pass++) {
        await press(missing);
        await dock.locator(`button[data-open-dossier="${first}"]`).waitFor();
        await page.keyboard.press('Escape');
        await dock.waitFor({ state: 'hidden' });
        if (phone) await step.tap();
        else await step.press('Enter');
        await center(second).waitFor();
        assert.equal(await card.count(), 0);
        await press(center(second).locator('button[data-center-put-away]'));
        await step.waitFor();
      }
      for (const [index, id] of [[1, first], [0, second]]) {
        await press(card.locator('.wh-move').nth(index));
        await center(id).waitFor();
        assert.equal(await card.count(), 0);
        await press(center(id).locator('button[data-center-put-away]'));
      }
      await press(north);
      await north.locator('[data-answer-mark=saved]').waitFor();
      await north.waitFor({ state: 'detached' });
      await press(card.locator('.cover-answer[data-answer="yes"]'));
      await card.locator('.cover-answer-status[data-answer-status=saved]').waitFor({ state: 'attached' });
      await card.locator('.wh-wait').waitFor({ state: 'detached' });
      await checkWheelhouseLabels(card);
      const latest = await api.view('topic_pulse', { topic_id: topic });
      assert.deepEqual(latest.asks, []);
      assert.deepEqual(await card.locator('.wh-step-wait').allTextContents(), ['Overnight stop · waits on Cynthia: Which campsite should we use?']);
      const switchTopic = async id => {
        if (phone) await press(page.locator('#rail-open'));
        const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
        const toggle = outcome.locator('.ol-disclosure');
        if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
        await press(outcome.locator(`a[data-topic-id="${id}"]`));
        await page.waitForURL(url => url.searchParams.get('topic') === id);
      };
      await switchTopic(nearby);
      await card.getByText('Clear skies this weekend.').waitFor();
      assert.equal(await steps.count(), 0);
      assert.equal(await missing.textContent(), '1 dossier has no next step');
      await act(weather.result.message_id, 'stack.cover', { nature: 'Check', sections: {
        how: '| Slot | Work |\n| --- | --- |\n| Now | Check the wind. |\n| Next | |',
      } });
      await steps.filter({ hasText: 'Check the wind.' }).waitFor();
      assert.equal(await missing.count(), 0);
      await switchTopic(topic);
      await steps.filter({ hasText: 'Overnight stop' }).waitFor();
      const third = await ask('Post the map at the gate?', true);
      await putAway(third);
      const permission = card.locator('.cover-answer[data-answer="yes"]');
      await permission.waitFor();
      const changed = 'Post the map at the ranger station instead?';
      const edit = await control({ method: 'agent_edit', operation_id: crypto.randomUUID(),
        sender: agent, message_id: third, body: changed });
      assert.equal(edit.status, 'committed', JSON.stringify(edit));
      await permission.waitFor({ state: 'detached' });
      await card.locator('.wh-question').filter({ hasText: changed }).waitFor();
      await card.locator('.wh-open').waitFor();
      assert.deepEqual(errors, []);
      console.log(topic, 'passed');
    } catch (error) {
      await shot('failed');
      console.error('Update requests', revisions, 'current mark', (await api.view('topic_pulse', { topic_id: topic })).refresh);
      console.error(topic, await caught.allTextContents(), await card.allTextContents(), errors);
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
