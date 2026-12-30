import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only, engine = 'chromium'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const temp = await mkdtemp(join(tmpdir(), 'theseus-reload-rail-'));
const alternate = join(temp, 'web');
const results = [];
let browser;

async function waitForPage(page, predicate, missing, attempts = 50) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await page.evaluate(predicate)) return;
    await page.waitForTimeout(40);
  }
  assert.fail(missing);
}

try {
  await mkdir(output, { recursive: true });
  await cp('web', alternate, { recursive: true });
  await appendFile(join(alternate, 'rails.css'), '\n/* The next release in the restart fixture. */\n');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { origin, instance_id: instance, actor } = await control({ method: 'ready' });
    const workspaces = Array.from({ length: 4 }, (_, index) => ({
      id: 'w-rail-' + index, title: 'Workshop ' + index, team: [],
    }));
    const opened = Object.fromEntries(['w1', ...workspaces.map(workspace => workspace.id)].map(id => [id, true]));
    const outcomes = await control({ method: 'navigation_workspaces', workspaces });
    assert.ok(outcomes.every(receipt => receipt.status === 'committed'));
    const topics = workspaces.flatMap(({ id }, index) => Array.from({ length: 6 }, (_, item) => ({
      id: 't-rail-' + index + item, title: 'Workshop session ' + index + item, workspace_id: id,
    })));
    const created = await control({ method: 'navigation_topics', topics });
    assert.ok(created.every(receipt => receipt.status === 'committed'));
    for (const mode of ['visible', 'hidden', 'writing', 'rename'].filter(mode => !only || mode === only)) {
      const writing = mode === 'writing' || mode === 'rename';
      for (const scheme of writing ? ['light'] : ['light', 'dark']) {
        const row = { mode, scheme };
        results.push(row);
        const context = await browser.newContext({
          viewport: { width: 1280, height: 720 }, colorScheme: scheme, reducedMotion: 'reduce',
        });
        try {
          await context.addInitScript(({ instance, actor, opened }) => {
            sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`, JSON.stringify(opened));
            // Drive the hidden state in headless engines while still sending a real HTTP restart.
            Object.defineProperty(document, 'visibilityState', { configurable: true,
              get: () => sessionStorage.getItem('fixture-visibility') ?? 'visible' });
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => document.visibilityState === 'hidden' });
            window.railSample = () => {
              const rail = document.querySelector('#rail'), outline = document.querySelector('#outline:not([hidden])');
              if (!rail?.getClientRects().length || !outline?.getClientRects().length) return null;
              if (getComputedStyle(outline).visibility !== 'visible') return null;
              const ids = [...outline.querySelectorAll('a[data-topic-id]')].map(link => link.dataset.topicId);
              return { ids, top: rail.scrollTop, max: rail.scrollHeight - rail.clientHeight };
            };
            window.railFrames = [];
            const sample = () => {
              const rail = window.railSample();
              if (rail && JSON.stringify(rail) !== JSON.stringify(window.railFrames.at(-1))) window.railFrames.push(rail);
              requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          }, { instance, actor, opened });
          const page = await context.newPage();
          page.setDefaultTimeout(9000);
          const pageErrors = [];
          page.on('pageerror', error => pageErrors.push(error.message));
          const location = mode === 'rename' ? '?workspace=' + workspaces[0].id : '?topic=' + topics[0].id;
          await page.goto(origin + '/' + location);
          await page.locator('body[data-ready=true]').waitFor();
          await page.locator('#outline a[data-topic-id]').nth(22).waitFor();
          await waitForPage(page, () => {
            const saved = JSON.parse(sessionStorage.getItem('aim-next.outline-snapshot.v1') ?? 'null');
            return saved?.topics.filter(list => list.name === 'active' && list.id.startsWith('w-rail-')).length === 4;
          }, 'The rail fixture did not save all four topic lists.');
          await page.locator('#rail').evaluate(rail => { rail.scrollTop = 80; });
          row.before = await page.evaluate(() => window.railSample());
          assert.equal(row.before.top, 80);
          const target = await page.locator('#outline a[data-topic-id]').evaluateAll(links =>
            links.find(link => {
              const bounds = link.getBoundingClientRect();
              return bounds.top > 200 && bounds.bottom < 400 && !link.hasAttribute('aria-current');
            })?.dataset.topicId);
          assert.ok(target, 'A destination is already in view in the scrolled rail.');
          row.target = target;
          await page.evaluate(() => { window.railDocument = document; });
          let navigation = false;
          let resumeReads, listRequested;
          const readGate = new Promise(resolve => { resumeReads = resolve; });
          const firstListRead = new Promise(resolve => { listRequested = resolve; });
          page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigation = true; });
          const reloaded = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame() })
            .then(() => true, () => false);
          await page.route('**/api/view', async route => {
            if (!writing && navigation && route.request().postDataJSON()?.name === 'workspaces') {
              listRequested(true);
              await readGate;
            }
            await route.continue();
          });
          const visibility = value => page.evaluate(state => {
            sessionStorage.setItem('fixture-visibility', state);
            document.dispatchEvent(new Event('visibilitychange'));
          }, value);
          const title = page.locator(mode === 'rename' ? '#outcome-title-input' : '#outline-new-outcome-title');
          const draft = 'Workshop notes still being written';
          if (writing) {
            const rename = mode === 'rename';
            await page.locator(rename ? '#topic-title-rename' : '#outline-new-outcome').click();
            await title.fill(draft);
            await page.evaluate(() => {
              window.beforeTitleSession = document.querySelector('meta[name="aim-next-session"]').content;
            });
          }
          if (mode !== 'visible') await visibility('hidden');
          const servingBefore = await (await fetch(origin + '/api/build')).json();
          await control({ method: 'server_stop' });
          await control({ method: 'server_start', web: alternate });
          const build = await (await fetch(origin + '/api/build')).json();
          row.buildChanged = build.build !== servingBefore.build;
          assert.ok(row.buildChanged, 'The restarted server serves a distinct build.');
          try {
            if (writing) {
              await waitForPage(page, () => {
                const session = document.querySelector('meta[name="aim-next-session"]')?.content;
                return session && (window.railDocument !== document || session !== window.beforeTitleSession);
              }, 'The hidden writing tab did not adopt the new session.', 200);
              await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
              row.writingStayed = await page.evaluate(() => window.railDocument === document);
              if (row.writingStayed) assert.equal(await title.inputValue(), draft);
              if (mode === 'rename' && row.writingStayed) {
                await visibility('visible');
                await title.press('Escape');
                await title.waitFor({ state: 'hidden' });
                const afterDiscard = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame() })
                  .then(() => true, () => false);
                await visibility('hidden');
                assert.ok(await afterDiscard, 'Discarding the rename makes the hidden reload eligible again.');
                await page.locator('body[data-ready=true]').waitFor();
                row.reloadAfterDiscard = await page.evaluate(() => window.railDocument !== document);
                assert.equal(new URL(page.url()).search, location);
              }
              assert.deepEqual(pageErrors, []);
              continue;
            }
            if (mode === 'visible') await page.locator(`#outline a[data-topic-id="${target}"]`).click({ noWaitAfter: true });
            row.reloaded = await reloaded;
            if (!row.reloaded) continue;
            await page.locator('#outline a[data-topic-id]').nth(22).waitFor();
            row.freshReadHeld = await Promise.race([firstListRead, page.waitForTimeout(3000).then(() => false)]);
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
            assert.equal(await page.evaluate(() => window.railDocument === document), false);
            row.first = await page.evaluate(() => window.railFrames[0]);
            row.destination = new URL(page.url()).searchParams.get('topic');
            await page.screenshot({ path: join(output, mode + '-' + scheme + '.png') });
          } finally { resumeReads(); }
          await page.locator('body[data-ready=true]').waitFor();
          if (mode === 'hidden') {
            await page.evaluate(() => { window.railDocument = document; });
            await visibility('visible');
            await page.locator(`#outline a[data-topic-id="${target}"]`).click({ noWaitAfter: true });
            await page.waitForURL(url => url.searchParams.get('topic') === target);
            await page.locator('body[data-ready=true]').waitFor();
            row.nextStayed = await page.evaluate(() => window.railDocument === document);
          }
          row.after = await page.evaluate(() => window.railSample());
          assert.deepEqual(pageErrors, []);
        } finally {
          await context.close();
          await control({ method: 'server_stop' });
          await control({ method: 'server_start' });
        }
      }
    }
  } finally {
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}

for (const row of results) {
  if (row.mode === 'writing' || row.mode === 'rename') {
    assert.ok(row.writingStayed, `${row.mode} keeps its unfinished title through the hidden restart.`);
    if (row.mode === 'rename') assert.ok(row.reloadAfterDiscard, 'Discarding the rename makes the hidden reload eligible again.');
    continue;
  }
  assert.ok(row.reloaded, `${row.mode} ${row.scheme} adopts the new release.`);
  assert.ok(row.freshReadHeld, `${row.mode} ${row.scheme} measures the snapshot before a fresh list can arrive.`);
  assert.equal(row.first.top, row.before.top, `${row.mode} ${row.scheme} keeps rail scroll before the list reads.`);
  assert.deepEqual(row.first.ids, row.before.ids, `${row.mode} ${row.scheme} keeps the existing rows in their order.`);
  assert.equal(row.after.top, row.before.top, `${row.mode} ${row.scheme} keeps rail scroll after refresh.`);
  if (row.mode === 'hidden') {
    assert.equal(row.destination, 't-rail-00', 'The hidden reload keeps the current topic.');
    assert.ok(row.nextStayed, 'The next topic switch stays in the new document.');
  } else assert.equal(row.destination, row.target, 'The visible switch reloads at the selected topic.');
}
