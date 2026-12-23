import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_home_setup' });
  const view = () => control({ method: 'agent_view', actor, name: 'knowledge_research', args: { wiki_id: seeded.wiki } });
  browser = process.env.AIM_ENGINE === 'webkit' ? await webkit.launch() :
    await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const pageErrors = [], views = [], modules = [], commands = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') views.push(request.postDataJSON().name);
    if (path === '/api/command') commands.push(request.postDataJSON());
    if (path.includes('/wiki-research-home.')) modules.push(path);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const panel = page.locator('#topic-knowledge');
  assert.ok(!views.includes('knowledge_research'));
  assert.deepEqual(modules, []);
  await knowledge.click();
  await panel.getByRole('button', { name: 'Harbor inventory', exact: true }).click();
  await panel.getByRole('heading', { name: 'Harbor inventory' }).waitFor();
  await panel.getByRole('button', { name: '‹ Wikis' }).click();
  assert.ok(!views.includes('knowledge_research'));
  assert.deepEqual(modules, []);
  await panel.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  const home = panel.locator('.research-home');
  const openQuestions = home.getByRole('heading', { name: 'Open questions', exact: true });
  await openQuestions.waitFor();
  const title = panel.locator('.wiki-page-title');
  assert.equal(await title.textContent(), 'Tidal ecology');
  assert.equal(await title.evaluate(el => getComputedStyle(el).fontSize), '17px');
  assert.equal(modules.filter(path => path.endsWith('.mjs')).length, 1);
  assert.equal(modules.filter(path => path.endsWith('.css')).length, 1);
  assert.equal(views.filter(name => name === 'knowledge_research').length, 1);
  assert.match(await home.locator('.research-home-meta').innerText(), /Kiran\s*▾?\s+Updated .+\s· 1\sof\s2 questions answered/);
  assert.match(await home.getByRole('link', { name: 'Digest ›' }).getAttribute('href'), new RegExp(seeded.digest));
  const answered = home.locator('.research-home-opening');
  await answered.getByRole('button', { name: 'Early surveys point to restored tidal flow.', exact: true }).waitFor();
  assert.deepEqual(await answered.locator('sup').allTextContents(), ['1', '2', '3', '+1']);
  assert.equal(await panel.locator('.wiki-contents-row[aria-current=page] .wiki-contents-name').textContent(), 'Tidal ecology');
  await home.getByText('Contested', { exact: true }).waitFor();
  await home.getByRole('button', { name: 'Tidal flow', exact: true }).waitFor();
  await home.getByRole('button', { name: 'The early estuary survey · 2024' }).waitFor();
  await home.getByText('Maps the first eelgrass beds.').waitFor();
  assert.equal(await panel.locator('.wiki-contents-count').textContent(), '2');
  await page.screenshot({ path: join(output, 'research-home-1280-black.png'), fullPage: true });

  const frontier = id => home.locator(`li[data-question-id="${id}"]`);
  const first = seeded.frontier['How did salinity change?'];
  await frontier(first).getByRole('button', { name: 'Keep' }).click();
  await frontier(first).getByRole('link', { name: 'Find out dossier ↗' }).waitFor();
  const recorded = (await view()).open_questions.find(item => item.id === first);
  assert.equal(recorded.status, 'in_progress');
  assert.equal(recorded.revision, 3);
  assert.match(await frontier(first).getByRole('link', { name: 'Find out dossier ↗' }).getAttribute('href'),
    new RegExp(recorded.find_out.id));

  const dropped = seeded.frontier['Was the old marker moved?'];
  const otherTab = await context.newPage();
  await otherTab.goto(origin + '/?topic=t1');
  await otherTab.locator('body[data-ready=true]').waitFor();
  await otherTab.getByRole('tab', { name: /^Knowledge/ }).click();
  await otherTab.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  const concept = home.getByRole('button', { name: 'Tidal flow', exact: true });
  await concept.scrollIntoViewIfNeeded();
  const pressed = await concept.elementHandle();
  const bounds = await pressed.boundingBox();
  const refreshed = page.waitForResponse(async response => {
    if (new URL(response.url()).pathname !== '/api/view' ||
        response.request().postDataJSON().name !== 'knowledge_research') return false;
    const result = await response.json().catch(() => ({}));
    return result.wiki_id === seeded.wiki && Array.isArray(result.frontier) &&
      !result.frontier.some(item => item.id === dropped);
  });
  void refreshed.catch(() => {});
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  try {
    await otherTab.locator(`li[data-question-id="${dropped}"]`).getByRole('button', { name: 'Drop' }).click();
    await refreshed;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await frontier(dropped).count(), 1, 'Home waits for the press before painting the live refresh');
    assert.equal(await pressed.evaluate(button => button.isConnected), true);
  } finally {
    await page.mouse.up();
    await otherTab.close();
  }
  await panel.getByRole('heading', { name: 'Tidal flow', exact: true }).waitFor();
  await panel.locator('.wiki-contents-name').getByText('Tidal ecology', { exact: true }).click();
  await frontier(dropped).waitFor({ state: 'detached' });
  const afterDrop = await view();
  assert.ok(!afterDrop.frontier.some(row => row.id === dropped));
  assert.ok(!afterDrop.open_questions.some(row => row.id === dropped));

  const recovery = seeded.frontier['Where should we sample next?'];
  // Losing the write response alone now recovers the receipt automatically.
  // Also interrupt its status lookup so the manual retry path remains covered.
  const interrupted = new Set();
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name === 'operation' && interrupted.has(args.operation_id)) return route.abort('failed');
    return route.continue();
  });
  let disposition = 'refuse';
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'knowledge.research' || request.args.question_id !== recovery) return route.continue();
    if (disposition === 'refuse') {
      return route.fulfill({ json: { instance_id: request.instance_id, operation_id: request.operation_id,
        kind: request.kind, status: 'rejected', recorded: true, result: null,
        error: { code: 'FORBIDDEN', message: 'The research agent is unavailable', retryable: false } } });
    }
    if (disposition === 'lose-receipt') {
      disposition = 'continue';
      const response = await route.fetch();
      assert.equal((await response.json()).status, 'committed');
      interrupted.add(request.operation_id);
      await route.abort('failed');
      return;
    }
    return route.continue();
  });
  await frontier(recovery).getByRole('button', { name: 'Keep' }).click();
  await home.getByText('Question kept. The research agent is unavailable.', { exact: true }).waitFor();
  await frontier(recovery).getByRole('button', { name: 'Find out' }).waitFor();
  const saved = (await view()).open_questions.find(item => item.id === recovery);
  assert.equal(saved.status, 'open');
  assert.equal(saved.find_out, null);
  disposition = 'lose-receipt';
  await frontier(recovery).getByRole('button', { name: 'Find out' }).click();
  await home.getByRole('button', { name: 'Retry', exact: true }).click();
  await frontier(recovery).getByRole('link', { name: 'Find out dossier ↗' }).waitFor();
  const recovered = (await view()).open_questions.find(item => item.id === recovery);
  assert.equal(recovered.status, 'in_progress');
  assert.equal(recovered.revision, 3);
  const attempts = commands.filter(value => value.kind === 'knowledge.research' && value.args.question_id === recovery);
  assert.equal(attempts.length, 3);
  assert.notEqual(attempts[0].operation_id, attempts[1].operation_id);
  assert.equal(attempts[1].operation_id, attempts[2].operation_id);

  const paused = seeded.frontier['Which channels flood first?'];
  let loseKeepReceipt = true;
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (loseKeepReceipt && request.kind === 'knowledge.research' && request.args.question_id === paused) {
      loseKeepReceipt = false;
      const response = await route.fetch();
      assert.equal((await response.json()).status, 'committed');
      interrupted.add(request.operation_id);
      return route.abort('failed');
    }
    return route.continue();
  });
  await frontier(paused).getByRole('button', { name: 'Keep' }).click();
  await home.getByRole('button', { name: 'Retry', exact: true }).waitFor();
  const conceptRow = home.locator('.research-home-link').filter({ hasText: 'Tidal flow' });
  await conceptRow.click({ position: { x: 6, y: 16 } });
  await panel.getByRole('heading', { name: 'Tidal flow', exact: true }).waitFor();
  let refuseHomeRead = true;
  await page.route('**/api/view', async route => {
    if (refuseHomeRead && route.request().postDataJSON().name === 'knowledge_research') {
      return route.fulfill({ status: 400, json: { error: { code: 'FIXTURE', message: 'Read interrupted.' } } });
    }
    return route.continue();
  });
  await panel.locator('.wiki-contents-name').getByText('Tidal ecology', { exact: true }).click();
  await home.getByRole('button', { name: 'Retry Research Home', exact: true }).waitFor();
  await home.getByText('Question kept. Retry starting its dossier.', { exact: true }).waitFor();
  refuseHomeRead = false;
  await home.getByRole('button', { name: 'Retry', exact: true }).click();
  await frontier(paused).getByRole('link', { name: 'Find out dossier ↗' }).waitFor();
  const kept = commands.filter(value => value.kind === 'knowledge.record_proposed' &&
    value.args.facts.some(fact => fact.fact_id === paused));
  const opened = commands.filter(value => value.kind === 'knowledge.research' && value.args.question_id === paused);
  assert.equal(kept.length, 1);
  assert.equal(opened.length, 2);
  assert.equal(opened[0].operation_id, opened[1].operation_id);
  assert.deepEqual(pageErrors, []);

  if (process.env.AIM_1028_NEW_WIKI === '1') {
    await panel.getByRole('button', { name: '‹ Wikis' }).click();
    await panel.getByRole('button', { name: '＋ New wiki…' }).click();
    const dialog = page.getByRole('dialog', { name: 'New wiki' });
    await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
    await dialog.getByLabel('Name').fill('New marsh questions');
    await dialog.getByLabel('Question 1', { exact: true }).fill('When does the marsh flood?');

    let refuseStartingQuestions = true;
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (refuseStartingQuestions && request.kind === 'knowledge.wiki_questions') {
        refuseStartingQuestions = false;
        return route.fulfill({ json: { instance_id: request.instance_id, operation_id: request.operation_id,
          kind: request.kind, status: 'rejected', recorded: true,
          error: { message: 'The starting questions did not save.' } } });
      }
      return route.continue();
    });
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    let started;
    const emptyRead = new Promise(resolve => { started = resolve; });
    let holdFirstHome = true;
    await page.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      if (holdFirstHome && request.name === 'knowledge_research' && request.args.wiki_id !== seeded.wiki) {
        holdFirstHome = false;
        const response = await route.fetch();
        const empty = await response.json();
        assert.equal(empty.home_page_id, null);
        started();
        await hold;
        return route.fulfill({ response, json: empty });
      }
      return route.continue();
    });
    await dialog.getByRole('button', { name: 'Create wiki' }).click();
    const retryQuestions = panel.getByRole('region', { name: 'Unsaved starting questions' });
    await retryQuestions.waitFor();
    await emptyRead;
    const committed = page.waitForResponse(response =>
      response.url().endsWith('/api/command') && response.request().postDataJSON().kind === 'knowledge.wiki_questions');
    try {
      await retryQuestions.getByRole('button', { name: 'Try again', exact: true }).click();
      assert.equal((await (await committed).json()).status, 'committed');
    } finally {
      release();
    }
    await panel.locator('.wiki-page-title').filter({ hasText: /^New marsh questions$/ }).waitFor();
    await panel.locator('.research-home').getByRole('heading', { name: 'When does the marsh flood?' }).waitFor();
    assert.equal(await panel.locator('.wiki-page-body > .wiki-page-header').count(), 0,
      'New Wiki stays on the Research Home instead of opening its backing page');
    assert.equal(await panel.locator('.wiki-contents-count').textContent(), '0');
    await panel.getByText('No pages in this wiki yet.').waitFor();
  }

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  await phone.goto(origin + '/?topic=t1');
  await phone.locator('body[data-ready=true]').waitFor();
  await phone.getByRole('tab', { name: /^Knowledge/ }).click();
  await phone.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  await phone.getByRole('heading', { name: 'Open questions', exact: true }).waitFor();
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390);
  const paperContrast = await phone.locator('.research-home').evaluate(home => {
    const drawing = document.createElement('canvas').getContext('2d');
    const luminance = color => {
      drawing.fillStyle = color;
      drawing.fillRect(0, 0, 1, 1);
      const channel = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      const [red, green, blue] = Array.from(drawing.getImageData(0, 0, 1, 1).data).map(value => channel(value / 255));
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const surface = luminance(getComputedStyle(home.closest('.wiki-page-frame')).backgroundColor);
    return Object.fromEntries(['.research-home-chip[data-status=contested]', '.research-home-description'].map(selector => {
      const ink = luminance(getComputedStyle(home.querySelector(selector)).color);
      return [selector, (surface + 0.05) / (ink + 0.05)];
    }));
  });
  for (const [selector, ratio] of Object.entries(paperContrast)) {
    assert.ok(ratio >= 4.5, selector + ' Paper contrast was ' + ratio.toFixed(2));
  }
  await phone.screenshot({ path: join(output, 'research-home-390-paper.png'), fullPage: true });
  process.stdout.write('Research Home lazy loading, sources, links, Frontier Keep and Drop, and retry passed.\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) throw Error(errors());
}
