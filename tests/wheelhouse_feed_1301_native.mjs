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
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse-heartbeat.mjs', 'wheelhouse-activity.mjs', 'wheelhouse.css', 'open-dossiers.mjs']);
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
    kind: 'dossier_order.set', target: {}, args: { enabled: false },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  const target = 'The trail map reaches every ranger before the morning briefing.';
  for (const [kind, args] of [['target.propose', { text: target + '\nCheck again on Friday.' }],
    ['check.define', { check: { check_id: 'map', name: 'Map delivery', kind: 'pass', source: 'reported', position: 1, group_name: 'Checks' } }]]) {
    const receipt = await control({ method: 'targets', kind, args, operation_id: crypto.randomUUID() });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, topic = `trail-${look}-${width}`;
    const nearby = topic + '-weather';
    const title = 'Week of Dec 14 • Trail repairs along the northern ridgeline and beyond the last trailhead before the river crossing';
    const [seed, weather] = await control({ method: 'navigation_topics', topics: [
      { id: topic, title, participants: [agent, other] },
      { id: nearby, title: 'Weather', participants: [agent] },
    ] });
    assert.equal(seed.status, 'committed');
    assert.equal(weather.status, 'committed');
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
    const ask = async (text, reader = actor) => {
      const receipt = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
        topic_id: topic, sender: agent, body: text, whole_topic: true, read: true, at_ms: ago(0.25),
        post_args: { intent: 'ask', addressees: [reader], divergence_reason: 'Separate trail decision.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: reader, text, options: ['North', 'South'], default: 'North', reason: null },
          ] } } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    };
    let revision = 0;
    const update = async (headline, moves = []) => {
      const receipt = await control({ method: 'agent_pulse', operation_id: crypto.randomUUID(), topic_id: topic,
        sender: agent, revision, args: { headline, moves } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      revision = receipt.result.revision;
    };
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(9000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const press = button => phone ? button.tap() : button.click();
    const shot = phase => page.screenshot({ path: join(out, `${topic}-${phase}.png`), animations: 'disabled' });
    const card = page.locator('#feed-wheelhouse .wheelhouse'), strip = page.locator('#feed-wheelhouse .wh-compact');
    const pins = page.locator('#topic-pins'), toggle = card.locator('.wh-toggle');
    const headline = 'The footbridge is open again and one trail decision is ready for you.';
    const changed = 'The north trail reopens on Saturday.';
    const switchMode = async name => {
      const mode = page.getByRole('button', { name }).first();
      if (!await mode.isVisible()) await press(page.locator('#things-open'));
      await press(mode);
    };
    try {
      await act(reports[0], 'stack.name', { name: 'North footbridge' });
      await act(reports[0], 'stack.cover', { nature: 'Build', sections: {
        how: '| Slot | Work |\n| --- | --- |\n| Now | Post the opening hours. |\n| Next | Print the new map. |',
      } });
      await ask('Which trail should we mark first?');
      await ask('Which campsite should we use?', other);
      await update(headline, [{ root_id: reports[0], words: 'Rangers reopened the bridge.' }]);
      const pin = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
        kind: 'topic_pin.set', target: { topic_id: topic, message_id: reports[0] }, args: { kind: 'dossier', pinned: true },
        expected: { authority: { authority_id, authority_epoch } } });
      assert.equal(pin.status, 'committed', JSON.stringify(pin));
      let resume;
      const pending = new Promise(resolve => { resume = resolve; });
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'topic_pulse' && args.topic_id === topic) await pending;
        await route.continue();
      });
      await page.goto(origin + '/?topic=' + topic);
      await pins.waitFor();
      assert.equal(await card.count(), 0);
      await verifyPencilBuild(page, build);
      const reading = page.locator('#messages .reply-stack:visible').nth(1);
      const top = () => reading.evaluate(el => el.getBoundingClientRect().top);
      let before;
      if (!phone && look === 'black') {
        await reading.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        before = await top();
      }
      resume();
      await strip.waitFor();
      if (before !== undefined) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.ok(Math.abs(await top() - before) < 3, 'late strip kept the reading position');
      }
      const pulse = (await api.view('topic_pulse', { topic_id: topic })).activity;
      const messages = pulse.buckets.reduce((sum, count) => sum + count, 0);
      assert.equal(await strip.locator('.wh-headline').textContent(), headline);
      assert.deepEqual(await strip.locator('.wh-mini').allTextContents(), [
        'Not on target yet · 1 not run yet', '1 waits on you', messages + ' messages in 24 h',
        '1 at work', pulse.dossier_births_ms.length + ' new dossiers',
      ]);
      assert.equal(await page.locator('#topic-target').isVisible(), false);
      const targetChip = strip.locator('a.wh-word');
      assert.equal(await targetChip.getAttribute('href'), '?workspace=w1');
      await checkWheelhouseLabels(card);
      assert.equal(await strip.locator('.wh-summary svg').count(), 1);
      assert.equal(await strip.locator('.wh-step, .wh-wait, .wh-move, .wh-map, .wh-chart').count(), 0);
      assert.equal(await toggle.textContent(), 'Show the whole Wheelhouse ▾');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      const checkLayout = async () => {
        assert.ok(await pins.isVisible());
        assert.ok(await card.evaluate(el => el.querySelector('.wh-heartbeat').getBoundingClientRect().top ===
          el.querySelector('.wh-update').getBoundingClientRect().top), 'schedule and update share a row');
        assert.ok(await card.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('#topic-pins').getBoundingClientRect().top &&
          el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
      };
      await checkLayout();
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot('feed');
      if (!phone && look === 'black') {
        for (const name of [/^Agents/, /^Knowledge/]) {
          await press(page.getByRole('tab', { name }));
          await strip.waitFor({ state: 'hidden' });
          await page.locator('#topic-target').waitFor();
          await press(page.getByRole('tab', { name: /^Feed/ }));
          await strip.waitFor();
          assert.equal(await page.locator('#topic-target').isVisible(), false);
        }
      }
      // The pending request belongs to the topic across both presentations.
      await press(strip.locator('.wh-heartbeat'));
      await strip.getByRole('menuitemradio', { name: /By hand/ }).waitFor();
      await press(strip.locator('.wh-mark'));
      await strip.locator('.wh-heartbeat-menu').waitFor({ state: 'detached' });
      await press(strip.getByRole('button', { name: 'Update now' }));
      await strip.locator('.wh-update .item-waiting').waitFor();
      assert.equal((await api.view('topic_pulse', { topic_id: topic })).refresh.pending, true);
      await checkWheelhouseLabels(card);
      if (!phone && look === 'black') {
        const failMap = route => {
          const { name, args } = route.request().postDataJSON();
          if (name === 'topic_open_dossiers' && args.one_dossier && args.topic_id === topic)
            return route.fulfill({ status: 500, json: { error: { code: 'UNAVAILABLE', message: 'Map unavailable.' } } });
          return route.continue();
        };
        await page.route('**/api/view', failMap);
        await press(toggle);
        await strip.getByRole('button', { name: /Try the whole Wheelhouse again/ }).waitFor();
        await strip.locator('.wh-update .item-waiting').waitFor();
        await page.unroute('**/api/view', failMap);
      }
      await toggle.focus();
      if (phone) await press(toggle);
      else await page.keyboard.press('Enter');
      await card.locator('.wh-heading').waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      if (!phone) assert.ok(await toggle.evaluate(el => document.activeElement === el));
      assert.equal(await card.locator('.wh-wait').count(), 1);
      assert.ok(await card.locator('.wh-step').count() > 0);
      assert.equal(await card.locator('.wh-move').count(), 1);
      assert.ok(await card.locator('.wh-tile').count() > 0);
      assert.equal(await page.locator('#topic-target').isVisible(), false);
      await checkLayout();
      await card.locator('.wh-update .item-waiting').waitFor();
      await card.locator('.wh-heartbeat').waitFor();
      const gap = await card.evaluate(el => el.querySelector('.wh-heartbeat').getBoundingClientRect().left -
        el.querySelector('.wh-toggle').getBoundingClientRect().right);
      assert.equal(gap, 8, 'Show less sits 8 px before the schedule');
      assert.ok(await card.locator('.wh-top').evaluate(top => {
        const mark = top.querySelector('.wh-mark').getBoundingClientRect();
        const controls = top.querySelector('.wh-controls').getBoundingClientRect();
        const title = top.querySelector('.wh-title');
        return mark.top >= controls.top && mark.bottom <= controls.bottom &&
          title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis';
      }), 'Show less and the update controls stay beside the mark while the long title truncates');
      await shot('whole');
      await checkWheelhouseLabels(card);
      await update(changed);
      await card.getByText(changed, { exact: true }).waitFor();
      await card.locator('.wh-heading').waitFor();
      await press(toggle);
      await strip.waitFor();
      assert.equal(await strip.locator('.wh-headline').textContent(), changed);
      await strip.getByRole('button', { name: 'Update now' }).waitFor();
      await checkWheelhouseLabels(card);
      await checkLayout();
      await press(toggle);
      await card.locator('.wh-heading').waitFor();
      await switchMode('One dossier at a time');
      await page.locator('#messages[data-single-dossier-view]').waitFor();
      await card.waitFor({ state: 'detached' });
      await switchMode('Every dossier in the feed');
      await strip.waitFor();
      const switchTopic = async id => {
        if (phone) await press(page.locator('#rail-open'));
        const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
        const toggle = outcome.locator('.ol-disclosure');
        if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
        await press(outcome.locator(`a[data-topic-id="${id}"]`));
        await page.waitForURL(url => url.searchParams.get('topic') === id);
      };
      if (phone && await page.locator('#things-close').isVisible()) await press(page.locator('#things-close'));
      const [quiet] = await Promise.all([
        page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view')) return false;
          const { name, args } = response.request().postDataJSON();
          return name === 'topic_pulse' && args.topic_id === nearby;
        }, { timeout: 15000 }),
        switchTopic(nearby),
      ]);
      await quiet.finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator('#feed-wheelhouse > *').count(), 0);
      await page.locator('#topic-target').waitFor();
      for (let pass = 0; pass < 2; pass++) {
        await switchTopic(topic);
        await strip.getByText(changed, { exact: true }).waitFor();
        await pins.waitFor();
        if (phone) await press(targetChip);
        else {
          // Returning to a topic can restore a reading position below
          // Wheelhouse. Only a visible control owns plain Return.
          await targetChip.evaluate(el => el.scrollIntoView({ block: 'center' }));
          await targetChip.focus();
          assert.ok(await targetChip.evaluate(el => el === document.activeElement &&
            el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight));
          await page.keyboard.press('Enter');
        }
        await page.waitForURL(url => url.searchParams.get('workspace') === 'w1');
        await page.locator('body[data-ready="true"] #topic-title').filter({ hasText: 'Isolated wiring' }).waitFor();
        await card.waitFor({ state: 'detached' });
      }
      assert.deepEqual(errors, []);
      console.log(topic, 'passed');
    } catch (error) {
      await shot('failed');
      console.error(topic, await card.allTextContents(), errors);
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
