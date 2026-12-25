// Run from the candidate and its control checkout: node ../src/tests/coming_up_1642_native.mjs OUT chromium|webkit [--before] [--quick [--desktop]] [--require-kinds] [--with-for-you]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

// Use the served card with a controlled schedule delay. Real browsers
// reset focus to the body on detach, unlike the small DOM in unit tests.
async function refreshFocus(schedule) {
  const runtime = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
  const { TopicWheelhouse } = await import(new URL('wheelhouse.mjs', runtime));
  const turn = () => new Promise(resolve => setTimeout(resolve, 0));
  const host = document.createElement('div'), outside = document.createElement('button');
  document.body.append(host, outside);
  const checks = [];
  try {
    for (const workspace of [false, true]) {
      const first = schedule.items[0];
      let finish;
      const view = new TopicWheelhouse({
        ...(workspace ? { workspaceId: first.workspace_id } : { topicId: first.topic_id }),
        bootstrap: { instance_id: 'refresh-check', actor: 'reader', authority: { authority_epoch: 1 } },
        authority: () => ({ authority_id: 'a', authority_epoch: 1 }), current: () => true,
        hold: paint => paint(), feedRows: async () => ({ items: [], total: 0 }),
        context: () => ({ readOnly: true, participants: [] }), openComingUp() {},
        read: async (name, args) => name === 'coming_up' ? new Promise(done => { finish = done; }) :
          { ...args, pulse: null, asks: [], heartbeat: { writer_id: null } },
      });
      view.showFeed(host);
      finish(schedule);
      await turn();
      for (const selector of ['.wh-upcoming-row', '.wh-upcoming-more']) {
        for (const move of ['stay', 'leave', 'blur']) {
          const old = host.querySelector(selector);
          old.focus({ preventScroll: true });
          if (document.activeElement !== old) throw Error('Could not focus ' + selector);
          view.refresh();
          await turn();
          if (old.isConnected || host.querySelector(selector)) throw Error('Expected the summary before the schedule');
          if (move !== 'stay') outside.focus({ preventScroll: true });
          if (move === 'blur') outside.blur();
          const displaced = document.activeElement;
          finish(schedule);
          await turn();
          const next = host.querySelector(selector);
          if (!next || document.activeElement !== (move === 'stay' ? next : displaced))
            throw Error('Focus after refresh: ' + [workspace, selector, move]);
          checks.push({ workspace, selector, move });
        }
      }
      view.clear();
    }
    return checks;
  } finally { host.remove(); outside.remove(); }
}

