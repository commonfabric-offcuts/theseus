import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
let browser;
const report = { cases: [] };
try {
  const { origin, actor } = await control({ method: 'ready' });
  const topic = 'dossier-paging', olderUnread = 'dossier-unread';
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Field notes' }, { id: olderUnread, title: 'Field notes · water levels' },
  ] });
  let serial = 0;
  const commit = async args => {
    const answer = await control({ ...args, operation_id: 'dossier-paging-' + ++serial });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };
  const post = (topic_id, body, { reply_to, read = true } = {}) => commit({
    method: 'agent_message', sender: 'aim-core', join: true, topic_id, source: 'topic', body,
    read, addressees: [actor], ...(reply_to ? { reply_to, reply_without_quote: 'Field observation.' }
      : { divergence_reason: 'A separate field note.' }),
  }).then(result => result.message_id);
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const roots = [], archives = [],
    subjects = ['Trail conditions', 'Bridge inspection', 'Equipment returns', 'Water levels',
      'Bird count', 'North gate', 'Weekend route', 'Updated maps', 'Safety briefing', 'East bank survey',
      'Camp move', 'Meadow crossings', 'Quiet hours', 'Rain gauge', 'Route markers', 'Sunset check',
      'Field equipment', 'Footpath detour', 'Creek crossing', 'Weekend observations'];
  for (const subject of subjects) roots.push(await post(topic, subject + '\n\nNotes for the next field visit.'));
  for (let n = 0; n < 10; n++) {
    const root = await post(topic, 'Completed survey ' + (n + 1));
    const source = await view('source', { kind: 'message', id: root });
    await commit({ method: 'stack_act', sender: actor, message_id: root, kind: 'stack.aside', args: { through: source.seq } });
    archives.push(root);
  }
  const tall = roots.at(-1);
  for (let n = 0; n < 6; n++) await post(topic, 'Observation ' + (n + 1), { reply_to: tall });
  const oldest = await post(olderUnread, 'Water level at the footbridge\n\nUse the downstream marker for the afternoon reading.');
  for (const subject of subjects.slice(0, 12)) await post(olderUnread, subject);
  const unread = await post(olderUnread, 'The water rose another 15 cm after lunch.', { reply_to: oldest, read: false });
  const unreadAgain = await post(olderUnread, 'The downstream marker is still visible.', { reply_to: oldest, read: false });
  const section = (page, root) => page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  report.browser = browser.version();

  for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
    const name = width + '-' + theme, errors = [], reads = [];
    const context = await browser.newContext({
      viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme,
      isMobile: width === 390, hasTouch: width === 390, reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') {
        const { name, args } = request.postDataJSON();
        if (name === 'topic_dossiers') reads.push(args);
      }
    });
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await section(page, tall).waitFor();
      assert.equal(await section(page, roots[11]).count(), 0);
      const earlier = page.getByRole('button', { name: 'Show earlier dossiers', exact: true });
      assert.equal(await earlier.count(), 1);
      // The topic fixture creates an opening dossier before the field notes.
      const count = page.locator('.topic-dossier-count');
      assert.equal(await count.textContent(), `8 of ${subjects.length + 1} shown`);
      assert.ok(await earlier.evaluate(button => Boolean(button.compareDocumentPosition(document.getElementById('messages')) & Node.DOCUMENT_POSITION_FOLLOWING)));
      if (width === 1280) await page.waitForFunction(() => document.querySelector('.archive-shelf-count')?.textContent.startsWith('10'));
      await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' });
      if (width === 390) await earlier.tap();
      else {
        await page.mouse.move(0, 0);
        const normal = await earlier.evaluate(el => getComputedStyle(el).backgroundColor);
        await earlier.hover();
        const hovered = await earlier.evaluate(el => ({ background: getComputedStyle(el).backgroundColor,
          border: getComputedStyle(el).borderTopColor }));
        assert.notEqual(hovered.background, normal);
        assert.notEqual(hovered.border, 'rgba(0, 0, 0, 0)');
        if (theme === 'light') await page.mouse.wheel(0, -250);
        else await earlier.click();
      }
      await section(page, roots[11]).waitFor();
      await page.waitForFunction(root => {
        const box = document.querySelector('#messages .reply-stack[data-stack="' + root + '"]')?.getBoundingClientRect();
        return box && box.bottom > 0 && box.top < innerHeight;
      }, roots[11]);
      assert.ok(reads.some(query => Array.isArray(query.cursor)), 'earlier dossiers used the dossier cursor');
      assert.equal(await page.getByRole('button', { name: 'More messages', exact: true }).count(), 0);
      assert.equal(await count.textContent(), `16 of ${subjects.length + 1} shown`);
      const earlierBox = await section(page, roots[11]).boundingBox();
      const newerBox = await section(page, roots[12]).boundingBox();
      const earlierPosition = earlierBox.y < newerBox.y ? 'above' : 'below';
      assert.deepEqual(errors, []);
      report.cases.push({ name, reads, earlierPosition });
    } catch (error) {
      await page.screenshot({ path: join(out, name + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/?topic=' + olderUnread);
    await page.locator('body[data-ready=true]').waitFor();
    await section(page, oldest).waitFor();
    const selector = '#messages .reply-stack[data-stack="' + oldest + '"]';
    await page.waitForFunction(sel => {
      const title = document.querySelector(sel + ' .stack-name'), y = title?.getBoundingClientRect().top;
      return Number.isFinite(y) && y >= 0 && y < innerHeight / 2;
    }, selector);
    await section(page, oldest).locator('[data-id="' + unread + '"], [data-id="' + unreadAgain + '"]').first().waitFor({ state: 'attached' });
    await page.screenshot({ path: join(out, 'older-unread-dossier.png'), animations: 'disabled' });
    const initial = (await section(page, oldest).boundingBox()).y;
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(([sel, y]) => Math.abs(document.querySelector(sel)?.getBoundingClientRect().top - y) < 3, [selector, initial]);
    const next = await post(olderUnread, 'A final observation at the same marker.', { reply_to: oldest, read: false });
    await section(page, oldest).locator('[data-id="' + next + '"]').first().waitFor({ state: 'attached' });
    report.cases.push({ name: 'older-unread-dossier', initial, reload: true, replyStayedInDossier: true });
  } finally { await context.close(); }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
