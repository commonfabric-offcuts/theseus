import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode] = process.argv.slice(2);
assert.ok(output);
const baseline = mode === 'baseline';
const failureProbe = process.env.AIM_WHEELHOUSE_FAILURES === '1';
const surface = process.env.AIM_WHEELHOUSE_SURFACE ?? 'conversation';
await mkdir(output, { recursive: true });
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixturePath = fileURLToPath(new URL('./fixtures/agents_wheelhouse_1500.py', import.meta.url));
const failures = [], reports = [];
const views = new Set(['workspace_team', 'workspace_team_card_calendar', 'workspace_team_card_outputs']);
const rowSelector = '.agent-wheelhouse-row';
const hourSelector = '.agent-wheelhouse-hour';

function configurations(engine, size) {
  return [1440, 390].flatMap(width => ['black', 'paper'].flatMap(look =>
    ['light', 'dark'].map(scheme => ({ width, look, scheme, label: `${engine}-${size}-${width}-${look}-${scheme}` }))))
    .filter(({ width, look, scheme, label }) => (size === 6 || (width === 1440) === (look === 'black') ||
      (width === 390) === (scheme === 'dark')) && label.includes(process.env.AIM_WHEELHOUSE_CASE ?? ''));
}

async function readTouch(page, engine, row, tip) {
  await row.evaluate(item => item.blur());
  const cells = row.locator(hourSelector);
  await cells.nth(3).scrollIntoViewIfNeeded();
  const before = await cells.nth(3).boundingBox(), after = await cells.nth(9).boundingBox();
  const point = box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const start = point(before), end = point(after);
  const inspected = index => cells.nth(index).and(row.locator('[data-active]')).waitFor();
  if (engine === 'chromium') {
    const input = await page.context().newCDPSession(page);
    try {
      await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      await inspected(3);
      for (const step of [.25, .5, .75, 1]) {
        await input.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: start.x + (end.x - start.x) * step, y: end.y }],
        });
      }
      await inspected(9);
      await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await input.detach(); }
  } else {
    // The WebKit driver exposes native tap, but no native touch-move API.
    await page.touchscreen.tap(start.x, start.y);
    await inspected(3);
    await row.locator('.agent-wheelhouse-bars').evaluate((bars, { start, end }) => {
      const capture = bars.setPointerCapture;
      bars.setPointerCapture = () => {};
      try {
        for (const [type, point] of [['pointerdown', start], ['pointermove', end], ['pointerup', end]]) {
          bars.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 101,
            pointerType: 'touch', isPrimary: true, clientX: point.x, clientY: point.y }));
        }
      } finally { bars.setPointerCapture = capture; }
    }, { start, end });
    await inspected(9);
  }
  await tip.waitFor();
  await page.waitForTimeout(750);
  assert.equal(await tip.isVisible(), true);
  await tip.waitFor({ state: 'hidden', timeout: 2600 });
  return engine === 'chromium' ? 'native press and slide' : 'native tap and modeled slide';
}

function newestFrom(answers, ids) {
  const ordered = ids.flatMap(id => answers.flatMap(answer => answer.items
    .filter(item => item.actor_id === id).flatMap(item => item.outputs.map(output => ({ id, output })))));
  return ordered.sort((a, b) => b.output.recorded_ms - a.output.recorded_ms).slice(0, 6);
}

