import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, sampleFilter] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

const now = '| Slot | Work |\n| --- | --- |\n| Now | Review the results before opening the next route. |\n| Next | Publish the schedule. |';
const status = `| Work | State | Owner |
| --- | --- | --- |
| Verify the first morning train and confirm weekend stops with the east station crew. | Done | Rosa |
| Compare the alternate route at the river crossing against the weekday schedule. | Working | Alex |
| Send the corrected transfer instructions to the teams opening both platforms on Sunday morning. | Waiting | Jordan |
| Inspect the north gate. | Done | Pat |
| Replace the east sign. | Blocked | Drew |
| Notify the crew. | Pending | Kim |`;
const timeline = `| Time | Event |
| --- | --- |
| 08:10 | The first train arrived. |
| 08:30 | The platforms opened. |
| 09:15 | The westbound service resumed. |
| 10:40 | Two more morning services started running from the east station. |
| 11:20 | The north entrance reopened with new signs for the river crossing. |
| Next | Check the route with the weekend crew. |`;
const bars = `## Cycle time {bars goal=300}

| Route | Time (ms) |
| --- | --- |
| Inbox | 217 ms |
| Feed | 385 ms |
| Search | 280 ms |
| Library | 302 ms |
| Dock | 128 ms |
| Today | 300 ms |`;

