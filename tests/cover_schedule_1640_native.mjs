// Run in each checkout with the same fixture: node ../src/tests/cover_schedule_1640_native.mjs OUT chromium|webkit [--before] [--quick]
// Use --pills for the schedule layout matrix on a checkout that already has schedules.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
const pills = flags.includes('--pills');
const before = !pills && flags.includes('--before');
const build = pencilBuild(['dossier-cover.mjs', 'stack-look.css', 'cover-actions.mjs', 'wiki-schedule.mjs',
  ...before ? [] : ['cover-schedule.mjs', 'cover-history.mjs']]);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const workspace_id = 'harbor', tz = 'America/Los_Angeles';
const results = [], faults = [];
let browser;

function committed(receipt) {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function setup(topic, actor, agent, command) {
  const seed = async args => committed(await control({ operation_id: crypto.randomUUID(), ...args }));
  await control({ method: 'navigation_topics', topics: [{ id: topic, workspace_id, title: 'Harbor forecast', participants: [agent] }] });
  const post = (sender, body, extra) => seed({ method: 'agent_message', topic_id: topic, source: 'topic', sender, body, ...extra });
  const { message_id: root } = await post(actor, 'Harbor forecast', { divergence_reason: 'An isolated forecast fixture.' });
  const { message_id: answer } = await post(agent, 'I can check the forecast.', {
    reply_to: root, reply_without_quote: 'The whole forecast matters.', join: true });
  const act = (kind, args, sender = agent) => seed({ method: 'stack_act', kind, message_id: root, sender, args });
  const view = async () => (await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } }));
  await act('stack.birth', { nature: 'Tracking', reply_id: answer, stands: 'Fog until 10, then clear.',
    done_when: 'The crew gets a forecast each morning.' });
  const scheduleActions = [
    { id: 'forecast', owner: agent, text: 'Update the forecast' },
    { id: 'tide', owner: agent, text: 'Check the tide tables' },
    { id: 'winds', owner: agent, text: 'Compare wind forecasts' },
    { id: 'publish', owner: agent, text: 'Send the bulletin', risky: 'The bulletin goes to every crew.' },
  ];
  await act('stack.cover', { sections: { when: 'Before the crews leave port.' }, actions: scheduleActions });
  if (pills) {
    const { cover_revision } = await view();
    const fullWeek = { kind: 'weekly', days: [1, 2, 3, 4, 5, 6, 7], time: '17:00', aim: 'ready', tz,
      tell_when_done: true, confirm_first: true };
    await command('action.schedule', { message_id: root }, { action_id: 'forecast', schedule: fullWeek }, { cover_revision });
    return { root, view, cover_revision, fullWeek };
  }
  const changeWarning = () => act('stack.cover', { actions: scheduleActions.map(action =>
    action.id === 'publish' ? { ...action, risky: 'Also sends to visitors.' } : action) });
  for (let i = 0; i < 10; i++) {
    const failed = i === 8;
    const { run_message_id } = await act('action.run', { action_id: 'forecast' }, actor);
    const body = failed ? 'The weather station went offline.\nTry the harbor station instead.' :
      '**Clear** until noon.\nFull report for the crew.';
    const { message_id: reply_message_id } = await post(agent, body, {
      reply_to: run_message_id, reply_without_quote: 'Forecast result.' });
    await act('action.result', { action_id: 'forecast', run_message_id, reply_message_id, outcome: failed ? 'failed' : 'done' });
  }
  const { cover_revision } = await view();
  for (const [action_id, time, paused] of [['forecast', '07:00', false], ['tide', '06:45', true]]) {
    await command('action.schedule', { message_id: root }, { action_id,
      schedule: { kind: 'weekdays', time, tz, paused } }, { cover_revision });
  }
  const latest = await view();
  assert.equal(latest.cover_revision, cover_revision);
  assert.equal(latest.cover.actions[0].runs.length, 10);
  const setWinds = schedule => command('action.schedule', { message_id: root },
    { action_id: 'winds', schedule }, { cover_revision });
  return { root, view, cover_revision, setWinds, changeWarning };
}