async function checkPartialAndMidnight(page, fixture, { label }) {
  const stages = new Map([
    ['workspace_team_card_calendar', []],
    ['workspace_team_card_outputs', []],
  ]);
  const release = Promise.withResolvers(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    const batches = stages.get(name);
    if (!batches) return route.continue();
    batches.push(args.actor_ids);
    if (batches.length !== 2) return route.continue();
    await release.promise;
    return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'The second batch is unavailable.' } } });
  });
  const wheelhouse = page.locator('.agent-wheelhouse');
  const activityNote = wheelhouse.locator('.agent-wheelhouse-heading').nth(0).locator('.agent-wheelhouse-note');
  const outputNote = wheelhouse.locator('.agent-wheelhouse-heading').nth(1).locator('.agent-wheelhouse-note');
  const activityRetry = page.getByRole('button', { name: 'Retry reading team activity' });
  const outputRetry = page.getByRole('button', { name: 'Retry reading team outputs' });
  const tiles = wheelhouse.locator('.agent-wheelhouse-outputs .file-tile');
  const shot = phase => wheelhouse.screenshot({ path: join(output, `${label}-${phase}.png`) });
  try {
    await page.goto(fixture.origin + '/?' + new URLSearchParams({ topic: fixture.conversation, view: 'agents' }));
    await activityNote.filter({ hasText: /^8 of 12 agents$/ }).waitFor();
    await outputNote.filter({ hasText: /^newest from 8 of 12 agents$/ }).waitFor();
    assert.equal(await activityRetry.count(), 0);
    assert.equal(await outputRetry.count(), 0);
    assert.equal(await wheelhouse.locator('.agent-wheelhouse-bars[data-unread]').count(), 4);
    assert.equal(await tiles.filter({ hasText: 'Workshop producer' }).count(), 0);
    assert.ok(await tiles.count() > 0);
  } finally { release.resolve(); }
  await activityRetry.waitFor();
  await outputRetry.waitFor();
  assert.equal(await activityNote.textContent(), '8 of 12 agents');
  assert.equal(await outputNote.textContent(), 'newest from 8 of 12 agents');
  const partialNames = await tiles.locator('.file-name').allTextContents();
  await shot('partial');
  await activityRetry.click();
  await outputRetry.click();
  await activityNote.filter({ hasText: /one scale for everyone/ }).waitFor();
  await outputNote.filter({ hasText: 'newest 6 across the team' }).waitFor();
  assert.equal(await wheelhouse.locator('.agent-wheelhouse-bars[data-unread]').count(), 0);
  assert.equal(await tiles.filter({ hasText: 'Workshop producer' }).count(), 6);
  assert.equal(await activityRetry.count(), 0);
  assert.equal(await outputRetry.count(), 0);
  for (const batches of stages.values()) {
    assert.deepEqual(batches.map(batch => batch.length), [8, 4, 4]);
    assert.deepEqual(batches[2], batches[1]);
  }
  await shot('recovered');
  const newest = tiles.first();
  const time = newest.locator('time');
  const sameTile = await newest.elementHandle();
  const before = await time.textContent();
  assert.match(before, /^\d{2}:\d{2}$/);
  const { midnight, date } = await time.evaluate(node => {
    const recorded = new Date(node.dateTime);
    const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(recorded);
    recorded.setHours(24, 1, 0, 0);
    return { midnight: recorded.getTime(), date };
  });
  await newest.focus();
  await page.clock.setFixedTime(midnight);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await time.filter({ hasText: date }).waitFor();
  assert.equal(await sameTile.evaluate(tile => tile === document.activeElement), true);
  assert.deepEqual(errors, []);
  await shot('midnight');
  return { label, partialNames, recovered: await tiles.count(), before, after: await time.textContent() };
}

