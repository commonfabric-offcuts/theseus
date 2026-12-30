import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
const controlRun = process.argv[3] === '--control';
assert.ok(output, 'Supply an evidence directory.');
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

const sample = page => page.evaluate(() => {
  const root = document.querySelector('#outline');
  const outcomes = [...root.querySelectorAll('.ol-name')].map(row => [row.dataset.workspaceId, row.querySelector('.ol-title').textContent]);
  const topics = [...root.querySelectorAll('a[data-topic-id]')].map(row => row.dataset.topicId);
  const stars = [...root.querySelectorAll('a[data-dossier-id]')].map(row => row.dataset.dossierId);
  const saved = JSON.parse(sessionStorage.getItem('aim-next.outline-snapshot.v1') ?? 'null');
  return { visible: Boolean(root.getClientRects().length), outcomes, topics, stars,
    saved: saved && { version: saved.version, outcomes: saved.outcomes.items.length, stars: saved.dossiers.flatMap(item => item.stars).length } };
});

try {
  const { origin, instance_id: instance, actor } = await control({ method: 'ready' });
  const workspaces = await control({ method: 'navigation_workspaces', workspaces: [
    { id: 'w630', title: 'Workshop planning', team: [] },
  ] });
  assert.ok(workspaces.every(receipt => receipt.status === 'committed'));
  const topics = await control({ method: 'navigation_topics', topics: [
    { id: 't630a', title: 'Opening schedule' },
    { id: 't630b', title: 'Registration desk' },
    { id: 't630c', title: 'Volunteer training', workspace_id: 'w630' },
  ] });
  assert.ok(topics.every(receipt => receipt.status === 'committed'));
  const posted = await control({ method: 'agent_message', operation_id: '630-star-post', sender: actor,
    whole_topic: true, topic_id: 't630a', body: 'Keep the opening schedule close at hand.' });
  assert.equal(posted.status, 'committed');
  const starred = posted.result.message_id;
  const star = await control({ method: 'stack_act', operation_id: '630-star-mark', sender: actor,
    kind: 'message.star', message_id: starred, args: { starred: true } });
  assert.equal(star.status, 'committed');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const mode of ['release', 'pipeline']) {
    const phone = width === 390;
    const context = await browser.newContext({
      viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    });
    try {
      await context.addInitScript(({ instance, actor }) => {
        sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`, JSON.stringify({ w1: true, w630: true }));
        const rows = () => {
          const root = document.querySelector('#outline');
          const visible = root?.getClientRects().length > 0 && getComputedStyle(root).visibility === 'visible';
          const legacyHeadings = [...document.querySelectorAll('#rail > :is(#outcome-navigation,#topic-navigation) h2')]
            .filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible').map(el => el.textContent);
          return {
            visible, outcomes: [...root?.querySelectorAll('.ol-name') ?? []].map(row => row.querySelector('.ol-title').textContent),
            topics: root?.querySelectorAll('a[data-topic-id]').length ?? 0,
            stars: root?.querySelectorAll('a[data-dossier-id]').length ?? 0, legacyHeadings,
          };
        };
        window.outlineFrames = [];
        function capture() {
          const before = window.outlineFrames.at(-1), current = rows();
          if (JSON.stringify(before) !== JSON.stringify(current)) window.outlineFrames.push(current);
          requestAnimationFrame(capture);
        }
        requestAnimationFrame(capture);
      }, { instance, actor });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const initial = '/?topic=t630a';
      await page.goto(origin + initial);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#rail-open').tap();
      await page.locator('#outline a[data-topic-id="t630c"]').waitFor();
      await page.locator(`#outline a[data-dossier-id="${starred}"]`).waitFor();
      const before = await sample(page);
      assert.ok(before.topics.length >= 3 && before.outcomes.length >= 2);
      const target = mode === 'release' ? '?workspace=w630' : '?topic=t630b';
      let releaseReads, sawRead;
      const held = new Promise(resolve => { releaseReads = resolve; });
      const reached = new Promise(resolve => { sawRead = resolve; });
      await page.route('**/api/view', async route => {
        const request = route.request();
        if (new URL(request.frame().url()).search === target &&
            ['workspaces', 'workspace_topics'].includes(request.postDataJSON()?.name)) {
          sawRead();
          await held;
        }
        await route.continue();
      });
      if (mode === 'release') {
        // Use the fixture's real immutable-build swap. The changed reply-stack
        // behavior is unrelated to outline measurements.
        await control({ method: 'item_645_runtime', phase: 'wrong-suppression' });
        await page.locator('#outline .ol-name[data-workspace-id="w630"]').click({ noWaitAfter: true });
      } else {
        await control({ method: 'item_645_runtime', phase: 'restored' });
        // Enter Pipeline from a settled tab. No list reads on Pipeline
        // warm the outline before its next full navigation.
        if (!controlRun) await page.waitForFunction(id => {
          const saved = JSON.parse(sessionStorage.getItem('aim-next.outline-snapshot.v1') ?? 'null');
          return saved?.dossiers.some(item => item.stars.some(star => star.dossier?.id === id));
        }, starred);
        await page.goto(origin + '/?pipeline=w1');
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) await page.locator('#rail-open').tap();
        await page.locator('#topics a[data-topic-id="t630b"]').click({ noWaitAfter: true });
      }
      await page.waitForURL(url => url.search === target);
      let heldPaint, frames;
      try {
        await Promise.race([reached, page.waitForTimeout(8000).then(() => { throw Error('The new document did not request an outline list.'); })]);
        if (phone) await page.locator('#rail-open').tap();
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        heldPaint = await sample(page);
        await page.screenshot({ path: join(output, `${width}-${mode}-held.png`) });
        await page.evaluate(() => {
          const outline = document.querySelector('#outline');
          const rows = [...outline.querySelectorAll('.ol-name, a[data-topic-id], a[data-dossier-id]')];
          window.outlineRemoved = new Set();
          new MutationObserver(records => {
            for (const record of records) for (const node of record.removedNodes) {
              for (const row of rows) if (node.contains(row)) window.outlineRemoved.add(row);
            }
          }).observe(outline, { subtree: true, childList: true });
        });
      } finally {
        releaseReads();
      }
      await page.locator('#outline a[data-topic-id="t630c"]').waitFor();
      await page.locator(`#outline a[data-dossier-id="${starred}"]`).waitFor();
      await page.waitForFunction(() => document.body.dataset.ready === 'true');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      frames = await page.evaluate(() => window.outlineFrames);
      const after = await sample(page);
      const replaced = await page.evaluate(() => window.outlineRemoved.size);
      const issues = [];
      if (heldPaint.outcomes.length < before.outcomes.length || heldPaint.topics.length < before.topics.length ||
          !heldPaint.stars.includes(starred)) issues.push('saved rows were missing before fresh list responses');
      if (frames.some(frame => frame.visible && (frame.outcomes.length < before.outcomes.length ||
          frame.topics < before.topics.length || frame.stars < before.stars.length ||
          frame.outcomes.includes('This outcome')))) issues.push('a visible frame rebuilt the outline');
      if (frames.some(frame => frame.legacyHeadings.length)) issues.push('a frame showed the default rail headings');
      if (replaced) issues.push('fresh reads replaced existing row elements');
      results.push({ width, mode, before, heldPaint, after, frames, replaced, issues });
      await control({ method: 'item_645_runtime', phase: 'restored' });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
assert.equal(results.length, 4);
assert.ok(results.every(result => !result.issues.length), 'See the outline frames in results.json.');