const [out, engine = 'chromium'] = process.argv.slice(2);
// On the combined For you build, delay its independent reader page until after the initial paint.
const combined = process.argv.includes('--with-for-you');
const before = process.argv.includes('--before'), quick = process.argv.includes('--quick');
await mkdir(out, { recursive: true });
const build = pencilBuild(['topic-navigation.mjs', 'wheelhouse.mjs', 'rail-dense.css', 'wheelhouse.css', 'for-you-window.mjs',
  ...before ? [] : ['wheelhouse-coming-up.mjs', 'coming-up-clock.mjs']]);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const committed = receipt => {
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  };
  const command = async (kind, target, args, expected = {}) => committed(await api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, ...expected },
  }));
  const seed = async args => committed(await control({ operation_id: crypto.randomUUID(), ...args }));
  const topic_id = 'harbor-forecast', workspace = 'w1';
  const title = 'Harbor forecast';
  await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const starts = await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title, participants: [agent] }, { id: 'lights', title: 'Pier lights', participants: [agent] },
    { id: 'ferry', title: 'Ferry times', participants: [agent] },
  ] });
  starts.forEach(committed);
  const post = (body, post_args = {}) => seed({ method: 'agent_message', sender: agent, topic_id,
    whole_topic: true, read: true, body, post_args: { divergence_reason: 'New harbor report.', ...post_args } });
  const { message_id: root } = await post('Harbor forecast for the crews');
  const act = (kind, args) => seed({ method: 'stack_act', kind, sender: agent, message_id: root, args });
  await act('stack.name', { name: 'Harbor forecast for the crews' });
  const { cover_revision } = await act('stack.cover', { nature: 'Tracking',
    sections: { how: 'Each morning the crews get a new forecast.' },
    actions: [{ id: 'other', owner: agent, text: 'Send the forecast' }, { id: 'tide', owner: agent, text: 'Update the forecast' }] });
  await command('action.schedule', { message_id: root }, { action_id: 'tide',
    schedule: { kind: 'every_hours', every_hours: 1, tz: 'UTC' } }, { cover_revision });
  const text = 'Should the crews get the swell table too?';
  const { message_id: ask } = await post(text, { intent: 'ask', addressees: [actor],
    ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text, options: ['Include it', 'Omit it'], default: 'Include it', reason: null }] } });
  const now = Date.now();
  await command('ask.snooze', { message_id: ask }, { until_ms: now + 30 * 60000 });
  const wiki = async (name, purpose, hours) => {
    const at = new Date(now + hours * 3600000).toISOString().slice(11, 13) + ':15';
    return (await command('wiki.create', { topic_id }, { name, keeper_id: agent, purpose, cadence: 'daily',
      schedule: { at, timezone: 'UTC', aim: 'start' } })).wiki_id;
  };
  const wikiId = await wiki('Harbor routes', 'keeps', 2);
  const researchId = await wiki('Wind forecasts', 'learns', 3);
  const core = await api.view('coming_up', { scope: { kind: 'topic', id: topic_id }, limit: 3 });
  assert.equal(core.instance_id, instance_id);
  assert.equal(core.total, 4, JSON.stringify(core));
  assert.deepEqual(core.items.map(row => row.kind), ['snooze', 'action', 'wiki']);
  // The projected reader originally omitted kinds from the rail. Check the
  // actual payload so a combined run also tests the real typed labels.
  const topics = await api.view('workspace_topics', { workspace_id: workspace });
  const clocks = topics.items.find(item => item.id === topic_id).coming_up;
  const typed = clocks.some(item => item.kind);
  if (typed || process.argv.includes('--require-kinds')) {
    assert.deepEqual(clocks.map(item => item.kind), ['snooze', 'action', 'wiki']);
    assert.equal(clocks[0].snooze_kind, 'ask');
  }
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of quick ? [process.argv.includes('--desktop') ? 1440 : 390] : [1440, 390]) for (const look of quick ? ['paper'] : ['paper', 'black']) {
    const key = [engine, width, look].join('-'), phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    const result = { key, typed, version: browser.version(), faults: [], leaving: [], reads: [], writes: [], jumps: [] };
    results.push(result);
    let replacing = false;
    page.on('pageerror', error => {
      // A forced reset may cancel the old WebKit document's same-origin requests.
      if (engine === 'webkit' && replacing && ['view', 'command'].some(name =>
        error.message === origin.slice('http:/'.length) + '/api/' + name + ' due to access control checks.'))
        result.leaving.push(error.message);
      else result.faults.push(error.message);
    });
    page.setDefaultTimeout(8500);
    await page.addInitScript(({ look, key }) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem(key, 'folded');
    }, { look, key: 'theseus-for-you-height:' + JSON.stringify([instance_id, actor]) + ':snoozed' });
    let waiting = false;
    // Exercise confirmation copy separately. All landing and overflow fixtures
    // are unmodified Store responses from the commands above.
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (combined && name === 'coming_up' && args.scope === 'reader') {
        assert.equal(args.limit, 50);
        await new Promise(resolve => setTimeout(resolve, 300));
      } else if (name === 'coming_up') result.reads.push(args);
      if (!waiting || name !== 'workspace_topics') return route.continue();
      const response = await route.fetch(), json = await response.json();
      const mark = json.items?.find(item => item.id === topic_id)?.coming_up?.find(item => item.what === 'Update the forecast');
      if (mark) mark.waiting = true;
      await route.fulfill({ response, json });
    });
    page.on('request', request => {
      if (request.url().endsWith('/api/command')) result.writes.push(request.postDataJSON().kind);
    });
    const press = node => phone ? node.tap() : node.click();
    const settle = () => page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const shot = async suffix => {
      await settle();
      await page.screenshot({ path: join(out, key + '-' + suffix + '.png'), animations: 'disabled' });
    };
    const open = async (outcome = false) => {
      replacing = true;
      try { await page.goto(origin + (outcome ? '/?workspace=' + workspace : '/?topic=' + topic_id)); }
      finally { replacing = false; }
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      result.assets ??= await verifyPencilBuild(page, build);
      const close = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await close.isVisible()) await press(close);
      const wh = page.locator(outcome ? '#outcome-wheelhouse .wheelhouse' : '#messages .wheelhouse');
      if (!outcome) {
        const away = page.locator('#messages [data-center-dossier]:visible button[data-center-put-away]');
        await away.or(wh).first().waitFor();
        if (await away.isVisible()) await press(away);
      }
      await wh.waitFor();
      if (!before) await wh.locator('.wh-upcoming-more').waitFor();
      return wh;
    };
    const rail = async () => {
      if (phone) await press(page.locator('#rail-open'));
      const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const toggle = outcome.locator('.ol-disclosure').first();
      if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
      const link = outcome.locator('a.nav-item[data-topic-id="' + topic_id + '"]');
      await link.waitFor();
      const clock = link.locator('.topic-rail-title + .topic-rail-clock');
      if (before) {
        assert.equal(await clock.count(), 0);
        return shot('rail');
      }
      await clock.waitFor();
      assert.equal(await outcome.locator('a[data-topic-id="lights"] .topic-rail-clock').count(), 0);
      const args = result.reads.length;
      if (phone) {
        // Use the drawer's keyboard navigation to reveal the same tooltip.
        await outcome.locator('a.nav-item[data-topic-id="lights"]').focus();
        await page.keyboard.press('ArrowDown');
        await clock.locator('.topic-clock-tip').waitFor();
      } else {
        await clock.hover();
        assert.equal(await clock.evaluate(el => {
          const box = el.getBoundingClientRect();
          return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            ?.closest('[title]')?.getAttribute('title');
        }), '', 'the hover target must suppress the duplicate native tooltip');
      }
      const details = await clock.evaluate(el => ({
        size: el.firstChild.getBoundingClientRect().width, title: el.title, label: el.getAttribute('aria-label'),
        color: getComputedStyle(el).color, ink: getComputedStyle(el.parentElement).color,
        tooltip: [...el.querySelectorAll('.topic-clock-tip > span')].map(line => ({
          text: line.dataset.what + line.dataset.when, width: line.clientWidth, scroll: line.scrollWidth,
        })),
      }));
      assert.equal(details.size, 12);
      const lines = details.title.split('\n');
      assert.equal(lines.length, 3);
      if (typed) assert.ok(lines[0].startsWith('Snoozed ask · '));
      else assert.ok(lines[0].includes(text));
      assert.ok(lines[1].startsWith('Update the forecast · '));
      assert.ok(lines[2].startsWith(typed ? 'Harbor routes wiki · ' : 'Harbor routes · '));
      assert.equal(details.label, 'Coming up: ' + lines.join('; '));
      assert.equal(lines[1].endsWith('waiting on you'), waiting);
      assert.deepEqual(details.tooltip.map(row => row.text), lines);
      assert.ok(details.tooltip.every(row => row.width && row.scroll <= row.width + 1), JSON.stringify(details));
      result[waiting ? 'waiting' : 'rail'] = details;
      await shot(waiting ? 'waiting' : 'rail');
      assert.equal(result.reads.length, args);
    };
    const inspect = async (wh, outcome) => {
      if (before) {
        assert.equal(await wh.locator('.wh-upcoming').count(), 0);
      } else {
        const section = wh.locator('.wh-upcoming');
        assert.equal(await section.locator('.wh-label').textContent(), outcome ? 'Coming up · 4' : 'Coming up');
        if (!outcome) assert.equal(await wh.locator('.wh-moving + .wh-upcoming').count(), 1);
        assert.deepEqual(await section.locator('.wh-upcoming-where').allTextContents(), ['snoozed ask', 'cover action', 'wiki run']);
        assert.equal(await section.locator('.wh-upcoming-what').first().textContent(), (outcome ? title + ' · ' : '') + text);
        assert.equal(await section.locator('.wh-upcoming-more').textContent(), '1 more in For you ›');
        assert.deepEqual(await section.locator('strong').allTextContents(), outcome ? [title, title, title] : []);
        const sizes = await section.locator('.wh-upcoming-row').evaluateAll(rows => rows.map(row => {
          const box = row.getBoundingClientRect();
          const parts = [...row.querySelectorAll('.wh-upcoming-where, .wh-upcoming-when')];
          const words = row.querySelector('.wh-upcoming-what'), topic = words.querySelector('strong');
          const chip = row.querySelector('.wh-upcoming-where').getClientRects().length > 0;
          const room = !topic || (topic.getBoundingClientRect().right <= words.getBoundingClientRect().right + 1 &&
            getComputedStyle(topic).textOverflow !== 'ellipsis' &&
            words.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(words).fontSize));
          return { height: box.height, width: box.width, chip, fits: room && parts.every(el => el.scrollWidth <= el.clientWidth + 1) &&
            row.scrollWidth <= row.clientWidth + 1 && box.right <= innerWidth };
        }));
        result[outcome ? 'outcomeRows' : 'topicRows'] = sizes;
        assert.ok(sizes.every(size => size.fits && (!phone || size.height >= 44) &&
          size.chip), JSON.stringify(sizes));
        await section.scrollIntoViewIfNeeded();
      }
      await shot(outcome ? 'outcome' : 'topic');
    };
    try {
      const home = await open();
      await inspect(home, false);
      await rail();
      const outcome = await open(true);
      await inspect(outcome, true);
      if (before) { assert.deepEqual(result.reads, []); assert.deepEqual(result.faults, []); continue; }
      for (const full of [true, false]) {
        const wh = full ? outcome : await open();
        const more = wh.locator('.wh-upcoming-more');
        const keyboard = !full && look === 'black';
        if (keyboard) {
          await page.keyboard.press('Tab');
          await more.focus();
          await page.keyboard.press('Enter');
        } else await press(more);
        const group = page.locator('.for-you-snoozed:visible h3.for-you-group button');
        await group.waitFor();
        if (combined) assert.match(await group.textContent(), /^Coming up · 4/);
        await page.locator('.for-you-snoozed h3 button[aria-expanded=true]:focus').waitFor();
        const ring = await group.evaluate(el => getComputedStyle(el).outlineStyle !== 'none');
        assert.equal(ring, keyboard, 'Only keyboard jumps should show a focus ring');
        (result.arrivals ??= []).push({ keyboard, ring });
        result.jumps.push('more');
        await shot(full ? 'outcome-more' : 'topic-more');
        const action = (await open(full)).locator('.wh-upcoming-row').nth(1);
        await press(action);
        await page.locator('[data-schedule-action="tide"]:focus').waitFor();
        const focused = page.locator('#messages .cover-action').filter({ hasText: 'Update the forecast' });
        assert.equal(await focused.evaluate(el => el.contains(document.activeElement)), true);
        assert.equal(await focused.getAttribute('data-phase'), 'ready');
        await shot(full ? 'outcome-action' : 'topic-action');
        result.jumps.push('action');
        if (!phone && !full) {
          const sheet = page.locator('#messages [data-cover-window-source="' + root + '"]');
          await sheet.getByRole('button', { name: 'Pop out cover' }).press('Enter');
          const floating = page.locator('.message-window[data-window-cover="' + root + '"]');
          await floating.waitFor();
          const away = page.locator('#messages [data-center-dossier]:visible button[data-center-put-away]');
          await away.click();
          await page.locator('#messages .wh-upcoming-row').nth(1).click();
          await floating.locator('[data-schedule-action="tide"]:focus').waitFor();
          await shot('floating');
          result.jumps.push('floating');
          await page.locator('[data-cover-window-reference="' + root + '"] .message-window-return').click();
          await floating.waitFor({ state: 'detached' });
        }
        await press((await open(full)).locator('.wh-upcoming-row').nth(2));
        await page.locator('.wiki-page-frame').first().waitFor();
        await page.waitForURL(url => url.searchParams.get('wiki') === wikiId);
        assert.equal(new URL(page.url()).searchParams.get('wiki'), wikiId);
        result.jumps.push('wiki');
        await press((await open(full)).locator('.wh-upcoming-row').first());
        await page.locator('#messages [data-id="' + ask + '"]:visible, #messages [data-dossier-ask="' + ask + '"]:visible').first().waitFor();
        result.jumps.push('ask');
      }
      // Moving the Ask behind Research must expose the next real row and
      // link to the correct Wiki, without changing its own cadence.
      await command('ask.snooze', { message_id: ask }, { until_ms: now + 5 * 3600000 });
      const research = (await open()).locator('.wh-upcoming-row').filter({ hasText: 'research run' });
      await press(research);
      await page.locator('.wiki-page-frame').first().waitFor();
      await page.waitForURL(url => url.searchParams.get('wiki') === researchId);
      assert.equal(new URL(page.url()).searchParams.get('wiki'), researchId);
      result.jumps.push('research');
      await command('ask.snooze', { message_id: ask }, { until_ms: now + 30 * 60000 });
      waiting = true;
      await open();
      await rail();
      if (quick || (phone && look === 'black')) {
        // An owner's preview has its own landing even when it is not an Ask.
        waiting = false;
        const { message_id } = await post('Review the final chart.');
        await seed({ method: 'stack_act', sender: actor, kind: 'stack.cover', message_id,
          args: { payload: { kind: 'preview', message_id, text: 'Review the final chart.' } } });
        await command('ask.snooze', { message_id }, { until_ms: now + 15 * 60000 });
        for (const full of [false, true]) {
          const preview = (await open(full)).locator('.wh-upcoming-row').filter({ hasText: 'to accept' });
          await settle();
          await press(preview);
          await page.locator('.cover-payload[data-cover-wait-source="' + message_id + '"]:focus').waitFor();
          await shot(full ? 'outcome-preview' : 'topic-preview');
          result.jumps.push('preview');
        }
      }
      if (!phone) {
        result.refreshFocus = await page.evaluate(refreshFocus, core);
        assert.equal(result.refreshFocus.length, 12);
      }
      assert.ok(result.reads.every(args => args.limit === 3 &&
        (args.scope.kind === 'workspace' ? args.scope.id === workspace :
          args.scope.kind === 'topic' && args.scope.id === topic_id)));
      assert.ok(!result.writes.some(kind => kind === 'action.run' || kind === 'action.schedule'));
      assert.deepEqual(result.faults, []);
      console.log('PASS', key, result.jumps);
    } catch (error) {
      await shot('failure');
      console.error(JSON.stringify(await page.evaluate(() => ({
        active: document.activeElement?.outerHTML.slice(0,280),
        cover: [...document.querySelectorAll('[data-center-dossier], [data-cover-wait-source], .cover-payload')].map(el => {
          const parents = [];
          for (let n = el; n && n !== document.body; n = n.parentElement)
            parents.push([n.tagName, n.className, n.hidden, n.getClientRects().length, n.dataset.fold]);
          return parents;
        }),
        main: document.querySelector('#messages')?.innerText.slice(0,400),
      }))));
      console.error(key, page.url(), result.faults, result.jumps, result.reads.slice(-5));
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
  assert.equal((await exit).code, 0, errors());
}
