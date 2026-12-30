// Run this driver from either checkout with a disposable HTTP instance.
// node PATH/setup_history_2058_native.mjs chromium|webkit OUT [--before]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out, mode] = process.argv.slice(2), before = mode === '--before';
assert(out && ['chromium', 'webkit'].includes(engine));
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, visits: [], races: [], faults: [] };
let browser, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const second = 'fixture-outside-agent', topic = 'setup-history-2058', feed = origin + '/?topic=' + topic;
  await control({ method: 'navigation_workspaces', workspaces: [{ id: 'orchard', title: 'Orchard team', team: [] }] });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden', participants: [agent, second] }] });
  const post = async (sender, body, reply) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'setup-history-' + sender,
      sender, topic_id: topic, source: 'topic', member: true, body, addressees: [actor], intent: 'tell',
      ...(reply ? { reply_to: reply, reply_without_quote: 'Independent fixture reply.' }
        : { divergence_reason: 'New fixture dossier.' }) });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const root = await post(agent, 'The garden plan');
  const reply = await post(second, 'Plant the pear trees by the fence.', root);
  const star = await control({ method: 'stack_act', sender: actor, message_id: reply,
    kind: 'message.star', args: { starred: true }, operation_id: 'setup-history-star' });
  assert.equal(star.status, 'committed');
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.browser = browser.version();
  for (const width of [1280, 390]) {
    const phone = width === 390;
    page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.faults.push({ step: report.step, error: error.stack }));
    // A document reload during a background write can abort the outgoing
    // document's fetches in WebKit. Drain fixture traffic at those boundaries.
    const pending = new Set();
    page.on('request', request => {
      if (/\/api\/(view|command)$/.test(request.url())) pending.add(request);
    });
    for (const event of ['requestfinished', 'requestfailed']) page.on(event, request => pending.delete(request));
    const drain = async () => {
      const until = Date.now() + 10000;
      do {
        if (Date.now() >= until) {
          const names = [...pending].map(request => request.postDataJSON().name ?? request.postDataJSON().kind);
          assert.fail('fixture traffic did not finish before navigation: ' + names.join(', '));
        }
        await painted();
      } while (pending.size);
    };
    const press = element => phone ? element.tap() : element.click();
    const card = id => page.locator('.team-agent-card[data-team-actor="' + id + '"]');
    const day = id => page.locator('.team-agent-day[data-agent-view="' + id + '"]');
    const setup = parent => parent.locator('.team-inline-setup');
    const membership = parent => setup(parent).locator('.agent-setup-chip').filter({ hasText: 'Orchard team' });
    const saved = () => page.evaluate(() => ({ url: location.href, state: history.state, length: history.length }));
    const painted = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const setupRead = request => request.url().endsWith('/api/view') &&
      request.postDataJSON()?.name === 'workspace_team_agent_setup';
    const open = async (id, individual = false) => {
      const parent = individual ? day(id) : card(id);
      if (individual) await press(card(id).locator('.agent-card-header .pill-name').first());
      await press(parent.locator(individual ? '.agent-day-gear' : '.agent-card-gear'));
      await membership(parent).waitFor();
      return parent;
    };
    const close = parent => press(setup(parent).getByRole('button', { name: 'Done', exact: true }));
    const sidebar = async () => {
      if (phone && !await page.locator('.rail.open').count()) await press(page.locator('#rail-open'));
      const disclosure = page.getByRole('button', { name: 'Open topics in Isolated wiring', exact: true });
      if (await disclosure.isVisible()) await press(disclosure);
      return page.locator('#outline .ol-dossier[data-dossier-id="' + root + '"] .ol-dossier-words');
    };
    const onFeed = async place => {
      await page.waitForURL(feed);
      await page.getByRole('tab', { name: /^Feed/, selected: true }).waitFor();
      await page.locator('#messages .reply-stack[data-stack="' + root + '"]').waitFor();
      const { state } = await saved();
      assert.equal(state.aimPlace, place + 1);
      assert.equal(state.aimSetup, undefined);
      assert.equal(await page.locator('#team-page .team-inline-setup').count(), 0);
    };
    const visit = async (name, id, individual = false, denied = null) => {
      const label = width + '-' + name;
      report.step = label;
      const { state, url } = await saved();
      const place = state.aimPlace;
      if (!before) {
        assert.equal(state.aimSetup?.actor, id);
        if (id) assert.equal(state.aimSetup.day, individual);
      }
      // A cross-topic trip replaces the document in both directions.
      // Finish its reads here, while the outgoing page can still answer.
      const otherTopic = url === origin + '/?topic=t1&view=agents';
      const link = await sidebar();
      if (otherTopic) await drain();
      await press(link);
      await onFeed(place);
      if (otherTopic) await drain();
      const reads = [];
      const count = request => { if (setupRead(request)) reads.push(request.postDataJSON().args.limit); };
      page.on('request', count);
      let filtered = 0;
      const filter = async route => {
        const request = route.request().postDataJSON();
        if (request.name !== (denied === 'missing' ? 'workspace_team' : 'workspace_team_agent_setup'))
          return route.continue();
        const response = await route.fetch(), json = await response.json();
        if (denied === 'missing') json.items = json.items.filter(row => row.actor_id !== id);
        else if (denied === 'refused') return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } });
        else json.can_edit_setup = false;
        filtered++;
        await route.fulfill({ response, json });
      };
      if (denied) await page.route('**/api/view', filter);
      await page.goBack();
      await page.waitForURL(url);
      await page.getByRole('tab', { name: /^Agents/, selected: true }).waitFor();
      const remaining = otherTopic ? agent : id === agent ? second : agent;
      await card(remaining).waitFor({ state: 'attached' });
      const restored = !before && id && !denied;
      let position;
      if (restored) {
        const parent = individual ? day(id) : card(id);
        await membership(parent).waitFor();
        assert.equal(await page.locator('.team-inline-setup:visible').count(), 1);
        // A mounted editor can still be off screen after the card list fills.
        const done = setup(parent).getByRole('button', { name: 'Done', exact: true });
        position = await done.evaluate(async button => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const { top, bottom, left, right } = button.getBoundingClientRect();
          const target = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
          return { top, bottom, focused: button === document.activeElement,
            reachable: top >= 0 && bottom <= innerHeight && button.contains(target) };
        });
      } else {
        if (denied && !before) {
          const until = Date.now() + 10000;
          while ((await saved()).state.aimSetup) {
            assert.ok(Date.now() < until, 'lost access must clear the saved choice');
            await page.waitForTimeout(50);
          }
        }
        await card(remaining).waitFor();
        assert.equal(await page.locator('.team-inline-setup, .team-agent-day').count(), 0);
      }
      if (denied) {
        if (!before && denied !== 'refused') assert.ok(filtered);
        await page.unroute('**/api/view', filter);
      }
      page.off('request', count);
      assert.deepEqual(reads, !before && id && denied !== 'missing' ? [12] : []);
      const after = await saved();
      assert.equal(after.state.aimPlace, place);
      assert.equal(after.state.aimSetup?.actor, restored ? id : undefined);
      await page.screenshot({ path: join(out, label + '.png') });
      report.visits.push({ label, place, id, individual, denied, after, position, reads });
      return place;
    };
    await page.goto(feed);
    await page.locator('body[data-ready=true]').waitFor();
    const bytes = await (await page.request.get(origin + '/app.mjs')).body();
    assert.deepEqual(bytes, await readFile('web/app.mjs'));
    report.app = createHash('sha256').update(bytes).digest('hex');
    await press(page.getByRole('tab', { name: /^Agents/ }));
    await page.waitForURL(feed + '&view=agents');
    const initial = await saved();
    await open(agent);
    await open(second);
    assert.equal((await saved()).length, initial.length);
    const place = await visit('switch', second);
    await page.goForward();
    await onFeed(place);
    await page.goBack();
    await page.waitForURL(initial.url);
    if (before) await open(second);
    else await membership(card(second)).waitFor();
    await close(card(second));
    await visit('closed-card');
    await open(second, true);
    await visit('individual', second, true);
    if (before) await open(second, true);
    await close(day(second));
    await visit('closed-day');
    await open(second, true);
    await visit('access-lost', second, true, 'access');
    await open(second);
    await visit('read-refused', second, false, 'refused');
    if (!before) {
      for (const individual of [false, true]) {
        report.step = width + '-late-' + (individual ? 'day' : 'card');
        await open(second, individual);
        await press(await sidebar());
        await onFeed(initial.state.aimPlace);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const hold = async route => {
          if (setupRead(route.request())) await gate;
          await route.continue();
        };
        await page.route('**/api/view', hold);
        const requested = page.waitForRequest(setupRead);
        await page.goBack();
        const waiting = await requested;
        try {
          const toggle = page.locator('.topic-roster-toggle');
          if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
          await press(page.locator('[data-roster-actor="' + agent + '"][data-here] .topic-pin-open'));
          assert.equal((await saved()).state.aimSetup, undefined);
        } finally { release(); }
        await (await waiting.response()).finished();
        await painted();
        assert.ok(await card(agent).evaluate(node => document.activeElement === node));
        assert.equal(await page.locator('.team-inline-setup, .team-agent-day').count(), 0);
        await page.unroute('**/api/view', hold);
        report.races.push({ label: report.step, selected: agent, after: await saved() });
        await visit('after-tile-' + (individual ? 'day' : 'card'));
      }
    }

    await open(second);
    await visit('missing', second, false, 'missing');

    // Hold a real membership save until the refusal is visible. No setup
    // state, DOM node, tab, history index or pending change may be lost.
    for (const individual of [false, true]) {
      const label = individual ? 'day' : 'card';
      report.step = width + '-' + label + '-saving';
      const parent = await open(agent, individual), chip = membership(parent);
      const previous = await chip.getAttribute('aria-pressed');
      const original = await setup(parent).elementHandle();
      const start = await saved();
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const command = async route => {
        if (route.request().postDataJSON().kind === 'workspace.member_set') await gate;
        await route.continue();
      };
      await page.route('**/api/command', command);
      try {
        const sending = page.waitForRequest(request => request.url().endsWith('/api/command') &&
          request.postDataJSON().kind === 'workspace.member_set');
        await press(chip);
        await sending;
        await press(await sidebar());
        await setup(parent).getByText('Wait for Setup to finish saving.', { exact: true }).waitFor({ state: 'attached' });
        assert.deepEqual(await saved(), start);
        assert.ok(await setup(parent).evaluate((node, old) => node === old && node.isConnected, original));
        assert.equal(await chip.isDisabled(), true);
        await page.screenshot({ path: join(out, width + '-' + label + '-refusal.png') });
      } finally { release(); }
      await setup(parent).getByText(/Orchard team\. Saved\./).waitFor({ state: 'attached' });
      await page.unroute('**/api/command', command);
      await visit(label + '-retry', agent, individual);
      if (!before) {
        assert.notEqual(await membership(parent).getAttribute('aria-pressed'), previous);
        await close(parent);
      }
    }
    if (!before) {
      // Reload the remembered entry to exercise a cold day import. Fail
      // the old import while the new agent has a real write in flight.
      report.step = width + '-failed-import';
      await press(day(agent).getByRole('button', { name: '‹ Agents', exact: true }));
      await open(second, true);
      await drain();
      let failDay, finishSave;
      const dayGate = new Promise(resolve => { failDay = resolve; });
      const saveGate = new Promise(resolve => { finishSave = resolve; });
      const fail = async route => { await dayGate; await route.abort(); };
      const hold = async route => {
        if (route.request().postDataJSON().kind === 'workspace.member_set') await saveGate;
        await route.continue();
      };
      await page.route('**/team-agent-day.js', fail);
      await page.route('**/api/command', hold);
      const requested = page.waitForRequest('**/team-agent-day.js');
      await page.reload({ waitUntil: 'commit' });
      await requested;
      const parent = await open(agent), chip = membership(parent);
      try {
        const sending = page.waitForRequest(request => request.url().endsWith('/api/command') &&
          request.postDataJSON().kind === 'workspace.member_set');
        await press(chip);
        await sending;
        const original = await setup(parent).elementHandle();
        // Saving disables the chip. Give focus to a control that stays enabled.
        const advanced = setup(parent).locator('summary.agent-setup-heading');
        await advanced.focus();
        assert.ok(await advanced.evaluate(node => document.activeElement === node));
        const start = await saved();
        assert.equal(start.state.aimSetup.actor, agent);
        const checking = page.waitForResponse(response => new URL(response.url()).pathname === '/api/build');
        failDay();
        await (await checking).finished();
        await painted();
        assert.deepEqual(await saved(), start);
        assert.ok(await advanced.evaluate(node => document.activeElement === node));
        assert.ok(await setup(parent).evaluate((node, old) => node === old && node.isConnected, original));
        assert.equal(await chip.isDisabled(), true);
        assert.equal(await page.getByText('The agent’s day could not open.', { exact: true }).count(), 0);
        await page.screenshot({ path: join(out, report.step + '.png') });
        report.races.push({ label: report.step, selected: agent, after: start });
      } finally { failDay(); finishSave(); }
      await setup(parent).getByText(/Orchard team\. Saved\./).waitFor({ state: 'attached' });
      await page.unroute('**/api/command', hold);
      await page.unroute('**/team-agent-day.js', fail);
    }
    await drain();
    report.step = width + '-other-topic';
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.getByRole('tab', { name: /^Agents/ }));
    await open(agent);
    await visit('cross-topic', agent);
    await drain();
    await page.close();
  }
  assert.deepEqual(report.faults, []);
  assert.deepEqual(report.visits.filter(r => r.position && !(r.position.focused && r.position.reachable))
    .map(r => [r.label, r.position]), []);
  console.log(engine, report.visits.length, 'Agents returns');
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
