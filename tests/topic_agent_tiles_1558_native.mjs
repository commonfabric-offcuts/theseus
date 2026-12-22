// Run with OUT chromium|webkit [label regex] [--previous-web=ABSOLUTE_DIR].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, filter = '.'] = process.argv.slice(2);
const prior = process.argv.find(arg => arg.startsWith('--previous-web='))?.slice(15);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730', '--topic-agent-tiles']);
const fixture = fixtureControl(child);
const results = [];

async function exercise(origin, width, look, colorScheme) {
  const phone = width === 390, label = `${engine}-${width}-${look}-${colorScheme}`;
  if (!new RegExp(filter).test(label)) return;
  const context = await browser.newContext({ viewport: { width, height: 920 }, colorScheme,
    isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  const result = { label, browser: browser.version(), errors: [] };
  results.push(result);
  const press = control => phone ? control.tap() : control.click();
  const frame = view => page.screenshot({ path: join(out, label + '-' + view + '.png'), animations: 'disabled' });
  const roster = page.locator('.topic-agent-roster');
  const here = roster.locator('.topic-roster-here');
  const team = roster.locator('.topic-roster-team');
  const other = roster.locator('.topic-roster-outside');
  const tile = id => roster.locator(`[data-roster-actor="${id}"]:not([data-departing])`);
  const labelOf = id => tile(id).locator('.topic-pin-open');
  const agents = page.locator('#topic-team-link');
  try {
    page.on('pageerror', error => result.errors.push(error.message));
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(agents);
    await roster.getByRole('heading', { name: 'Agents and people' }).waitFor();
    if (await roster.locator('.topic-roster-toggle[aria-expanded=false]').count()) await press(roster.locator('.topic-roster-toggle'));
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.deepEqual(await here.locator('[data-roster-actor]').evaluateAll(tiles => tiles.map(t => t.hasAttribute('data-person'))),
      [true, true, false, false]);
    assert.match(await roster.locator('.knowledge-resource-count').textContent(), /· 4 here ·/);
    assert.equal(await tile('owner').locator('.topic-roster-state').textContent(), 'you');
    assert.equal(await tile('owner').locator('.topic-roster-action:visible').count(), 0);
    assert.equal(await tile('visitor').locator('.topic-roster-state[data-wait]').textContent(), '1 waiting on you');
    assert.match(await team.locator('h3').textContent(), /Release work team · 9/);
    const long = labelOf('tile-agent-00');
    const longText = 'Coordination'.repeat(25);
    assert.equal(await long.getAttribute('title'), longText);
    assert.equal(await long.getAttribute('aria-label'), 'Add ' + longText);
    const clamp = await long.locator('.topic-pin-name').evaluate(el => ({
      lines: getComputedStyle(el).webkitLineClamp, pixels: el.clientHeight,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    }));
    assert.equal(clamp.lines, '2');
    assert.ok(clamp.pixels <= 2 * clamp.lineHeight + 3);
    result.position = await roster.evaluate(el => {
      const title = document.querySelector('#topic-title');
      return { offset: el.getBoundingClientRect().left - title.getBoundingClientRect().left,
        overflow: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(Math.abs(result.position.offset) <= 1, JSON.stringify(result.position));
    assert.ok(result.position.overflow <= 0);
    if (phone) assert.equal(await here.evaluate(group => getComputedStyle(group).gridTemplateColumns.split(' ').length), 4);
    result.contrast = await roster.evaluate(el => {
      const bench = getComputedStyle(el.querySelector('.knowledge-shelf')).backgroundColor;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const pixel = canvas.getContext('2d', { willReadFrequently: true });
      const brightness = (...layers) => {
        pixel.clearRect(0, 0, 1, 1);
        for (const layer of layers) {
          pixel.fillStyle = layer;
          pixel.fillRect(0, 0, 1, 1);
        }
        const linear = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
        const [r, g, b] = [...pixel.getImageData(0, 0, 1, 1).data].map(value => linear(value / 255));
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const contrast = (ground, ink) => {
        const a = brightness(ground), b = brightness(ground, ink);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      };
      const state = getComputedStyle(el.querySelector('[data-roster-actor=agent-a] .topic-roster-state'));
      const plus = getComputedStyle(el.querySelector('[data-roster-actor=relay] .topic-roster-plus'));
      return { state: contrast(bench, state.color), plus: contrast(plus.backgroundColor, plus.color) };
    });
    assert.ok(Object.values(result.contrast).every(value => value >= 4.5), JSON.stringify(result.contrast));
    const person = tile('visitor-person'), talk = person.locator('.topic-roster-talk');
    if (!phone) {
      assert.equal(await talk.evaluate(el => getComputedStyle(el).opacity), '0');
      await person.hover();
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-roster-actor=visitor-person] .topic-roster-talk')).opacity === '1');
    } else assert.equal(await talk.evaluate(el => getComputedStyle(el).opacity), '1');
    const actions = await person.locator('.topic-roster-action').evaluateAll(buttons => buttons.map(button => {
      const { width, height } = button.getBoundingClientRect();
      return { width, height };
    }));
    assert.equal(actions.length, 2);
    assert.ok(actions.every(({ width, height }) => Math.abs(width - height) < .5), JSON.stringify(actions));
    result.actions = actions;
    await frame('here');
    const disclosure = other.getByRole('button', { name: /^Other agents · 21/ });
    await disclosure.waitFor();
    await page.waitForFunction(() => document.querySelector('.topic-roster-preview').textContent.includes('and 17 more'));
    const create = roster.getByRole('button', { name: 'New agent…' });
    assert.equal(await team.getByRole('button', { name: 'New agent…' }).count(), 1);
    assert.equal(await team.locator('.topic-pin-line').last().getByRole('button', { name: 'Add person…' }).count(), 1);
    await disclosure.evaluate(el => {
      const create = document.querySelector('.topic-roster-create').closest('.topic-pin-line');
      window.rosterGlides = [];
      const grid = create.closest('.knowledge-grid');
      const position = () => {
        const tile = create.getBoundingClientRect(), bench = grid.getBoundingClientRect();
        return { x: tile.x - bench.x, y: tile.y - bench.y };
      };
      let prior;
      el.addEventListener('click', () => { prior = position(); }, { capture: true });
      new MutationObserver(() => {
        if (!prior) return;
        const visible = position();
        const moves = create.getAnimations().map(a => ({
          ms: a.effect.getTiming().duration, ease: a.effect.getTiming().easing,
          first: a.effect.getKeyframes()[0].transform, currentTime: a.currentTime,
        }));
        window.rosterGlides.push({ moves, expanded: el.getAttribute('aria-expanded'), prior, visible,
          jump: Math.hypot(visible.x - prior.x, visible.y - prior.y) });
        prior = null;
      }).observe(el, { attributeFilter: ['aria-expanded'] });
    });
    await disclosure.press('Enter');
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
    // Give the opening motion a frame to leave the closed position before
    // reversing it with a second native keypress.
    await page.waitForFunction(() => document.querySelector('.topic-roster-create').closest('.topic-pin-line')
      .getAnimations().some(animation => animation.currentTime > 25 && animation.currentTime < 260));
    await page.keyboard.press('Enter');
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    result.glides = await page.evaluate(() => window.rosterGlides.filter(row => row.moves.length));
    assert.ok(result.glides.some(row => row.expanded === 'true' && row.moves.some(m => m.ms === 300 && m.first?.includes('translate'))));
    assert.ok(result.glides.some(row => row.expanded === 'false' && row.moves.some(m => m.ms === 300 && m.first?.includes('translate'))));
    assert.ok(result.glides.every(row => row.jump < 2), JSON.stringify(result.glides));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await disclosure.press('Enter');
    await other.locator('[data-outside]:not([data-departing])').nth(20).waitFor();
    assert.equal(await other.locator('[data-outside]:not([data-departing])').count(), 21);
    assert.equal(await other.locator('.topic-pin-line').first().getByRole('button').textContent(), '+New agent…');
    assert.equal(await create.evaluate(el => el.closest('.topic-pin-line').getAnimations().length), 0);
    await frame('directory');

    if (look === 'black' && colorScheme === 'dark') {
      const relay = labelOf('relay');
      await disclosure.press('Enter');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await relay.press('Enter');
      await here.locator('[data-roster-actor=relay]').waitFor();
      assert.equal(await relay.evaluate(el => el === document.activeElement), true);
      const undo = page.locator('.topic-participation-undo').getByRole('button', { name: 'Undo' });
      await press(undo);
      await team.locator('[data-roster-actor=relay]').waitFor();
      await labelOf('visitor-person').press('Enter');
      const menu = page.getByRole('menu', { name: 'People pill actions' });
      await menu.getByText('Copy @name').waitFor();
      await page.keyboard.press('Escape');
      const remove = person.getByRole('button', { name: 'Remove Visiting person from topic' });
      await remove.press('Enter');
      await team.locator('[data-roster-actor=visitor-person]').waitFor();
      await page.locator('.topic-participation-undo').getByText('Removed Visiting person from this topic').waitFor();
      await press(undo);
      await here.locator('[data-roster-actor=visitor-person]').waitFor();
      await talk.press('Enter');
      const pencil = page.locator('#new-message-sheet[open]');
      await pencil.locator('#inline-who-chip').filter({ hasText: /^Tell Visiting person/ }).waitFor();
      await page.keyboard.press('Escape');
      await pencil.waitFor({ state: 'detached' });
      await agents.and(page.locator(':focus')).waitFor();
      await press(agents);
      await team.getByRole('button', { name: 'Add person…', exact: true }).waitFor();
      await press(team.getByRole('button', { name: 'Add person…', exact: true }));
      await page.locator('#topic-add-people:visible').waitFor();
      await press(page.locator('#topic-add-people').getByRole('button', { name: 'Someone else? All agents ›' }));
      await page.locator('#topic-add-people:visible').waitFor({ state: 'hidden' });
      const openedFromPicker = other.getByRole('button', { expanded: true });
      await openedFromPicker.and(page.locator(':focus')).waitFor();
      await labelOf('agent-a').press('Enter');
      await page.locator('.team-card-arrival[data-team-actor=agent-a]:focus').waitFor();
      await tile('agent-a').getByRole('button', { name: 'Write to Builder…' }).press('Enter');
      await pencil.locator('#inline-who-chip').filter({ hasText: /^Ask Builder/ }).waitFor();
      await page.keyboard.press('Escape');
      await pencil.waitFor({ state: 'detached' });

      await checkFullTeamAndFirstMessage(context, origin, phone, result);
    }
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
    console.error(label, error.stack);
    await frame('failure').catch(() => {});
  } finally {
    await context.close();
  }
}

// Load the next scene in a fresh tab so the first tab's pending background
// reads can settle without a hard navigation interrupting them.
async function checkFullTeamAndFirstMessage(context, origin, phone, result) {
  const page = await context.newPage(), { label } = result;
  page.setDefaultTimeout(8500);
  page.on('pageerror', error => result.errors.push(error.message));
  const press = control => phone ? control.tap() : control.click();
  const frame = view => page.screenshot({ path: join(out, label + '-' + view + '.png'), animations: 'disabled' });
  const roster = page.locator('.topic-agent-roster');
  const here = roster.locator('.topic-roster-here');
  const team = roster.locator('.topic-roster-team');
  const other = roster.locator('.topic-roster-outside');
  const agents = page.locator('#topic-team-link');
  const pencil = page.locator('#new-message-sheet[open]');
  await page.goto(origin + '/?topic=tiles-full');
  await page.locator('body[data-ready=true]').waitFor();
  await press(agents);
  await roster.getByRole('heading', { name: 'Agents and people' }).waitFor();
  if (await roster.locator('.topic-roster-toggle[aria-expanded=false]').count()) await press(roster.locator('.topic-roster-toggle'));
  assert.equal(await here.locator('[data-roster-actor]').count(), 12);
  await team.getByText('Everyone on the team is here').waitFor();
  await frame('everyone');

  if (phone) {
    await press(page.locator('#rail-open'));
    await press(page.getByRole('button', { name: 'Open topics in One-person team' }));
  }
  await press(page.locator('#ol-pencil-tiles-one'));
  const openTopic = page.locator('#ol-new-topic-tiles-one');
  await openTopic.fill('My first note in this outcome');
  await openTopic.press('Enter');
  const feed = roster.getByRole('button', { name: 'Go to the feed ›' });
  await feed.waitFor();
  assert.equal(await here.locator('[data-roster-actor]').count(), 1);
  assert.equal(await team.locator('[data-roster-actor]').count(), 0);
  assert.equal(await roster.locator('.topic-first-message').isVisible(), false);
  await frame('one-person-team');
  await press(feed);
  await roster.waitFor({ state: 'hidden' });
  await agents.and(page.locator(':focus')).waitFor();
  const createdTopic = new URL(page.url()).searchParams.get('topic');
  await press(agents);
  await press(other.getByRole('button', { name: /^Other agents ·/ }));
  await press(other.getByRole('button', { name: 'Add Builder', exact: true }));
  const first = roster.locator('.topic-first-message').filter({ hasText: /to Builder/ });
  await press(first);
  const who = pencil.locator('#inline-who-chip');
  await who.filter({ hasText: 'Builder' }).waitFor();
  await press(who);
  await press(pencil.locator('#inline-intent-row [data-intent=tell]'));
  await press(pencil.locator('#inline-who-done'));
  const words = `A first message from ${label}`;
  await pencil.locator('#inline-writing-body').fill(words);
  await pencil.locator('#inline-save-state[data-save=saved]').waitFor();
  await press(pencil.locator('#new-message-close'));
  await first.and(page.locator(':focus')).waitFor();
  await press(first);
  assert.equal(await pencil.locator('#inline-writing-body').inputValue(), words);
  await who.filter({ hasText: /^Tell Builder/ }).waitFor();
  await press(pencil.locator('#inline-send'));
  await page.locator('#messages .md-p').getByText(words, { exact: true }).waitFor();
  await roster.waitFor({ state: 'hidden' });
  const posted = await fixture.control({ method: 'agent-day-composed', body: words });
  assert.deepEqual(posted.map(({ topic_id, addressees, intent }) => [topic_id, addressees, intent]),
    [[createdTopic, ['agent-a'], 'tell']]);
  await press(agents);
  await roster.locator('.topic-roster-toggle[aria-expanded=false]').filter({ hasText: '· 2 here' }).waitFor();
  await press(roster.locator('.topic-roster-toggle'));
  await roster.getByRole('heading', { name: 'In this topic · 2' }).waitFor();
  assert.equal(await first.isVisible(), false);
}

try {
  await mkdir(out, { recursive: true });
  const { origin } = await fixture.control({ method: 'ready' });
  if (prior) await fixture.control({ method: 'publish-web-build', previous_web: prior });
  for (const width of [1440, 390]) {
    for (const look of ['black', 'paper']) {
      for (const colorScheme of ['dark', 'light']) await exercise(origin, width, look, colorScheme);
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  await fixture.exit;
  await writeFile(join(out, 'result.json'), JSON.stringify(results, null, 2));
}
assert.ok(results.length);
assert.deepEqual(results.filter(result => !result.passed).map(result => result.label), []);