try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const routes = { what: status.replace(' and confirm weekend stops with the east station crew.', '.'),
    how: now.replace('Review the results before opening the next route.', 'Review the route notes.') };
  const samples = {
    status: routes, scroll: routes,
    timeline: { when: timeline }, bars: { what: bars + '\n\n' + now },
    combined: { what: status.replace('east station crew.', 'east station crew and the station managers before opening the north and south gates.') + '\n\n' + now },
  };
  if (sampleFilter) assert.ok(Object.hasOwn(samples, sampleFilter), 'Unknown sample ' + sampleFilter);
  for (const [sample, sections] of Object.entries(samples)) {
    if (sampleFilter && sample !== sampleFilter) continue;
    const scrolled = sample === 'scroll';
    const shape = sample === 'combined' || scrolled ? 'status' : sample;
    const topic = 'cover-visuals-' + sample;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Morning service' }] });
    const committed = async request => {
      const receipt = await control(request);
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (operation, body, extra) => committed({
      method: 'agent_message', operation_id: topic + '-' + operation, topic_id: topic,
      source: 'topic', join: true, body, sender: agent, read: true, ...extra,
    });
    const { message_id: root } = await post('root', 'Check the morning service.', {
      divergence_reason: 'Independent cover preview fixture.',
    });
    const { message_id: reply } = await post('reply', 'The measurements are on the cover.', {
      reply_to: root, reply_without_quote: 'Answer the whole fixture request.',
    });
    const act = (operation, args, id = root) => committed({ method: 'stack_act', kind: 'stack.' + operation,
      operation_id: topic + '-' + id + '-' + operation, sender: agent, message_id: id, args });
    const stands = shape === 'bars' ? 'Feed exceeds 300 ms.' : sample === 'status' || scrolled ? 'Three routes need checks.' :
      'The station crew is checking the last changes to the morning service.';
    await act('birth', { reply_id: reply, nature: 'Build', done_when: 'All routes are ready.', stands });
    await act('cover', { stands, sections, waiting: shape === 'timeline'
      ? [{ text: 'Can the weekend crew confirm the signs?', default: 'Keep the current signs.' }] : [] });
    if (scrolled) {
      // A newer open dossier puts the original cover below the viewport.
      const { message_id: front } = await post('front', 'Review the evening service.', {
        divergence_reason: 'A separate evening service check.',
      });
      const { message_id: answer } = await post('answer', 'The evening service needs an extra platform.', {
        reply_to: front, reply_without_quote: 'Answer the whole evening request.',
      });
      const summary = 'Plan an extra platform for evening trains.';
      await act('birth', { reply_id: answer, nature: 'Build', done_when: 'All platforms are ready.', stands: summary }, front);
      await act('cover', { stands: summary, sections: { how: now } }, front);
    }
    for (const width of scrolled ? [390] : [390, 1440]) for (const theme of ['black', 'paper']) {
      const name = sample + '-' + width + '-' + theme, phone = width === 390;
      const height = phone ? 844 : 900;
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce',
        isMobile: phone, hasTouch: phone, colorScheme: theme === 'paper' ? 'light' : 'dark' });
      const page = await context.newPage(), info = { name, errors: [] };
      report.cases.push(info);
      page.setDefaultTimeout(6000);
      page.on('pageerror', error => info.errors.push(error.message));
      try {
        await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await page.addInitScript(look => localStorage.setItem('theseus-look', look), theme);
        const sheet = page.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        await sheet.waitFor();
        const settle = () => page.evaluate(async () => {
          await document.fonts.ready;
          for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        });
        await settle();
        const part = sheet.locator('[data-cover-shape="' + shape + '"]');
        const more = sheet.locator('.cover-visual-more');
        const rows = part.locator(shape === 'bars' ? '.cover-bar-column' : 'tbody tr');
        const leaveCover = async () => {
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await settle();
          assert.ok((await sheet.boundingBox()).y >= height);
        };
        const scrollToCover = async (top = 401) => {
          await sheet.evaluate((node, target) => window.scrollBy({
            top: node.getBoundingClientRect().top - target, behavior: 'instant',
          }), top);
          await settle();
          assert.ok(Math.abs((await sheet.boundingBox()).y - top) <= 1);
        };
        if (scrolled) {
          assert.equal(await page.locator('#messages .reply-stack > .dossier-cover:visible').count(), 2);
          info.initialY = (await sheet.boundingBox()).y;
          assert.ok(info.initialY >= height, JSON.stringify(info));
          assert.equal(await rows.filter({ visible: true }).count(), 3);
          await page.screenshot({ path: join(output, name + '-offscreen.png') });
          await scrollToCover();
        }
        await page.screenshot({ path: join(output, name + '.png') });
        assert.ok(await part.isVisible(), shape + ' should be open by default');
        Object.assign(info, await sheet.evaluate((node, shape) => {
          const action = node.querySelector('[data-cover-now],.cover-wait[data-wait-recorded=false]');
          const visual = node.querySelector('[data-cover-shape="' + shape + '"]');
          const rows = [...visual.querySelectorAll('tbody tr,.cover-bar-column')];
          const visible = rows.filter(row => row.getClientRects().length);
          const { top, bottom } = action.getBoundingClientRect();
          // Measure the unshortened preview in exactly the same layout before the next paint.
          const hidden = rows.map(row => row.hidden);
          const strip = node.querySelector('.cover-priority-strip');
          strip?.classList.remove('cover-priority-strip');
          const early = node.querySelector('.cover-first-visual');
          early?.classList.remove('cover-first-visual');
          rows.forEach((row, i) => { row.hidden = shape === 'timeline' ? i < 3 : i >= 3; });
          const threeBottom = action.getBoundingClientRect().bottom;
          rows.forEach((row, i) => { row.hidden = hidden[i]; });
          early?.classList.add('cover-first-visual');
          strip?.classList.add('cover-priority-strip');
          return { top, bottom, threeBottom, early: !!early || !!strip, count: visible.length, viewport: [innerWidth, innerHeight],
            overflow: visual.scrollWidth - visual.clientWidth, visible: visible.map(row => row.innerText) };
        }, shape));
        assert.deepEqual(info.viewport, [width, height]);
        assert.ok(info.count > 0 && info.count <= 3);
        assert.equal(info.overflow, 0);
        assert.ok(info.top > 0 && info.bottom <= height, JSON.stringify(info));
        if (!phone || info.threeBottom <= height) assert.equal(info.count, 3);
        if (phone && shape === 'status') {
          assert.ok(info.threeBottom > height && info.count < 3);
          assert.equal(info.early, sample === 'combined', 'only prioritize Now when even one row is too tall');
        }
        if (scrolled) {
          // The same mounted preview can re-enter with more or less room.
          assert.equal(info.count, 1);
          await leaveCover();
          await scrollToCover(180);
          assert.equal(await rows.filter({ visible: true }).count(), 3);
          await leaveCover();
          await scrollToCover();
          assert.equal(await rows.filter({ visible: true }).count(), 1);
          assert.ok(await sheet.locator('[data-cover-now]').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
        }
        assert.equal(await more.innerText(), (6 - info.count) + ' more ›');
        await sheet.screenshot({ path: join(output, name + '-cover.png') });
        const press = () => phone ? more.tap() : more.click();
        await press();
        await settle();
        assert.equal(await rows.count(), 6);
        assert.equal(await rows.filter({ visible: true }).count(), 6);
        assert.equal(await more.getAttribute('aria-expanded'), 'true');
        if (scrolled) {
          await leaveCover();
          await scrollToCover();
          assert.equal(await more.getAttribute('aria-expanded'), 'true');
          assert.equal(await rows.filter({ visible: true }).count(), 6);
        }
        if (shape === 'status') {
          assert.equal(await part.locator('.cover-state-pill').count(), 6);
          assert.ok(await part.locator('tr > :last-child .md-cell').evaluateAll(cells => cells.every(cell => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return range.getClientRects().length === 1;
          })), 'short owner names should fit on one line');
        }
        if (shape === 'timeline') {
          assert.match(info.visible.at(-1), /^Next/);
          assert.match(await part.locator('[data-event=latest]').innerText(), /^11:20/);
        }
        if (shape === 'bars') {
          assert.equal(await sheet.locator('.cover-bar-goal').innerText(), '300 ms goal');
          assert.equal(await part.locator('[data-over-goal]').count(), 2);
          assert.ok(await part.locator('.cover-bar-track').first().evaluate(n => getComputedStyle(n, '::after').borderLeftStyle === 'dashed'));
        }
        await sheet.screenshot({ path: join(output, name + '-expanded.png') });
        await press();
        await settle();
        assert.equal(await more.getAttribute('aria-expanded'), 'false');
        await press();
        await settle();
        assert.equal(await rows.filter({ visible: true }).count(), 6);
        if (!phone) {
          // The disclosure can keep keyboard focus after the click. Return
          // over a revealed row still quotes the original Markdown.
          await more.focus();
          const index = shape === 'timeline' ? 0 : 3;
          const label = rows.nth(index).locator('.md-cell').first();
          await label.scrollIntoViewIfNeeded();
          await settle();
          const point = await label.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const rect = range.getClientRects()[0];
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          });
          await page.mouse.move(point.x, point.y);
          await page.keyboard.press('Enter');
          const expected = { timeline: '| 08:10 | The first train arrived. |',
            status: '| Inspect the north gate. | Done | Pat |', bars: '| Library | 302 ms |' }[shape];
          const field = page.locator('#reply-' + root + '-writing-body');
          await field.waitFor();
          info.quoted = await field.inputValue();
          assert.equal(info.quoted, '> ' + expected + '\n\n');
        }
        assert.deepEqual(info.errors, []);
      } catch (error) {
        info.failure = error.message;
        await page.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
        throw error;
      } finally { await context.close(); }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(errors(), '');
}
