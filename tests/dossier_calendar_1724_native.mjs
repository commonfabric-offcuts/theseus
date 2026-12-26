import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const build = pencilBuild(['dossier-calendar.mjs', 'open-dossiers.mjs', 'rails.css', 'look.css', 'look-touch.css', 'glyphs.mjs']);
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixtureTemp = await mkdtemp(join(resolve(out), 'fixture-'));
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], {
  env: { ...process.env, TMPDIR: fixtureTemp },
});
const { control, exit, errors } = fixtureControl(child);
const now = Date.parse('2026-12-25T17:00:00-08:00');
const openingTime = Date.parse('2026-12-25T08:00:00-08:00');
const afterMidnight = Date.parse('2026-12-26T00:01:00-08:00');
const longTopic = 'calendar-long';
const shortTopic = 'calendar-short';
const hoverTopic = 'calendar-hover';
const report = [];
let browser;

async function post(topic, body, date, extra = {}) {
  const sent = await control({ method: 'agent_message', sender: 'person', whole_topic: true,
    topic_id: topic, operation_id: crypto.randomUUID(), body,
    at_ms: Date.parse(date + '-08:00'), post_args: extra });
  assert.equal(sent.status, 'committed', JSON.stringify(sent));
  return sent.result.message_id;
}

try {
  const { origin } = await control({ method: 'ready' });
  const topics = await control({ method: 'navigation_topics', at_ms: openingTime, topics: [
    { id: longTopic, title: 'Trail maintenance' },
    { id: shortTopic, title: 'Garden plans' },
    { id: hoverTopic, title: 'Bridge inspection' },
  ] });
  for (const topic of topics) assert.equal(topic.status, 'committed');
  const opening = await post(longTopic, 'Weekly check-in', '2026-12-02T08:00:00');
  await post(longTopic, 'Earlier December', '2026-12-03T10:00:00');
  const latest = await post(longTopic, 'Signage at Oak Hill', '2026-12-25T16:05:00');
  await post(longTopic, 'Yesterday handover', '2026-12-24T17:05:00');
  await post(longTopic, 'Wednesday volunteer roster', '2026-12-23T09:05:00');
  await post(longTopic, 'Last week crossing', '2026-12-18T09:30:00');
  await post(longTopic, 'Prior year survey', '2025-10-18T12:00:00');
  for (let index = 0; index < 11; index++) {
    const day = String(index + 1).padStart(2, '0');
    await post(longTopic, 'November report ' + (index + 1), '2026-11-' + day + 'T12:00:00');
  }
  const undated = await post(longTopic, 'Undated trail report', '2026-11-12T12:00:00');
  execFileSync('/usr/bin/python3', ['-B', 'tests/fixtures/dossier_calendar_1724.py', fixtureTemp, undated]);
  await post(longTopic, 'Bridge checked this morning', '2026-12-25T09:05:00', { reply_to: opening });
  for (let index = 0; index < 18; index++)
    await post(shortTopic, 'Garden note ' + (index + 1), '2026-12-18T08:30:00');
  await post(hoverTopic, 'Opening inspection', '2026-12-25T10:00:00');
  const hoverTarget = await post(hoverTopic, 'Older bridge inspection', '2026-12-18T15:00:00');

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, look] of [[1440, 'black'], [1440, 'paper'], [390, 'black'], [390, 'paper']]) {
    const phone = width <= 760;
    const context = await browser.newContext({ viewport: { width, height: 844 },
      colorScheme: look === 'paper' ? 'light' : 'dark', timezoneId: 'America/Los_Angeles',
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const sample = { width, look, phase: 'open', faults: [] };
    report.push(sample);
    page.on('pageerror', error => sample.faults.push(error.message));
    page.setDefaultTimeout(8500);
    await page.clock.setFixedTime(now);
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const press = button => phone ? button.tap() : button.click();
    const rail = page.locator('#things .things-sec[data-key=dossiers]');
    const calendar = rail.getByRole('button', { name: 'Calendar', exact: true });
    const dockRows = rail.locator('.open-dossiers-rows').first();
    const date = id => dockRows.locator(`[data-open-dossier="${id}"] .dossier-calendar-time`);
    const headings = dockRows.locator('.dossier-calendar-heading');
    const readGroups = () => headings.evaluateAll(nodes => nodes.map(node => ({
      name: node.firstElementChild.firstChild.textContent,
      count: Number(node.querySelector('.dossier-calendar-count').textContent),
    })));
    const shot = label => page.screenshot({ path: join(out, `${look}-${width}-${label}.png`) });
    const open = async topic => {
      await page.waitForLoadState('networkidle');
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await press(page.locator('#things-open'));
      await rail.waitFor();
      const disclosure = rail.locator('.things-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
    };
    try {
      await open(longTopic);
      sample.assets = await verifyPencilBuild(page, build);
      await date(latest).waitFor();
      assert.equal(await calendar.getAttribute('aria-pressed'), 'true');
      sample.groups = await readGroups();
      assert.deepEqual(sample.groups.map(group => group.name),
        ['Today', 'Yesterday', 'Wednesday', 'Last week', 'Earlier in December', 'November', 'October 2025', 'Date unavailable']);
      assert.equal(sample.groups.reduce((total, { count }) => total + count, 0), 20);
      assert.equal(await date(latest).textContent(), '4:05 PM');
      assert.equal(await date(opening).textContent(), '9:05 AM');
      assert.equal(await date(topics[0].result.message_id).textContent(), '8:00 AM');
      const ordered = await dockRows.locator('[data-open-dossier]').evaluateAll(nodes =>
        nodes.map(node => node.dataset.openDossier));
      assert.deepEqual(ordered.slice(0, 2), [latest, opening]);
      assert.equal(sample.groups.at(-1).count, 1);
      sample.undated = { last: ordered.at(-1) === undated, times: await date(undated).count() };
      assert.deepEqual(sample.undated, { last: true, times: 0 });

      sample.phase = 'geometry';
      sample.layout = await rail.locator('summary').evaluate(header => {
        const controls = [...header.querySelectorAll('button')].filter(button => button.getClientRects().length);
        const rect = node => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        };
        return { controls: controls.map(button => ({ name: button.getAttribute('aria-label'), ...rect(button) })),
          count: rect(header.querySelector('.sum')), width: header.clientWidth, content: header.scrollWidth };
      });
      const { controls, count } = sample.layout;
      const calendarIndex = controls.findIndex(control => control.name === 'Calendar');
      assert.ok(calendarIndex > 0);
      assert.equal(controls[calendarIndex + 1].name, 'Hide quiet');
      assert.ok(sample.layout.content <= sample.layout.width + 1, JSON.stringify(sample.layout));
      if (phone) {
        for (const control of controls) assert.ok(control.width >= 44 && control.height >= 44, JSON.stringify(control));
        assert.ok(count.y + count.height <= controls[1].y);
        assert.ok(controls.slice(1).every(control => Math.abs(control.y - controls[1].y) <= 1));
      } else {
        assert.ok(controls[calendarIndex].width >= 26);
        assert.ok(controls[calendarIndex].x < controls[calendarIndex + 1].x);
        assert.ok(controls[calendarIndex + 1].x < count.x);
      }
      await shot('calendar');

      sample.phase = 'sticky';
      sample.sticky = await headings.first().evaluate(async (heading, phone) => {
        let port = heading.parentElement;
        while (port && !['auto', 'scroll'].includes(getComputedStyle(port).overflowY)) port = port.parentElement;
        const top = port.getBoundingClientRect().top + port.clientTop;
        const normalTop = heading.getBoundingClientRect().top;
        port.scrollTop += normalTop - top + 35;
        await new Promise(requestAnimationFrame);
        const style = getComputedStyle(heading);
        const surface = phone ? port : heading.closest('.things-sec');
        const result = { position: style.position, scroll: port.scrollTop,
          top, headingTop: heading.getBoundingClientRect().top,
          surfaceMatches: style.backgroundColor === getComputedStyle(surface).backgroundColor };
        return result;
      }, phone);
      assert.equal(sample.sticky.position, 'sticky');
      assert.ok(sample.sticky.scroll > 0, JSON.stringify(sample.sticky));
      assert.ok(Math.abs(sample.sticky.top - sample.sticky.headingTop) < 3, JSON.stringify(sample.sticky));
      assert.ok(sample.sticky.surfaceMatches, JSON.stringify(sample.sticky));
      await shot('scrolled');

      sample.phase = 'day rollover';
      await page.clock.setFixedTime(afterMidnight);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await headings.first().filter({ hasText: 'Yesterday' }).waitFor();
      sample.afterMidnight = await readGroups();
      assert.deepEqual(sample.afterMidnight.map(group => group.name),
        ['Yesterday', 'Thursday', 'Wednesday', 'Last week', 'Earlier in December', 'November', 'October 2025', 'Date unavailable']);
      assert.deepEqual(sample.afterMidnight.map(group => group.count), sample.groups.map(group => group.count));
      assert.equal(await date(latest).textContent(), '4:05 PM');
      assert.equal(await date(topics[0].result.message_id).textContent(), '8:00 AM');

      assert.equal(await dockRows.locator('[data-open-dossier]').last().getAttribute('data-open-dossier'), undated);
      assert.equal(await date(undated).count(), 0);

      sample.phase = 'preferences';
      await press(calendar);
      assert.equal(await calendar.getAttribute('aria-pressed'), 'false');
      assert.equal(await headings.count(), 0);
      await shot('list');
      await open(shortTopic);
      await dockRows.locator('[data-open-dossier]').first().waitFor();
      assert.equal(await calendar.getAttribute('aria-pressed'), 'false', '19 dossiers start in List');
      await press(calendar);
      assert.equal(await calendar.getAttribute('aria-pressed'), 'true');
      await open(longTopic);
      await dockRows.locator('[data-open-dossier]').first().waitFor();
      assert.equal(await calendar.getAttribute('aria-pressed'), 'false', 'explicit List wins over the 20-dossier default');
      await open(shortTopic);
      await headings.first().waitFor();
      assert.equal(await calendar.getAttribute('aria-pressed'), 'true', 'explicit Calendar belongs to its own topic');
      if (!phone && look === 'black') {
        sample.phase = 'live arrival while hovering';
        await open(hoverTopic);
        await press(calendar);
        const older = dockRows.locator(`[data-open-dossier="${hoverTarget}"]`);
        await older.hover();
        const before = await older.boundingBox();
        const heading = await headings.first().elementHandle();
        const arrived = await post(hoverTopic, 'New bridge measurement', '2026-12-25T16:00:00');
        await date(arrived).waitFor();
        assert.equal(await date(arrived).textContent(), '4:00 PM');
        assert.equal(await dockRows.locator('[data-open-dossier]').last().getAttribute('data-open-dossier'), arrived);
        assert.equal(await headings.first().evaluate((node, saved) => node === saved, heading), true);
        assert.ok(Math.abs((await older.boundingBox()).y - before.y) < 1, 'nothing moves above the hovered row');
        await shot('hover-arrival');
        await page.mouse.move(700, 750);
        await page.waitForFunction(id => document.querySelector('#things .open-dossiers-rows [data-open-dossier]')
          ?.dataset.openDossier === id, arrived);
        await shot('hover-released');
      }
      await page.waitForLoadState('networkidle');
      assert.deepEqual(sample.faults, []);
      sample.phase = 'passed';
    } finally {
      if (sample.phase !== 'passed') await shot('failure').catch(() => {});
      await context.close();
    }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  const stopped = await exit;
  await rm(fixtureTemp, { recursive: true, force: true });
  await writeFile(join(out, 'observations.json'), JSON.stringify({ engine, report, stopped, fixtureErrors: errors() }, null, 2));
}
