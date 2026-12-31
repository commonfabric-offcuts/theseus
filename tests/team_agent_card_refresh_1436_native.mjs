import { modulePattern } from './served_modules.mjs';
// Run from the tree being measured so the fixture serves that tree's web modules.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
const errors = [];
const results = {};
let browser, page;

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'agent-card-messages-1185' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1440, height: 980 }, reducedMotion: 'reduce', colorScheme: 'dark' });
  page.setDefaultTimeout(12000);
  results.departures = [];
  page.on('pageerror', error => {
    // WebKit may cancel a best-effort timing report from the departing
    // document. Classify only this labelled pagehide request.
    if (engine === 'webkit' && error.stack?.includes('departingTimingReport') &&
        error.stack.startsWith('Fetch API cannot load ' + origin + '/api/command due to access control checks.')) {
      results.departures.push(error.stack);
    } else errors.push(error.stack ?? error.message);
  });
  await page.addInitScript(() => {
    localStorage.setItem('theseus-look', 'black');
    let leaving = false;
    window.addEventListener('pagehide', () => { leaving = true; }, true);
    const fetch = window.fetch.bind(window);
    function departingTimingReport(url, init) { return fetch(url, init); }
    window.fetch = (url, init) => {
      if (leaving && url === '/api/command' && JSON.parse(init.body).kind === 'performance.record')
        return departingTimingReport(url, init);
      return fetch(url, init);
    };
  });
  // Capture the real Agents page. No fixture-only hooks in the shipped client.
  await page.route(url => modulePattern('team-agent-cards.js').test(url.pathname), async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() + `
      const render = TeamCardViews.prototype.render;
      TeamCardViews.prototype.render = function (page, row) {
        window.testTeam = page;
        return render.call(this, page, row);
      };` });
  });
  const builder = page.locator('.team-agent-card[data-team-actor="agent-a"]');
  const ready = async path => {
    await page.goto(origin + path);
    await page.locator('body[data-ready=true]').waitFor();
    if (path.startsWith('/?topic')) await page.getByRole('tab', { name: 'Agents', exact: true }).click();
    await builder.locator('.agent-card-hours').waitFor();
    await builder.locator('[data-agent-card-section=latest] a').first().waitFor();
    await page.waitForFunction(() => {
      const { cards } = window.testTeam;
      return cards.visible.size > 0 && !cards.reading && !cards.calendar.reading && !cards.messages.reading &&
        [...cards.visible].every(id => cards.cache.has(id) && cards.messages.cache.has(id));
    });
    await page.evaluate(() => {
      const page = window.testTeam;
      const { cards, grid } = page;
      const card = id => grid.querySelector(`[data-team-actor="${id}"]`);
      const actor = 'agent-a';
      const builder = () => card(actor);
      const update = change => {
        const items = page.answer.items.map(item => item.actor_id === actor ? change(structuredClone(item)) : item);
        page.answer = { ...page.answer, items };
        page.paint();
      };
      const observe = async work => {
        const before = [...grid.querySelectorAll('.team-agent-card')];
        const bars = before.flatMap(node => [...node.querySelectorAll('.agent-calendar-day')]);
        const references = bars.map(node => node.querySelector('.agent-calendar-bar'));
        const active = document.activeElement;
        const changes = [];
        const observer = new MutationObserver(records => changes.push(...records));
        observer.observe(grid, { childList: true, subtree: true, attributes: true, characterData: true });
        try {
          await work();
          await new Promise(requestAnimationFrame);
          changes.push(...observer.takeRecords());
        } finally { observer.disconnect(); }
        const of = record => record.target.nodeType === 1 ? record.target : record.target.parentElement;
        const touched = new Set(changes.map(record => of(record)?.closest('.agent-calendar-day')).filter(Boolean));
        return {
          cards: before.length, kept: before.filter(node => node === card(node.dataset.teamActor)).length,
          bars: bars.length, keptBars: bars.filter((node, i) => grid.contains(node) &&
            node.querySelector('.agent-calendar-bar') === references[i]).length,
          barWrites: touched.size,
          mutations: changes.length,
          sibling: changes.filter(record => before.some(node => node.dataset.teamActor !== actor && node.contains(record.target))).length,
          targets: [...new Set(changes.map(record => of(record)?.className || record.attributeName || record.type))].slice(0, 20),
          sameFocus: document.activeElement === active,
        };
      };
      window.probe = { page, cards, actor, card, builder, update, observe };
    });
  };
  await ready('/?topic=t1');
  results.topicWait = await page.evaluate(async () => {
    const { observe, page, actor, builder } = window.probe;
    const original = page.waitSummary.bind(page);
    const value = structuredClone(original(actor));
    value.count++;
    value.wait_counts.questions++;
    const latest = builder().querySelector('[data-agent-card-section=latest]');
    const open = builder().querySelector('.agent-card-wait-open');
    const stats = await observe(() => {
      page.waitSummary = id => id === actor ? value : original(id);
      page.paint();
    });
    return { ...stats, updated: builder().querySelector('.agent-card-waits-title').textContent.endsWith(String(value.count)),
      retainedLatest: latest.isConnected, retainedWait: open.isConnected };
  });
  results.retiring = await page.evaluate(() => {
    const { page, cards, actor, builder } = window.probe;
    const card = builder();
    const agent = page.buttons.get(actor).get('agent');
    const wait = card.querySelector('.agent-card-wait-open');
    // Leave a confirmation in place while the background read updates waits.
    cards.retiring.set(actor, card);
    try {
      const summary = page.waitSummary(actor);
      summary.count++;
      page.paint();
      return { same: builder() === card, registered: agent && page.buttons.get(actor)?.get('agent') === agent,
        wait: wait.isConnected && card.querySelector('.agent-card-waits-title').textContent.endsWith(String(summary.count)) };
    } finally { cards.retiring.delete(actor); }
  });
  results.waitFocus = await page.evaluate(() => {
    const { builder, page, actor } = window.probe;
    // The fixture also has Asks you, which normally hides the compact
    // wait. Exercise the visible fallback as it appears before Asks loads.
    builder().querySelector('.agent-card-messages').remove();
    const open = () => builder().querySelector('.agent-card-wait-open');
    open().focus();
    const focused = document.activeElement === open();
    page.waitSummary(actor).first.dossier_title = 'Revised wait title';
    page.paint();
    return focused && open() === document.activeElement && open().textContent.includes('Revised wait title');
  });
  await builder.locator('.agent-card-gear').click();
  await builder.locator('.team-inline-setup .agent-setup-body > *').first().waitFor();
  results.removedDuringRetirement = await page.evaluate(() => {
    const { page, cards, actor, builder } = window.probe;
    const card = builder();
    const { setup } = cards.mounts.get(actor);
    const roster = page.topicRoster;
    const rows = roster.rows.bind(roster);
    // Simulate a roster read overtaking the receipt. No retirement is sent.
    setup.pending.set('retire', {});
    setup.retainRetirement(true);
    roster.rows = team => rows(team).filter(row => row.actor_id !== actor);
    page.paint();
    const held = card.isConnected && setup.holdsRetirement() &&
      page.buttons.get(actor)?.get('more') === card.querySelector('.agent-card-gear');
    setup.pending.delete('retire');
    const reload = page.reload;
    page.reload = () => page.paint();
    try {
      setup.showRetired({ retirement_id: 'fixture-retirement', undo_until_ms: Date.now() + 60000 });
      const control = page.management.undoControls.get('fixture-retirement');
      const undo = control.button.isConnected && setup.stage.contains(control.button);
      control.button.focus();
      control.finish('Retirement expired');
      return { held, undo, focused: document.activeElement === page.backTarget(),
        removed: !card.isConnected && !cards.mounts.has(actor) && !cards.retiring.has(actor) };
    } finally { page.reload = reload; }
  });
  await page.waitForLoadState('networkidle');
  await ready('/?team=w1');
  await page.locator('.team-agent-card[data-team-actor="agent-b"] .agent-card-hours').waitFor();
  await page.screenshot({ path: join(output, 'grid.png') });
  await builder.screenshot({ path: join(output, 'builder.png') });
  results.quiet = await page.evaluate(async () => {
    const { observe, page } = window.probe;
    return observe(async () => {
      if (!await page.load()) throw Error('Team read failed');
      document.dispatchEvent(new Event('visibilitychange'));
    });
  });
  results.arrival = await page.evaluate(async () => {
    const { page, observe } = window.probe;
    page.arrival = { agent: { id: 'agent-b' }, words: 'Added to this team', onTeam: true,
      color: page.color('agent-b') };
    page.paint();
    return observe(() => page.paint());
  });
  results.minute = await page.evaluate(async () => {
    const { cards, builder, observe, actor } = window.probe;
    const before = builder().querySelector('.agent-card-duration').textContent;
    const now = Date.now() + 60001;
    const original = Date.now;
    Date.now = () => now;
    try {
      const stats = await observe(async () => {
        cards.refresh();
        do { await new Promise(requestAnimationFrame); }
        while (cards.reading || cards.messages.reading || cards.calendar.reading || cards.scheduled || cards.messages.frame != null);
      });
      return { ...stats, advanced: before !== builder().querySelector('.agent-card-duration').textContent,
        calendarRead: cards.calendar.cards.get(actor).ranges.values().next().value.started === now,
        messagesRead: cards.messages.cache.get(actor).started === now, topicsRead: cards.cache.get(actor).started === now };
    } finally { Date.now = original; }
  });
  results.hour = await page.evaluate(async () => {
    const { cards, actor, observe } = window.probe;
    const state = cards.calendar.cards.get(actor);
    const activity = structuredClone(state.activity);
    const index = activity.hours.findIndex(hour => !hour.act_count);
    activity.hours[index].act_count++;
    activity.act_count++;
    const stats = await observe(() => { state.activity = activity; cards.calendar.paintActivity(state); });
    return { ...stats, label: state.activityView.grid.children[index].getAttribute('aria-label') };
  });
  // Restore the wall clock before measuring mutations from data alone.
  await page.evaluate(() => window.testTeam.cards.refresh());
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const queue = builder.locator('[data-team-action=deliveries]');
  await queue.focus();
  results.queue = await page.evaluate(async () => {
    const { observe, update, builder } = window.probe;
    const count = Number(document.activeElement.textContent.split(' ')[0]);
    const stats = await observe(() => update(row => { row.holds.deliveries.count++; return row; }));
    return { ...stats, updated: builder().querySelector('[data-team-action=deliveries]').textContent.startsWith((count + 1) + ' ') };
  });
  await page.keyboard.press('Enter');
  await page.locator('.team-sheet[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.team-sheet[open]').waitFor({ state: 'hidden' });
  results.queueReturned = await queue.evaluate(node => document.activeElement === node);
  await builder.locator('.agent-card-build-link').first().focus();
  results.pieces = await page.evaluate(async () => {
    const { observe, update, builder } = window.probe;
    const stats = await observe(() => update(row => {
      row.holds.pieces.count++;
      row.holds.pieces.targets.push({ workspace_id: 'w1', item_number: 229 });
      return row;
    }));
    return { ...stats, links: builder().querySelectorAll('.agent-card-build-link').length };
  });
  await builder.locator('.agent-card-location').focus();
  results.action = await page.evaluate(async () => {
    const { observe, update, builder } = window.probe;
    const stats = await observe(() => update(row => {
      row.now = { state: 'idle', since_ms: Date.now() - 600000, where: { topic_id: 't1', title: 'New work' } };
      row.last_recorded_act.recorded_ms = Date.now() - 300000;
      return row;
    }));
    return { ...stats, status: builder().querySelector('.agent-card-status').textContent,
      where: builder().querySelector('.agent-card-where').textContent };
  });
  await page.waitForFunction(() => !window.testTeam.cards.messages.reading && window.testTeam.cards.messages.frame == null);
  await builder.locator('[data-agent-card-section=latest] a').first().focus();
  results.reply = await page.evaluate(async () => {
    const { cards, actor, observe, builder } = window.probe;
    const messages = cards.messages;
    const value = structuredClone(messages.cache.get(actor).value);
    const asks = builder().querySelector('[data-agent-card-section=asks]');
    const answer = asks.querySelector('[data-agent-card-ask] button');
    value.more_for_you = (value.more_for_you ?? 0) + 1;
    value.latest.unshift({ ...value.latest[0], message_id: 'm-new', excerpt: 'A new reply arrived', sent_ms: Date.now() });
    const stats = await observe(() => messages.paint(messages.entries.get(actor), value));
    return { ...stats, keptAsks: asks.isConnected && answer.isConnected,
      newest: builder().querySelector('.agent-card-latest-words').textContent };
  });
  results.overflow = await page.evaluate(async () => {
    const { cards, actor, builder } = window.probe;
    const messages = cards.messages;
    const entry = messages.entries.get(actor);
    const value = structuredClone(messages.cache.get(actor).value);
    value.latest = Array.from({ length: 5 }, (_, i) => ({ ...value.latest[0], message_id: 'm-fifth-' + i }));
    messages.paint(entry, value);
    const section = builder().querySelector('[data-agent-card-section=latest]');
    const fifth = section.querySelectorAll('a')[4];
    fifth.focus();
    const started = document.activeElement === fifth;
    value.latest.unshift({ ...value.latest[0], message_id: 'm-first' });
    messages.paint(entry, value);
    await new Promise(requestAnimationFrame);
    const more = builder().querySelector('[data-agent-card-focus=latest-more]');
    const moved = document.activeElement === more && fifth.hidden;
    window.probe.fifth = fifth;
    return { started, moved };
  });
  if (results.overflow.moved) await page.keyboard.press('Enter');
  results.overflow.revealed = await page.evaluate(() => window.probe.fifth.isConnected && !window.probe.fifth.hidden);
  await builder.locator('.agent-card-gear').click();
  await builder.locator('.team-inline-setup .agent-setup-body > *').first().waitFor();
  results.setup = await page.evaluate(async () => {
    const { observe, update, builder } = window.probe;
    const setup = builder().querySelector('.team-inline-setup');
    const stats = await observe(() => update(row => { row.holds.deliveries.count++; return row; }));
    return { ...stats, retained: setup.isConnected, count: builder().querySelector('[data-team-action=deliveries]').textContent };
  });
  await builder.locator('.team-inline-setup').getByRole('button', { name: 'Done', exact: true }).click();
  await builder.locator('.team-inline-setup').waitFor({ state: 'detached' });
  await builder.locator('.pill-name').hover();
  results.held = await page.evaluate(() => {
    const { page, actor, card } = window.probe;
    const first = page.grid.firstElementChild;
    const original = page.waitSummary.bind(page);
    page.waitSummary = id => id === 'agent-b' ? { ...original(actor), first: { ...original(actor).first, order: [0, 0] } } : original(id);
    page.paint();
    return { sameFirst: first === page.grid.firstElementChild, pending: page.waitOrderPending,
      present: Boolean(card('agent-b')), pointer: page.pointerInGrid };
  });
  await page.mouse.move(1, 1);
  await page.locator('.team-filter').first().focus();
  await page.waitForFunction(() => window.testTeam.grid.firstElementChild.dataset.teamActor === 'agent-b');
  results.reordered = true;
  await builder.locator('.pill-name').focus();
  results.members = await page.evaluate(() => {
    const { page, card, builder } = window.probe;
    const active = document.activeElement;
    const original = page.answer.items;
    const member = card('scribe');
    page.answer.items = original.filter(row => row.actor_id !== 'scribe');
    page.paint();
    const removed = !member.isConnected && !page.cards.mounts.has('scribe');
    page.answer.items = original;
    page.paint();
    const added = Boolean(card('scribe')) && member !== card('scribe');
    const previous = builder();
    page.answer.items = original.map(row => row.actor_id === 'agent-a' ? { ...row, seat_state: 'ended' } : row);
    const keptFocus = document.activeElement === active;
    page.paint();
    const ended = !previous.isConnected && builder().hasAttribute('data-ended-agent');
    const endedFocus = builder().contains(document.activeElement);
    page.answer.items = original;
    page.paint();
    return { removed, added, keptFocus, ended, endedFocus, restored: builder().dataset.cardLook === 'agent' };
  });
  await page.locator('.team-filter').filter({ hasText: 'Hosted' }).press('Enter');
  await page.waitForFunction(() => window.testTeam.filter.id === 'hosted');
  results.filtered = await page.evaluate(() => {
    const { page, card } = window.probe;
    return !card('owner') && Boolean(card('agent-a')) && page.filter.id === 'hosted';
  });
  await page.locator('.team-filter').filter({ hasText: 'Retired' }).click();
  await builder.waitFor({ state: 'detached' });
  await page.locator('.team-filter').filter({ hasText: 'Everyone' }).click();
  await builder.waitFor();
  await page.waitForFunction(() => {
    const { cards, retiredPage } = window.testTeam;
    return !retiredPage.loading && !cards.reading && !cards.messages.reading && !cards.calendar.reading;
  });
  await page.waitForLoadState('networkidle');
  await page.goto(origin + '/?team=health-work');
  await page.waitForFunction(() => window.testTeam?.workspace === 'health-work');
  results.outcome = await page.evaluate(() => !window.testTeam.grid.querySelector('[data-team-actor=scribe]'));
  assert.deepEqual(errors, []);
  for (const name of ['quiet', 'arrival', 'minute', 'hour', 'queue', 'pieces', 'action', 'reply', 'setup', 'topicWait']) {
    const value = results[name];
    assert.ok(value.cards > 0 && value.bars >= 12, name);
    assert.equal(value.kept, value.cards, name + ' kept all cards');
    assert.equal(value.keptBars, value.bars, name + ' kept all bars');
    assert.equal(value.barWrites, Number(name === 'hour'), name + ' changed bars');
    assert.ok(value.sameFocus, name + ' focus');
    if (name !== 'minute') assert.equal(value.sibling, 0, name + ' sibling');
  }
  assert.equal(results.quiet.mutations, 0);
  assert.equal(results.arrival.mutations, 0);
  assert.ok(results.minute.advanced && results.minute.calendarRead && results.minute.messagesRead && results.minute.topicsRead);
  assert.match(results.hour.label, /1 act$/);
  assert.ok(results.queue.updated && results.queueReturned);
  assert.equal(results.pieces.links, 2);
  assert.match(results.action.status, /Idle10 min/);
  assert.match(results.action.where, /New work.*Wrote 5 min ago/);
  assert.ok(results.waitFocus);
  assert.deepEqual(results.retiring, { same: true, registered: true, wait: true });
  assert.deepEqual(results.removedDuringRetirement, { held: true, undo: true, focused: true, removed: true });
  assert.deepEqual(results.overflow, { started: true, moved: true, revealed: true });
  assert.ok(results.topicWait.updated && results.topicWait.retainedLatest && results.topicWait.retainedWait);
  assert.equal(results.reply.newest, 'A new reply arrived');
  assert.ok(results.reply.keptAsks && results.setup.retained && results.setup.count.startsWith('9 '));
  assert.ok(Object.values(results.held).every(Boolean) && results.reordered);
  assert.ok(Object.values(results.members).every(Boolean) && results.filtered && results.outcome);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 4000 }).catch(() => {});
  console.error(errors, fixture.errors());
  throw error;
} finally {
  await writeFile(join(output, 'mutations.json'), JSON.stringify({ engine, ...results, errors }, null, 2) + '\n');
  await browser?.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
