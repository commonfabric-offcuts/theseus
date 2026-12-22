// Run from the checkout under test. Pass an output directory, chromium or webkit, and --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['pencil-search.mjs', 'sheet-dense.css', 'inline-composer.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const runs = [];
let browser;

async function seed() {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  let sequence = 0;
  const command = async (kind, args, target = {}, expected = {}) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: 'fixture-1592-' + ++sequence,
      kind, args, target, expected: { authority: { authority_id, authority_epoch }, ...expected } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const workspace_id = 'w-coast';
  await command('workspace.create', { id: workspace_id, title: 'Coastal surveys', team: [] });
  await control({ method: 'navigation_topics', topics: [
    { id: 't-local', title: 'Meadow survey' },
    ...Array.from({ length: 7 }, (_, i) => ({ workspace_id, id: 't-coast-' + i, title: 'Kestrel survey ' + (i + 1) })),
  ] });
  await command('outcome.unfollow_set', { unfollowed: true }, { workspace_id }, { unfollow_revision: 0 });
  return { origin, command };
}

async function exercise({ origin, command }, width, look, entry) {
  const phone = width === 390, label = [entry, width, look].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6500);
  const run = { label, errors: [], searches: [], views: [] };
  runs.push(run);
  page.on('pageerror', error => run.errors.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/view')) return;
    const { name, args } = request.postDataJSON();
    run.views.push(name);
    if (name === 'search') run.searches.push(args);
  });
  const sheet = page.locator('#new-message-sheet[open]');
  const query = sheet.locator('#inline-search-query');
  const status = sheet.locator('#inline-search-status');
  const include = sheet.getByRole('button', { name: 'Include unfollowed', exact: true });
  const matches = sheet.getByRole('group', { name: /^Topics/ }).getByRole('option');
  const press = node => phone ? node.tap() : node.click();
  const capture = async state => {
    if (!phone) await page.mouse.move(width - 1, 2);
    await page.screenshot({ path: join(out, label + '-' + state + '.png'), animations: 'disabled' });
  };
  const open = async () => {
    const note = page.locator('#phone-note');
    await press(await note.isVisible() ? note : page.locator('#new-message'));
    await press(sheet.getByRole('tab', { name: 'Search', exact: true }));
    await query.waitFor();
  };
  const ordinary = async () => {
    assert.equal(await include.count(), 0);
    assert.doesNotMatch(await sheet.innerText(), /unfollowed|\d+ hidden/i);
    assert.equal('include_unfollowed' in run.searches.at(-1), false);
  };
  const hidden = async () => {
    await status.getByText('Nothing in outcomes you follow', { exact: true }).waitFor();
    await include.waitFor();
    assert.equal(await include.count(), 1);
    assert.equal(await matches.count(), 0);
    const box = await include.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= (phone ? 44 : 24));
    assert.equal(await sheet.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    const call = run.searches.at(-1);
    assert.equal(call.query, 'Kestrel');
    assert.equal(call.everywhere, true);
    assert.equal('include_unfollowed' in call, false);
    assert.equal('more' in call, false);
    return call;
  };
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + (entry === 'topic' ? '/?topic=t1' : '/?workspace=w1'));
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    run.served = await verifyPencilBuild(page, build);
    await open();
    await query.fill('survey');
    await matches.filter({ hasText: 'Meadow survey' }).waitFor();
    assert.equal(await matches.count(), 1);
    await ordinary();
    await capture('followed');
    await query.fill('Osprey');
    await status.filter({ hasText: 'Nothing matches "Osprey".' }).waitFor();
    await ordinary();
    await capture('empty');
    const traceStart = run.views.length;
    await query.fill('Kestrel');
    if (before) {
      await status.filter({ hasText: 'Nothing matches "Kestrel".' }).waitFor();
      await ordinary();
      await capture('hidden');
    } else {
      const first = await hidden();
      assert.deepEqual(run.views.slice(traceStart), ['search']);
      await capture('hidden');
      for (let attempt = 0; attempt < 2; attempt++) {
        const count = run.searches.length;
        if (!phone && attempt === 1) {
          await query.press('Tab');
          assert.ok(await include.evaluate(node => node === document.activeElement));
          await page.keyboard.press('Enter');
        } else await press(include);
        const more = matches.filter({ hasText: 'Show all 7' });
        await more.waitFor();
        assert.equal(run.searches.length, count + 1);
        assert.deepEqual(run.searches.at(-1), { ...first, include_unfollowed: true });
        assert.equal(await include.count(), 0);
        assert.equal(await query.inputValue(), first.query);
        assert.ok(await query.evaluate(node => node === document.activeElement));
        if (!attempt) await capture('included');
        await press(more);
        await matches.nth(6).waitFor();
        assert.equal(await matches.count(), 7);
        assert.equal(new Set(await matches.allInnerTexts()).size, 7);
        const { more: cursor, ...next } = run.searches.at(-1);
        assert.ok(cursor && next.limit > first.limit);
        assert.deepEqual(next, { ...first, limit: next.limit, include_unfollowed: true });
        if (!attempt) {
          await query.fill('survey');
          await matches.filter({ hasText: 'Meadow survey' }).waitFor();
          assert.equal(await matches.count(), 1);
          await ordinary();
          await query.fill('Kestrel');
          await hidden();
        }
      }
      await press(sheet.getByRole('button', { name: 'Isolated wiring', exact: true }));
      await status.filter({ hasText: 'Nothing in Isolated wiring matches "Kestrel".' }).waitFor();
      await ordinary();
      assert.equal(run.searches.at(-1).workspace_id, 'w1');
      await press(sheet.getByRole('button', { name: /^All my outcomes/ }));
      await hidden();
      await press(include);
      await matches.nth(4).waitFor();
      await press(sheet.locator('#new-message-close'));
      await sheet.waitFor({ state: 'hidden' });
      await open();
      await hidden();

      // Another client adds, then corrects, the only visible fact. Neither
      // Knowledge-only refresh can say whether the unfollowed topics match.
      const start = run.searches.length;
      const words = 'Kestrel at the harbor.';
      const fact = await command('knowledge.add', { subject: 'Wildlife', words, sources: [] }, { topic_id: 't1' });
      const hit = sheet.getByRole('option').filter({ hasText: words });
      await hit.waitFor();
      await ordinary();
      await capture('fact');
      await command('knowledge.supersede', { subject: 'Wildlife', words: 'Heron at the harbor.', sources: [] },
        { fact_id: fact.fact_id }, { fact_revision: fact.fact_revision });
      await hit.waitFor({ state: 'hidden' });
      await hidden();
      await capture('restored');
      assert.deepEqual(run.searches.slice(start).map(call => call.kinds), [['knowledge'], ['knowledge']]);
      await query.fill('Osprey');
      await status.filter({ hasText: 'Nothing matches "Osprey".' }).waitFor();
      await ordinary();
    }
    assert.deepEqual(run.errors, []);
    run.passed = true;
    console.log(label, run.searches.length, 'search requests');
  } catch (error) {
    await capture('failure');
    console.error(label, await sheet.innerText().catch(() => ''), JSON.stringify(run));
    throw error;
  } finally { await page.close(); }
}

try {
  const fixtureClient = await seed();
  browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    for (const entry of ['topic', 'outcome']) await exercise(fixtureClient, width, look, entry);
  }
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(join(out, 'results.json'), JSON.stringify({ engine, before, runs, fixtureExit, errors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
    assert.equal(errors(), '');
  }
}