// Paint projected states in the served cover without scheduling or running an action.
async function checkPills(actions, shot, record, phone) {
  const ready = { time: '17:00', aim: 'ready', tz };
  const next = Date.parse('2030-12-31T01:00:00Z');
  const groups = {
    calendar: [
      { kind: 'weekly', days: [1, 2, 3, 4, 5, 6, 7], ...ready, next_ms: next },
      { kind: 'custom', days: [1, 2, 3, 4, 5], ...ready, paused: true },
      { kind: 'weekly', days: [6, 7], ...ready },
    ],
    long: [
      { kind: 'custom', days: [1, 3, 4, 5, 7], ...ready, paused: true },
      { kind: 'weekly', days: [1, 2, 3, 4, 6, 7], ...ready },
      { kind: 'after_activity', min_gap_hours: 168, tz },
      { kind: 'once', once_at: next, next_ms: next, aim: 'ready', tz },
    ],
    other: [
      { kind: 'morning', time: '07:00', tz }, { kind: 'nightly', time: '23:45', tz },
      { kind: 'weekdays', ...ready }, { kind: 'every_hours', every_hours: 24, tz },
    ],
  };
  if (!phone) groups.narrow = groups.long;
  record.pills = {};
  for (const [name, plans] of Object.entries(groups)) {
    const geometry = await actions.evaluate(async (host, { name, plans }) => {
      const entry = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
      const { drawCoverActions, runServices } = await import(new URL('cover-actions.mjs', entry).href);
      host.style.maxWidth = name === 'narrow' ? '260px' : '';
      const actions = plans.map((schedule, i) => ({
        id: name + i, owner: 'crew', runs: [], schedule, text: ['Check tides', 'Update forecast', 'Check winds', 'Send report'][i],
        ...(i === 1 && !schedule.paused ? { ask_id: 'ask', waiting_on: 'lee' } : {}),
      }));
      drawCoverActions(document, host, { revision: 1, actions },
        { viewer: 'lee', topicId: 'harbor', rootId: 'forecast', nameOf: id => id }, runServices({ canRun: () => true }));
      await document.fonts.ready;
      return [...host.querySelectorAll('.cover-action')].map(row => {
        const chip = row.querySelector('.cover-action-schedule.has-schedule');
        const button = row.querySelector('.cover-action-run');
        button.scrollIntoView({ block: 'center', behavior: 'instant' });
        const pill = chip.getBoundingClientRect(), run = button.getBoundingClientRect();
        const hit = document.elementFromPoint(run.left + run.width / 2, run.top + run.height / 2);
        const style = getComputedStyle(chip);
        const radius = Math.min(parseFloat(style.borderTopRightRadius), pill.width / 2, pill.height / 2);
        // Check the furthest corner of each word and the clock against the rounded inner border.
        const inside = rect => {
          const dx = Math.max(0, radius + pill.left - rect.left, rect.right - pill.right + radius);
          const dy = Math.max(0, radius + pill.top - rect.top, rect.bottom - pill.bottom + radius);
          return rect.width > 0 && rect.height > 0 && Math.hypot(dx, dy) <= radius - parseFloat(style.borderLeftWidth) + .5;
        };
        const label = chip.querySelector(':scope > span');
        const words = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        const range = document.createRange(), badWords = [];
        for (let text; (text = words.nextNode());) {
          for (const match of text.data.matchAll(/\S+/g)) {
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            const rects = [...range.getClientRects()];
            if (!rects.length || rects.some(r => !inside(r) || Math.abs(r.top - rects[0].top) > 1)) badWords.push(match[0]);
          }
        }
        return { label: label.innerText, badWords, clockInside: inside(chip.querySelector('svg').getBoundingClientRect()),
          gap: run.left - pill.right, runWidth: run.width, runHeight: run.height, runHit: button.contains(hit),
          rowOverflow: row.scrollWidth - row.clientWidth, labelOverflow: label.scrollWidth - label.clientWidth };
      });
    }, { name, plans });
    record.pills[name] = geometry;
    await shot('pills-' + name, actions);
    assert.equal(geometry.length, plans.length);
    assert.equal(await actions.locator('[data-schedule-action^="' + name + '"]').count(), plans.length);
    // Keep comparison frames for every width even when the old stylesheet overflows.
    for (const row of geometry) {
      if (!row.label || !row.clockInside || row.badWords.length || row.gap < 4 ||
        !row.runHit || row.runWidth < (phone ? 60 : 55) || row.runHeight < (phone ? 44 : 32) ||
        row.rowOverflow > 1 || row.labelOverflow > 1) faults.push([record.key, name, row]);
    }
  }
}