async function checkPage(page, fixture, sample, size, engine) {
  const { label, width } = sample;
  const wheelhouse = page.locator('.agent-wheelhouse');
  const gallery = surface === 'team' ? '#team-page' : '.topic-agents-list';
  const grid = page.locator(`${gallery} > .team-grid, ${gallery} > .team-filter-panel > .team-grid`);
  const reads = [], replies = [], errors = [];
  page.on('request', request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/api/view')) return;
    const args = request.postDataJSON();
    if (views.has(args.name)) reads.push(args);
  });
  page.on('response', response => {
    const request = response.request();
    if (request.method() !== 'POST' || !request.url().endsWith('/api/view')) return;
    const args = request.postDataJSON();
    if (!baseline && views.has(args.name)) replies.push({ name: args.name, response });
  });
  page.on('pageerror', error => errors.push(error.message));
  const route = surface === 'team' ? 'team=w1' : new URLSearchParams({
    topic: surface === 'topic' ? fixture.topic : fixture.conversation, view: 'agents',
  }).toString();
  await page.goto(fixture.origin + '/?' + route);
  await page.locator('body[data-ready=true]').waitFor();
  await grid.locator('[data-team-actor=agent-a]').waitFor();
  const study = { label, width, surface, baseline, errors, reads };
  const shot = phase => page.screenshot({ path: join(output, `${label}-${phase}.png`) });
  try {
    if (baseline) {
      assert.equal(await wheelhouse.count(), 0);
      await grid.locator('[data-team-actor=agent-a] .agent-card-hours').waitFor({ state: 'attached' });
      await shot('top');
      return study;
    }
    await wheelhouse.waitFor();
    const order = await wheelhouse.evaluate(root => {
      const siblings = [...root.parentElement.children];
      const first = selector => siblings.findIndex(node => node.matches(selector));
      const at = siblings.indexOf(root);
      return { controlsFirst: first('.team-management-controls') >= 0 && first('.team-management-controls') < at,
        rosterFirst: first('.topic-agent-roster') >= 0 && first('.topic-agent-roster') < at,
        beforeCards: at < first('.team-filters') && at < first('.team-filter-panel, .team-grid') };
    });
    assert.deepEqual(order, { controlsFirst: true, rosterFirst: surface === 'topic', beforeCards: true });
    await page.waitForFunction(({ size, row, hour }) => {
      const rows = [...document.querySelectorAll(row)];
      return rows.length === size && rows.every(item => item.querySelectorAll(hour + ':not([data-unread-hour])').length === 12);
    }, { size, row: rowSelector, hour: hourSelector });
    const tiles = wheelhouse.locator('.agent-wheelhouse-outputs .file-tile');
    if (size > 1) await tiles.nth(5).waitFor();
    const result = await wheelhouse.evaluate(root => {
      const get = selector => root.querySelector(selector);
      const box = root.getBoundingClientRect();
      const rows = [...root.querySelectorAll('.agent-wheelhouse-row')];
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      function luminance(color) {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
          const channel = value / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return .2126 * red + .7152 * green + .0722 * blue;
      }
      let ground = root;
      while (ground.parentElement && getComputedStyle(ground).backgroundColor === 'rgba(0, 0, 0, 0)') ground = ground.parentElement;
      const background = luminance(getComputedStyle(ground).backgroundColor);
      const contrast = value => (Math.max(value, background) + .05) / (Math.min(value, background) + .05);
      const bars = [...root.querySelectorAll('.agent-wheelhouse-hour:not([data-zero]) .agent-wheelhouse-bar')];
      return {
        width: box.width, overflow: document.documentElement.scrollWidth > innerWidth + 1,
        textContrast: contrast(luminance(getComputedStyle(get('.agent-wheelhouse-note')).color)),
        barContrast: bars.length ? Math.min(...bars.map(bar => contrast(luminance(getComputedStyle(bar).backgroundColor)))) : null,
        working: get('.agent-wheelhouse-counts').textContent,
        waiting: get('.agent-wheelhouse-waits').textContent,
        columns: get('.agent-wheelhouse-outputs').ownerDocument.defaultView
          .getComputedStyle(get('.agent-wheelhouse-outputs')).gridTemplateColumns.split(' ').length,
        bars: rows.map(row => {
          const pill = row.querySelector('.pill-name'), style = getComputedStyle(pill);
          return { id: row.dataset.wheelhouseActor, tall: row.getBoundingClientRect().height,
            pill: { title: pill.parentElement.title, width: pill.clientWidth, scroll: pill.scrollWidth,
              line: style.whiteSpace, overflow: style.textOverflow },
            hours: [...row.querySelectorAll('.agent-wheelhouse-hour')].map(hour => ({
              stamp: Number(hour.dataset.wheelhouseHour), count: Number(hour.dataset.count),
              share: Number(hour.style.getPropertyValue('--share')), left: hour.getBoundingClientRect().left,
            })),
          };
        }),
        tiles: [...root.querySelectorAll('.agent-wheelhouse-outputs .file-tile')].map(tile => ({
          title: tile.querySelector('.file-name').textContent,
          author: tile.querySelector('.agent-output-author').textContent,
          href: tile.getAttribute('href'),
        })),
      };
    });
    study.result = result;
    const answer = name => Promise.all(replies.filter(reply => reply.name === name)
      .map(reply => reply.response.json()));
    const team = (await answer('workspace_team')).find(batch => batch.waiting_on_you);
    const calendar = (await answer('workspace_team_card_calendar')).flatMap(batch => batch.items);
    const outputs = await answer('workspace_team_card_outputs');
    const expected = newestFrom(outputs, team.items.map(item => item.actor_id));
    assert.equal(result.tiles.length, size === 1 ? 0 : 6);
    assert.equal(result.overflow, false);
    assert.ok(result.textContrast >= 4.5, `wheelhouse heading contrast ${result.textContrast}`);
    if (result.barContrast !== null) assert.ok(result.barContrast >= 3, `hour bar contrast ${result.barContrast}`);
    assert.equal(result.columns, result.width <= 560 ? 3 : 6);
    assert.equal(result.bars.length, size);
    assert.deepEqual(new Set(result.bars.map(row => row.id)), new Set(fixture.agents));
    assert.deepEqual(result.tiles.map(tile => tile.title.split('Checks for the next shift.')[0]),
      expected.map(entry => entry.output.title));
    assert.deepEqual(result.tiles.map(tile => tile.author),
      expected.map(entry => team.items.find(item => item.actor_id === entry.id).name));
    assert.ok(result.tiles.every(tile => tile.href));
    if (size === 12) {
      assert.ok(expected.every(entry => entry.id === fixture.newest));
      const offscreen = grid.locator(`[data-team-actor="${fixture.newest}"]`);
      assert.ok((await offscreen.boundingBox()).y > 880, 'the newest producer’s card starts offscreen');
      assert.deepEqual(expected.map(entry => entry.output.title), [7, 6, 5, 4, 3, 2].map(index => 'Workshop notes ' + index));
    }
    const byId = new Map(calendar.map(row => [row.actor_id, row.activity.hours]));
    const maximum = Math.max(1, ...calendar.flatMap(row => row.activity.hours.map(hour => hour.act_count)));
    const sorted = result.bars.map(row => row.hours.reduce((sum, hour) => sum + hour.count, 0));
    assert.deepEqual(sorted, [...sorted].sort((a, b) => b - a));
    for (const row of result.bars) {
      assert.deepEqual(row.hours.map(hour => [hour.stamp, hour.count]),
        byId.get(row.id).map(hour => [hour.start_ms, hour.act_count]));
      assert.ok(row.hours.every((hour, i) => hour.share === hour.count / maximum &&
        Math.abs(hour.left - result.bars[0].hours[i].left) < .5));
      if (width === 390) assert.ok(row.tall >= 44);
    }
    if (size === 1) {
      assert.equal(result.working, '1 agent');
      assert.equal(result.waiting, '');
      assert.ok(result.bars[0].hours.every(hour => hour.share === 0));
    } else {
      const long = result.bars.find(row => row.pill.title.length === 300);
      assert.ok(long?.pill.scroll > long?.pill.width);
      assert.equal(long.pill.line, 'nowrap');
      assert.equal(long.pill.overflow, 'ellipsis');
      assert.equal(result.waiting, '1 waiting on you');
    }
    await shot('top');

    const first = wheelhouse.locator(rowSelector).first();
    const tip = wheelhouse.locator('.agent-wheelhouse-tip');
    const cells = first.locator(hourSelector);
    await first.focus();
    await cells.last().and(first.locator('[data-active]')).waitFor();
    await page.keyboard.press('ArrowLeft');
    await cells.nth(10).and(first.locator('[data-active]')).waitFor();
    await page.keyboard.press('ArrowRight');
    await cells.last().and(first.locator('[data-active]')).waitFor();
    assert.match(await tip.textContent(), /acts? · .*–now/);
    const tipBox = await tip.boundingBox(), hostBox = await wheelhouse.boundingBox();
    assert.ok(tipBox.x >= hostBox.x - .5 && tipBox.x + tipBox.width <= hostBox.x + hostBox.width + .5);
    assert.ok(await first.evaluate(row => row.matches(':focus-visible')));
    if (width === 1440) {
      await first.evaluate(row => row.blur());
      await cells.nth(8).hover();
      await cells.nth(8).and(first.locator('[data-active]')).waitFor();
      await shot('hover');
      await cells.nth(8).click();
      assert.equal(await cells.nth(8).getAttribute('data-active'), '');
      const hour = await cells.nth(8).boundingBox(), nextHour = await cells.nth(9).boundingBox();
      await page.mouse.move((hour.x + hour.width + nextHour.x) / 2, hour.y + hour.height / 2);
      assert.equal(await cells.nth(8).getAttribute('data-active'), '');
      await cells.nth(9).hover();
      await cells.nth(9).and(first.locator('[data-active]')).waitFor();
    } else study.touch = await readTouch(page, engine, first, tip);

    if (size > 1) {
      await first.focus();
      await page.keyboard.press('Tab');
      assert.ok(await wheelhouse.locator(rowSelector).nth(1).evaluate(row => row === document.activeElement));
    }
    await first.focus();
    const actor = await first.getAttribute('data-wheelhouse-actor');
    await page.keyboard.press('Enter');
    const focused = grid.locator(`[data-team-actor="${actor}"]`);
    assert.ok(await focused.evaluate(row => row === document.activeElement));
    if (size > 1) {
      const newest = grid.locator(`[data-team-actor="${fixture.newest}"]`);
      await newest.scrollIntoViewIfNeeded();
      await newest.locator('.agent-card-hours').waitFor({ state: 'attached' });
      assert.ok((await newest.locator('.agent-card-hours .agent-calendar-day').count()) >= 12);
      const cardLink = newest.locator('.agent-card-outputs .file-tile').first();
      await cardLink.waitFor({ state: 'attached' });
      assert.equal(await cardLink.getAttribute('href'), result.tiles[0].href);
    }
    for (const name of ['workspace_team_card_calendar', 'workspace_team_card_outputs']) {
      const batches = reads.filter(read => read.name === name).map(read => read.args.actor_ids);
      assert.deepEqual(batches.map(batch => batch.length), size === 12 ? [8, 4] : [size], name);
      assert.deepEqual(new Set(batches.flat()), new Set(fixture.agents), name);
    }
    assert.equal(reads.filter(read => read.name === 'workspace_team' && read.args.card_locations).length, 1);
    if (surface === 'topic') {
      assert.equal(await grid.locator('[data-team-actor=outside-workshop]').count(), 1);
      assert.equal(await wheelhouse.locator('[data-wheelhouse-actor=outside-workshop]').count(), 0);
    }
    assert.deepEqual(errors, []);
    return study;
  } catch (error) {
    await shot('failure').catch(() => {});
    study.error = error.stack;
    reports.push(study);
    throw error;
  }
}

