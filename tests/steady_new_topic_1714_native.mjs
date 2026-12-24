import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, mode] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = record => {
  assert.equal(record.status, 'committed', JSON.stringify(record));
  return record.result;
};
const start = 't-' + 'a'.repeat(32);
const initial = 'Previous topic';
const report = { engine, mode, cases: [], pageErrors: [] };
let browser;

async function waitFor(page, predicate, arg) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (await page.evaluate(predicate, arg)) return;
    await pause(35);
  }
  throw Error('Browser condition did not become true: ' + predicate);
}

try {
  await mkdir(out, { recursive: true });
  const { origin } = await control({ method: 'ready' });
  (await control({ method: 'navigation_workspaces', workspaces: Array.from({ length: 12 },
    (_, index) => ({ id: 'z-stable-' + index, title: 'Another outcome ' + index, team: [] })) })).forEach(committed);
  const topics = [{ id: start, title: initial }, ...Array.from({ length: 28 }, (_, index) =>
    ({ id: 'steady-' + index, title: 'Adjacent topic ' + index }))];
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  const { folder } = committed(await control({ method: 'folder', kind: 'folder.create',
    args: { name: 'Open test folder' }, target: { workspace_id: 'w1' }, operation_id: '1714-folder' }));
  const page = await (browser = await playwright[engine].launch(engine === 'chromium'
    ? { executablePath: process.env.AIM_CHROME } : {})).newPage({ viewport: { width: 1280, height: 680 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.addInitScript(() => {
    const request = window.fetch;
    window.fetch = async (url, options) => {
      const trace = window.creationTrace;
      const input = typeof options?.body === 'string' ? JSON.parse(options.body) : null;
      if (trace && input?.kind === 'opening.publish') trace.publishing = true;
      const response = await request(url, options);
      if (trace?.publishing && ['topic_opening', 'workspace_team'].includes(input?.name)) {
        await new Promise(resolve => setTimeout(resolve, 240));
      }
      return response;
    };
    const start = Document.prototype.startViewTransition;
    if (start) Document.prototype.startViewTransition = function (update) {
      const trace = window.creationTrace;
      const transition = start.call(this, async () => {
        if (trace) trace.paintHeld = true;
        return update();
      });
      transition.ready.then(() => {
        if (trace) {
          trace.paintHeld = false;
          trace.swaps++;
          trace.sample();
        }
      }, () => { if (trace) trace.paintHeld = false; });
      return transition;
    };
  });
  await page.goto(origin + '/?topic=' + start);
  await page.locator('body[data-ready=true]').waitFor();
  const outcome = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const disclosure = outcome.locator('.ol-disclosure').first();
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  const folderRow = outcome.locator(`.ol-folder[data-folder-id="${folder.id}"] > .ol-folder-name`);
  if (await folderRow.getAttribute('aria-expanded') === 'false') await folderRow.click();
  const pencil = outcome.locator('#ol-pencil-w1');
  const input = outcome.locator('#ol-new-topic-w1');
  const current = outcome.locator('a[aria-current=page]').first();
  const originalWorkspace = (await page.locator('#workspace-name').innerText()).trim();
  await waitFor(page, () => {
    const outcome = document.querySelector('#outline .ol-outcome[data-workspace-id=w1]');
    return outcome?.querySelectorAll('.ol-topic-list > a[data-topic-id]').length > 7 &&
      outcome.querySelector('.ol-topic-more')?.getClientRects().length;
  });
  await pause(200);

  for (const index of [1, 2]) {
    const previous = await current.getAttribute('data-topic-id');
    const previousTitle = await page.locator('#topic-title').innerText();
    const title = 'Steady creation ' + index;
    await pencil.click();
    await input.fill(title);
    await input.evaluate((field, { previous, previousTitle, title, workspace }) => {
      const rail = document.getElementById('rail');
      rail.scrollTop = 40;
      const outcome = field.closest('.ol-outcome'), folder = outcome.querySelector('.ol-folder-name');
      const host = outcome.querySelector('.ol-topic-list'), more = outcome.querySelector('.ol-topic-more');
      const visible = node => Boolean(node?.getClientRects().length);
      const top = node => node.getBoundingClientRect().top;
      const neighbors = [...host.querySelectorAll(':scope > a[data-topic-id]')].filter(visible)
        .map(row => ({ row, y: top(row), title: row.firstElementChild }));
      const marks = [folder, more, outcome.nextElementSibling].filter(visible).map(row => [row, top(row)]);
      const shift = (row, y) => {
        const move = Math.abs(top(row) - y);
        if (move <= trace.grossShift) return;
        trace.grossShift = move;
        trace.shifted = { row: row.dataset?.topicId ?? row.className, from: y, to: top(row),
          heading: document.getElementById('topic-title')?.textContent, visible: visible(row),
          fold: more.textContent, shown: [...host.children].filter(visible).map(child => child.dataset.topicId ?? child.className) };
      };
      const trace = window.creationTrace = {
        title, previous, previousTitle, workspace, swaps: 0, blankFrames: 0, badNewFrames: 0,
        previousFolded: 0, grossShift: 0, scrollShift: 0, replaced: 0, paintedNew: 0,
        paintHeld: false, scroll: rail.scrollTop, frames: 0,
      };
      trace.sample = () => {
        const header = document.getElementById('topic-title');
        if (!trace.paintHeld) {
          if (!header?.textContent?.trim()) trace.blankFrames++;
          if (header?.textContent === title) {
            trace.paintedNew++;
            if (document.getElementById('workspace-name')?.textContent.trim() !== workspace ||
                !document.querySelector('#team-page h2') || document.activeElement === header) trace.badNewFrames++;
          }
        }
        const previousRow = host.querySelector(`a[data-topic-id="${previous}"]`);
        if (!visible(previousRow)) trace.previousFolded++;
        for (const marker of neighbors) {
          if (!visible(marker.row) || marker.row.firstElementChild !== marker.title) trace.replaced++;
          if (visible(marker.row)) shift(marker.row, marker.y);
        }
        for (const [row, y] of marks) shift(row, y);
        trace.scrollShift = Math.max(trace.scrollShift, Math.abs(rail.scrollTop - trace.scroll));
        trace.frames++;
      };
      const frame = () => {
        trace.sample();
        trace.animationFrame = requestAnimationFrame(frame);
      };
      frame();
    }, { previous, previousTitle, title, workspace: originalWorkspace });
    await input.press('Enter');
    await waitFor(page, expected => document.body.dataset.ready === 'true' &&
      document.getElementById('topic-title')?.textContent === expected &&
      Boolean(document.querySelector('#team-page h2')) &&
      !document.documentElement.hasAttribute('data-topic-creation-paint'), title);
    await pause(200);
    await page.screenshot({ path: join(out, 'arrival-' + index + '.png') });
    const trial = await page.evaluate(() => {
      const trace = window.creationTrace;
      cancelAnimationFrame(trace.animationFrame);
      const { sample, ...values } = trace;
      window.creationTrace = null;
      return values;
    });
    report.cases.push(trial);
    assert.ok(trial.paintedNew > 0, JSON.stringify(trial));
    assert.equal(await folderRow.getAttribute('aria-expanded'), 'true');
    if (mode !== '--control') {
      assert.equal(trial.swaps, 1, JSON.stringify(trial));
      for (const name of ['blankFrames', 'badNewFrames', 'previousFolded', 'grossShift', 'scrollShift', 'replaced'])
        assert.equal(trial[name], 0, JSON.stringify(trial));
    }
  }
  if (mode === '--control') {
    assert.ok(report.cases.some(row => row.blankFrames || row.badNewFrames || row.previousFolded || row.grossShift || row.replaced),
      'The Release 1180 control must show the regression.');
  }
  if (mode !== '--control') {
    const previous = report.cases.at(-1).previous;
    const selector = `a[data-topic-id="${previous}"]`;
    const rootRow = outcome.locator(`.ol-own > .ol-topic-list > ${selector}`);
    const folderTopic = outcome.locator(`.ol-folder[data-folder-id="${folder.id}"] ${selector}`);
    const center = async target => {
      const { x, y, width, height } = await target.boundingBox();
      return [x + width / 2, y + height / 2];
    };
    await folderRow.scrollIntoViewIfNeeded();
    await rootRow.scrollIntoViewIfNeeded();
    const [x, y] = await center(rootRow);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y, { steps: 3 });
    await page.locator('.ol-topic-drag-tag').waitFor();
    const [folderX, folderY] = await center(folderRow);
    await page.mouse.move(folderX, folderY, { steps: 8 });
    await page.mouse.move(folderX + 1, folderY);
    // An open empty folder can show an insertion line at its first slot.
    await folderRow.and(page.locator('[data-folder-drop]')).waitFor();
    const move = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'folder.place');
    const refresh = page.waitForResponse(async response => {
      if (!response.url().endsWith('/api/view')) return false;
      const { name, args } = response.request().postDataJSON();
      if (name !== 'workspace_topics' || args.workspace_id !== 'w1' || args.scope !== 'root' ||
          args.cursor || args.done || args.archived) return false;
      const answer = await response.json().catch(() => null);
      return answer?.items && !answer.items.some(topic => topic.id === previous);
    });
    await page.mouse.up();
    const receipt = committed(await (await move).json());
    assert.equal(receipt.changes.find(change => change.topic_id === previous)?.after.home, folder.id);
    await refresh;
    await folderTopic.waitFor();
    await page.mouse.move(700, 200);
    await pause(300);
    await page.screenshot({ path: join(out, 'moved-previous.png') });
    report.move = { previous, folder: folder.id, rootRows: await rootRow.count(),
      folderRows: await folderTopic.count(), topic: await page.locator('#topic-title').innerText() };
    assert.equal(report.move.rootRows, 0, JSON.stringify(report.move));
    assert.equal(report.move.folderRows, 1);
    assert.equal(report.move.topic, 'Steady creation 2');
  }
  assert.deepEqual(report.pageErrors, []);
} finally {
  await writeFile(join(out, 'observations.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await exit;
  assert.equal(errors(), '');
}