async function exercise(context, key, topic, phone, origin, { root, view, cover_revision, setWinds, changeWarning, fullWeek }) {
  const page = await context.newPage(), commands = [];
  const record = { key, shots: [] };
  results.push(record);
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => faults.push([key, error.message, error.stack]));
  const reads = new Set();
  let readCount = 0;
  page.on('requestfinished', request => reads.delete(request));
  page.on('requestfailed', request => reads.delete(request));
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) {
      reads.add(request);
      readCount++;
    }
    if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind.startsWith('action.'))
      commands.push(request.postDataJSON());
  });
  // Reloading during a cover refresh aborts its outstanding fetches in WebKit.
  async function reloadAfterReads() {
    for (let turn = 0; turn < 100; turn++) {
      const before = readCount;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (reads.size || before !== readCount) continue;
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      return;
    }
    assert.fail('Cover reads did not settle before reload');
  }
  // Only advance the display to show marks instead of the recent result. Core's
  // action times, revision, schedule and receipts all use its own clock.
  await page.addInitScript(() => {
    const now = Date.now;
    Date.now = () => now() + 7200000;
  });
  const sheet = page.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
  const actions = sheet.locator('.cover-actions'), rows = actions.locator('.cover-action');
  const forecast = rows.first(), chip = id => actions.locator('[data-schedule-action="' + id + '"]');
  const dialog = page.locator('dialog.cover-schedule-picker[open]');
  const press = node => phone ? node.tap() : node.click();
  const button = name => dialog.getByRole('button', { name, exact: true });
  const shot = async (name, node) => {
    await page.mouse.move(1, 1);
    await node.evaluate(async el => {
      await document.fonts.ready;
      el.scrollIntoView({ block: 'center' });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    const overflow = await node.evaluate(el => el.scrollWidth - el.clientWidth);
    if (!pills) assert.ok(overflow <= 1, name);
    else if (overflow > 1) faults.push([key, name, { overflow }]);
    await node.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    record.shots.push(name);
  };
  async function edit(id) {
    await press(chip(id));
    await dialog.waitFor();
    const geometry = await dialog.evaluate(el => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, width: r.width,
        height: r.height, viewport: [innerWidth, innerHeight], scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    const { x, y, right, bottom, viewport: [w, h] } = geometry;
    assert.ok(x >= -1 && y >= -1 && right <= w + 1 && bottom <= h + 1, JSON.stringify(geometry));
    if (phone) assert.ok(Math.abs(bottom - h) <= 1 && Math.abs(x) <= 1 && y > 60, JSON.stringify(geometry));
    const sizes = await dialog.locator('.cover-schedule-field select').evaluateAll(fields =>
      fields.map(field => field.getBoundingClientRect().height));
    assert.ok(sizes.every(size => size >= (phone ? 44 : 40)), JSON.stringify(sizes));
    record.geometry = geometry;
  }
  async function apply(name, id, expected) {
    const count = commands.length;
    await press(button(name));
    await dialog.waitFor({ state: 'detached' });
    assert.equal(commands.length, count + 1);
    const req = commands.at(-1);
    assert.equal(req.kind, 'action.schedule');
    assert.equal(req.target.message_id, root);
    assert.equal(req.args.action_id, id);
    assert.equal(req.expected.cover_revision, cover_revision);
    const latest = await view();
    assert.equal(latest.cover_revision, cover_revision);
    const plan = latest.cover.actions.find(action => action.id === id).schedule;
    if (expected === null) assert.equal(plan, undefined);
    else for (const [field, value] of Object.entries(expected)) assert.equal(plan[field], value, field);
    return plan;
  }
  try {
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await forecast.waitFor();
    await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), key.split('-')[2]);
    assert.equal(await rows.count(), 4);
    if (pills) {
      // Change only the notification checkbox on a real compact schedule.
      const { days, ...fields } = fullWeek;
      for (const tell_when_done of [false, true]) {
        const prior = await chip('forecast').locator('span').first().elementHandle();
        await edit('forecast');
        assert.equal(await dialog.getByRole('button', { pressed: true }).count(), 7);
        const tell = dialog.getByLabel("Tell me when it's done");
        assert.equal(await tell.isChecked(), !tell_when_done);
        await press(tell);
        const saved = await apply('Save', 'forecast', { ...fields, tell_when_done });
        assert.deepEqual(saved.days, days);
        await prior.waitForElementState('hidden');
      }
      record.saved = commands.map(request => request.args.schedule);
      await checkPills(actions, shot, record, phone);
      assert.equal(commands.length, 2);
      return;
    }
    assert.match(await forecast.innerText(), /last run 2 h ago/);
    await shot('rows', sheet);
    if (before) {
      assert.equal(await actions.locator('.cover-action-schedule,.cover-history-toggle').count(), 0);
      return;
    }
    assert.equal(await actions.locator('.cover-action-schedule').count(), 4);
    const trigger = forecast.locator('.cover-history-toggle');
    await press(trigger);
    const lines = forecast.locator('.cover-history-line');
    assert.equal(await lines.count(), 10);
    const first = lines.first().locator('a');
    await first.getByText('Clear until noon.', { exact: true }).waitFor();
    await lines.last().getByText('Clear until noon.', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('#messages .cover-history-line .cover-action-reply').length === 9 &&
      [...document.querySelectorAll('#messages .cover-history-line .cover-action-reply')].every(el => el.textContent === 'Clear until noon.'));
    const runs = (await view()).cover.actions[0].runs;
    assert.ok((await first.getAttribute('href')).includes(runs[0].reply_message_id));
    assert.match(await lines.first().innerText(), /Run by you/);
    const failed = lines.nth(1);
    await press(failed.getByRole('button', { name: 'Show why' }));
    await failed.getByText(/Try the harbor station instead/).waitFor();
    assert.ok((await failed.locator('a').getAttribute('href')).includes(runs[1].run_message_id));
    await shot('history', forecast.locator('.cover-history'));
    await press(forecast.locator('.cover-history-fewer'));
    assert.equal(await lines.count(), 0);
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    for (const [id, scheduled] of [['forecast', true], ['winds', false]]) {
      const height = await chip(id).evaluate(el => el.getBoundingClientRect().height);
      assert.ok(Math.abs(height - (phone ? 44 : scheduled ? 32 : 28)) <= 1, id + ' ' + height);
    }
    await edit('forecast');
    assert.match(await dialog.innerText(), /Next: starts 7:00 AM/);
    const background = name => button(name).evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(await background('Remove schedule'), await background('Pause'));
    assert.notEqual(await background('Save'), await background('Pause'));
    await shot('picker', dialog);
    await page.screenshot({ path: join(out, key + '-page.png') });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await chip('forecast').evaluate(el => el === document.activeElement));
    await edit('forecast');
    if (phone) await page.touchscreen.tap(3, 3);
    else await page.mouse.click(3, 3);
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await chip('forecast').evaluate(el => el === document.activeElement));
    assert.equal(commands.length, 0);
    await edit('tide');
    assert.ok(await button('Skip').isDisabled());
    await apply('Resume', 'tide', { paused: false });
    await actions.locator('[data-schedule-action="tide"]:not(.is-paused)').waitFor();
    await edit('tide');
    await apply('Pause', 'tide', { paused: true });
    await actions.locator('[data-schedule-action="tide"].is-paused').waitFor();
    // A second turn must use the updated plan, even on the same cover revision.
    await edit('tide');
    await apply('Resume', 'tide', { paused: false });
    await actions.locator('[data-schedule-action="tide"]:not(.is-paused)').waitFor();
    await edit('tide');
    await apply('Pause', 'tide', { paused: true });
    await actions.locator('[data-schedule-action="tide"].is-paused').waitFor();
    await edit('forecast');
    const slot = (await view()).cover.actions[0].schedule.slot_ms;
    const skip = await dialog.getByRole('button', { name: /^Skip / }).innerText();
    await apply(skip, 'forecast', { skip_next_ms: slot });
    await edit('winds');
    const tell = dialog.getByLabel("Tell me when it's done"), ask = dialog.getByLabel('Ask me before it runs');
    const preset = dialog.getByLabel('How often');
    assert.ok(await tell.isChecked() && !await ask.isChecked() && await ask.isEnabled());
    await preset.selectOption('custom');
    for (const day of ['Tuesday', 'Thursday']) await press(button(day));
    await dialog.getByLabel('Timing').selectOption('ready');
    await dialog.getByLabel('Time', { exact: true }).fill('07:15');
    assert.ok(await tell.isChecked() && !await ask.isChecked());
    await shot('custom', dialog);
    await tell.uncheck();
    const value = dialog.getByLabel('Time', { exact: true });
    await value.fill('07:13');
    const prior = commands.length;
    await press(button('Schedule'));
    assert.equal(commands.length, prior);
    assert.ok(await value.evaluate(input => !input.validity.valid));
    await value.fill('07:15');
    const custom = await apply('Schedule', 'winds', { kind: 'custom', time: '07:15', aim: 'ready',
      tell_when_done: false, confirm_first: false, tz });
    assert.deepEqual(custom.days, [1, 3, 5]);
    await chip('winds').getByText(/Mon, Wed, Fri ready by 7:15 AM/).waitFor();
    await edit('winds');
    assert.match(await dialog.innerText(), /ready by 7:15 AM/);
    await preset.selectOption('every_hours');
    await dialog.getByLabel('Every (hours)').fill('6');
    await apply('Save', 'winds', { kind: 'every_hours', every_hours: 6 });
    await chip('winds').getByText(/Every 6 h/).waitFor();
    await edit('winds');
    await preset.selectOption('after_activity');
    await dialog.getByLabel('At most every (hours)').fill('3');
    await apply('Save', 'winds', { kind: 'after_activity', min_gap_hours: 3 });
    await chip('winds').getByText(/at most every 3 h/).waitFor();
    await edit('winds');
    await preset.selectOption('once');
    await dialog.getByLabel('Time', { exact: true }).fill('09:30');
    await apply('Save', 'winds', { kind: 'once' });
    await chip('winds').getByText(/Once .*9:30 AM/).waitFor();
    await edit('winds');
    await apply('Remove schedule', 'winds', null);
    await actions.locator('[data-schedule-action="winds"]:not(.has-schedule)').waitFor();
    await edit('publish');
    const note = dialog.locator('.cover-schedule-note');
    const warning = 'Runs without asking · The bulletin goes to every crew.';
    assert.ok(await tell.isChecked() && await ask.isChecked() && await ask.isEnabled());
    assert.equal(await note.textContent(), '');
    await shot('warning-default', dialog);
    const count = commands.length;
    await press(ask);
    assert.equal(await ask.isChecked(), false);
    assert.equal(await note.textContent(), warning);
    assert.equal(commands.length, count);
    await shot('warning-off', dialog);
    await apply('Schedule', 'publish', { confirm_first: false, tell_when_done: true });
    await actions.locator('[data-schedule-action="publish"].has-schedule').waitFor();
    await reloadAfterReads();
    await edit('publish');
    assert.equal(await ask.isChecked(), false);
    assert.equal(await note.textContent(), warning);
    await press(tell);
    await apply('Save', 'publish', { confirm_first: false, tell_when_done: false });
    // Core accepts one-time instants between picker steps. A checkbox edit
    // must neither block on the native input nor drop seconds or milliseconds.
    const once_at = new Date(Date.now() + 2 * 86400000).setUTCHours(9, 5, 42, 123);
    await setWinds({ kind: 'once', once_at, tz: 'UTC', tell_when_done: true });
    // Wait for the same live cover to receive the out-of-band schedule change.
    await chip('winds').getByText(/Once .*9:05 AM/).waitFor({ timeout: 20000 });
    await edit('winds');
    assert.ok(await value.evaluate(input => input.validity.valid));
    await tell.uncheck();
    await apply('Save', 'winds', { kind: 'once', once_at, tz: 'UTC', tell_when_done: false });
    // Core accepts more than one day on a Weekly schedule. A checkbox
    // edit must leave its timing intact, and adding Tuesday must keep Wed.
    const weekly = { kind: 'weekly', time: '07:15', aim: 'ready', tz };
    await setWinds({ ...weekly, days: [1, 3], tell_when_done: true });
    await chip('winds').getByText(/Mon, Wed ready by 7:15 AM/).waitFor({ timeout: 20000 });
    await edit('winds');
    for (const day of ['Monday', 'Wednesday']) assert.equal(await button(day).getAttribute('aria-pressed'), 'true');
    assert.equal(await button('Tuesday').getAttribute('aria-pressed'), 'false');
    await shot('weekly', dialog);
    const priorLabel = await chip('winds').locator('span').first().elementHandle();
    await tell.uncheck();
    const unchanged = await apply('Save', 'winds', { ...weekly, tell_when_done: false });
    assert.deepEqual(unchanged.days, [1, 3]);
    // The label text stays the same. Wait for the post-save cover repaint
    // before starting a second edit of the refreshed plan.
    await priorLabel.waitForElementState('hidden');
    await edit('winds');
    assert.equal(await tell.isChecked(), false);
    await press(button('Tuesday'));
    const added = await apply('Save', 'winds', weekly);
    assert.deepEqual(added.days, [1, 2, 3]);
    await chip('winds').getByText(/Mon, Tue, Wed ready by 7:15 AM/).waitFor();
    await changeWarning();
    await reloadAfterReads();
    await edit('publish');
    assert.ok(await ask.isChecked() && await ask.isEnabled());
    assert.equal(await note.textContent(), 'Asking again: the action changed');
    await shot('warning-reset', dialog);
    await press(ask);
    assert.equal(await note.textContent(), 'Runs without asking · Also sends to visitors.');
    await press(button('Cancel'));
    assert.equal(commands.length, new Set(commands.map(req => req.operation_id)).size);
    record.schedules = commands.length;
    console.log(key, 'passed', record.schedules);
  } catch (error) {
    console.error(key, await actions.allInnerTexts(), await dialog.allInnerTexts(), faults);
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  }
}

try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const command = async (kind, target, args, expected) => committed(await api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, ...expected },
  }));
  await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Weather', team: [agent] }] });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const widths = pills ? [320, 390, 500, 1440] : [390, 1440];
  for (const width of widths) for (const look of ['black', 'paper']) {
    if (flags.includes('--quick') && (width !== (flags.includes('--desktop') ? 1440 : 390) || look !== 'black')) continue;
    const key = [engine, width, look].join('-'), phone = width <= 500, topic = 'weather-' + key;
    const data = await setup(topic, actor, agent, command);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone, colorScheme: 'light', timezoneId: tz });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await exercise(context, key, topic, phone, origin, data);
    } finally { await context.close(); }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, engine + '.json'), JSON.stringify({ build, results, faults }, null, 2) + '\n');
}