for (const size of [1, 6, 12]) {
  if (failureProbe && size !== 12) continue;
  if (!['chromium', 'webkit'].some(engine => configurations(engine, size).length)) continue;
  const child = spawn('/usr/bin/python3', ['-IB', fixturePath, String(size), surface]);
  const fixture = fixtureControl(child);
  try {
    const ready = await fixture.control({ method: 'ready' });
    for (const engine of ['chromium', 'webkit']) {
      const cases = configurations(engine, size);
      if (!cases.length) continue;
      const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
      try {
        for (const sample of cases) {
          const context = await browser.newContext({ viewport: { width: sample.width, height: 880 },
            locale: 'en-US', timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce',
            colorScheme: sample.scheme, hasTouch: sample.width === 390 });
          await context.addInitScript(look => localStorage.setItem('theseus-look', look), sample.look);
          const page = await context.newPage();
          page.setDefaultTimeout(12000);
          try {
            reports.push(failureProbe ? await checkPartialAndMidnight(page, ready, sample) :
              await checkPage(page, ready, sample, size, engine));
            console.log(sample.label, baseline ? 'Release 1059 frame taken' : 'wheelhouse passed');
          } catch (error) {
            failures.push(new Error(sample.label, { cause: error }));
            console.error(sample.label, error.message);
          } finally { await context.close(); }
        }
      } finally { await browser.close(); }
    }
  } finally {
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    await writeFile(join(output, 'report.json'), JSON.stringify(reports, null, 2) + '\n');
  }
}

if (failures.length) throw new AggregateError(failures, 'Agents wheelhouse native cases failed');
