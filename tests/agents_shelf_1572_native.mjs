// Disposable Team fixture. Run from either checkout to compare the served builds.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-agent-roster.mjs', 'team-page.css', 'team-page.mjs', 'inline-composer.mjs']);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixturePath = fileURLToPath(new URL('fixtures/team_page.py', import.meta.url));
const commandPath = url => url.pathname === '/api/command';
const command = kind => request => commandPath(new URL(request.url())) && request.postDataJSON().kind === kind;
const results = [];
await mkdir(out, { recursive: true });

async function check(width, look, single) {
  const label = [engine, width, look, single ? 'single' : 'list'].join('-');
  if (!new RegExp(filter).test(label)) return;
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', fixturePath, '--agents-shelf', '--topic-agents-730',
    ...(single ? ['--single-dossier'] : [])]);
  const fixture = fixtureControl(child);
  const result = { label, browser: browser.version(), errors: [] };
  results.push(result);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 940 }, hasTouch: phone,
    isMobile: phone, reducedMotion: single ? 'reduce' : 'no-preference' });
  page.setDefaultTimeout(8000);
  let reloading = false;
  result.cancelledOnReload = [];
  page.on('pageerror', error => {
    const line = error.stack?.split('\n')[0] || error.message;
    if (reloading && engine === 'webkit' && ['view', 'command', 'bootstrap'].some(endpoint =>
      line === 'Fetch API cannot load ' + result.origin + '/api/' + endpoint + ' due to access control checks.'))
      result.cancelledOnReload.push(line);
    else result.errors.push(line);
  });
  result.commands = [];
  page.on('request', request => {
    if (request.url().includes('/api/command')) result.commands.push(request.postDataJSON().kind);
  });
  const press = button => phone ? button.tap() : button.click();
  const shot = name => page.screenshot({ path: join(out, label + '-' + name + '.png') });
  const roster = page.locator('.topic-agent-roster');
  const toggle = roster.locator('.topic-roster-toggle');
  const shelf = roster.locator('.knowledge-shelf');
  const tab = page.locator('#topic-team-link');
  const feed = page.getByRole('tab', { name: 'Feed', exact: true });
  const talk = roster.locator('[data-roster-actor=agent-a] .topic-roster-talk');
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body');
  const send = sheet.locator('#inline-send:enabled');
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const state = async open => {
    await toggle.and(page.locator('[aria-expanded=' + open + ']')).waitFor();
    await shelf.waitFor({ state: open ? 'visible' : 'hidden' });
    await roster.evaluate(el => Promise.all(el.querySelector('.topic-roster-fold').getAnimations().map(a => a.finished)));
    assert.equal(await roster.evaluate(el => el.querySelector('.topic-roster-fold').inert), !open);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  const overlay = async () => {
    await field.and(page.locator(':focus')).waitFor();
    await sheet.locator('#inline-who-chip').filter({ hasText: /^Ask Builder/ }).waitFor();
    assert.ok(await roster.isVisible());
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
  };
  const balloon = async () => {
    if (!phone) await talk.locator('..').hover();
    await press(talk);
  };
  let release;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    result.origin = origin;
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await ready();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    result.build = await verifyPencilBuild(page, build);
    const pencil = page.locator('#ol-pencil-w1');
    await pencil.waitFor({ state: 'attached' });
    if (phone) await press(page.locator('#rail-open'));
    await press(pencil);
    const title = page.locator('#ol-new-topic-w1');
    await title.fill('Planning the workshop');
    await title.press('Enter');
    await page.waitForURL(url => url.searchParams.has('topic') && url.searchParams.get('topic') !== 't1');
    await ready();
    await roster.getByRole('button', { name: 'Add Builder', exact: true }).waitFor();
    await press(roster.getByRole('button', { name: 'Add Builder', exact: true }));
    await talk.waitFor();
    await roster.locator('.knowledge-resource-count').filter({ hasText: '· 2 here' }).waitFor();
    if (before) {
      assert.equal(await toggle.count(), 0);
      await balloon();
      await sheet.waitFor();
      assert.equal(await roster.isVisible(), false);
      await shot('old-switch');
      result.observed = 'No fold button. The balloon left Agents before Send.';
      return;
    }
    await state(true);
    await roster.locator('.knowledge-grid').evaluate(grid => Promise.allSettled(grid.getAnimations({ subtree: true })
      .filter(a => a.effect.getComputedTiming().endTime <= 350).map(a => a.finished)));
    await shot('new');
    for (const close of ['Escape', 'Cancel']) {
      if (close === 'Escape') await talk.press('Enter');
      else await balloon();
      await overlay();
      if (close === 'Escape') await page.keyboard.press('Escape');
      else await press(sheet.locator('#new-message-close'));
      await sheet.waitFor({ state: 'detached' });
      await talk.and(page.locator(':focus')).waitFor();
      assert.ok(await roster.isVisible());
    }
    result.cancel = 'Escape and close restored the balloon';
    await balloon();
    await overlay();
    const words = 'Can you review the agenda for Friday?';
    await field.fill(words);
    await shot('pencil');
    const prepare = command('submission.prepare');
    const refuse = async route => {
      if (!prepare(route.request())) return route.continue();
      const { instance_id, operation_id, kind } = route.request().postDataJSON();
      return route.fulfill({ json: { instance_id, operation_id, kind, status: 'rejected', recorded: true,
        error: { code: 'FIXTURE_REFUSAL', message: 'Try sending again.' } } });
    };
    await page.route(commandPath, refuse);
    const [refusal] = await Promise.all([page.waitForResponse(r => prepare(r.request())), press(send)]);
    assert.equal((await refusal.json()).status, 'rejected');
    await page.unroute(commandPath, refuse);
    await send.waitFor();
    assert.ok(await roster.isVisible());
    assert.equal(await field.inputValue(), words);
    await shot('refusal');
    const sending = command('message.send');
    const hold = new Promise(resolve => { release = resolve; });
    const delay = async route => {
      if (sending(route.request())) await hold;
      return route.continue();
    };
    await page.route(commandPath, delay);
    const retry = async () => {
      try {
        await Promise.all([page.waitForRequest(sending), press(send)]);
        assert.ok(await roster.isVisible() && await sheet.isVisible());
        assert.equal(await tab.getAttribute('aria-selected'), 'true');
      } finally { release(); }
    };
    const [response] = await Promise.all([page.waitForResponse(r => sending(r.request())), retry()]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    const id = result.sent = receipt.result.message_id;
    await page.unroute(commandPath, delay);
    const card = page.locator('#messages .message-card.waiting-landing[data-id="' + id + '"]');
    await card.waitFor();
    const box = await card.boundingBox();
    assert.ok(box.y >= 0 && box.y < page.viewportSize().height);
    assert.ok(!await roster.isVisible());
    assert.equal(await feed.getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#messages[data-single-dossier-view]').count(), Number(single));
    await shot('sent');
    const submitted = await fixture.control({ method: 'agent-day-composed', body: words });
    assert.deepEqual(submitted.map(row => [row.intent, row.addressees, row.reply_to]), [['ask', ['agent-a'], null]]);
    await press(tab);
    await state(false);
    assert.equal(await toggle.locator('.knowledge-resource-count').textContent(), '· 2 here');
    await shot('folded');
    await toggle.press('Space');
    await state(true);
    await press(feed);
    await press(tab);
    await state(true);
    await press(toggle);
    await state(false);
    await page.waitForLoadState('networkidle');
    reloading = true;
    try { await page.reload(); } finally { reloading = false; }
    await ready();
    if (!await roster.isVisible()) await press(tab);
    await state(false);
    await press(feed);
    const pill = page.locator('.topic-header-roster button[data-topic-agent=agent-a]:not(.topic-header-measure *)');
    if (!await pill.isVisible()) await press(page.locator('.topic-header-roster .topic-header-more'));
    await pill.press('Shift+F10');
    await press(page.getByRole('menuitem', { name: 'Show in Agents', exact: true }));
    await page.locator('[data-team-actor=agent-a].team-card-arrival:focus').waitFor();
    await state(true);
    await shot('reveal');
    await press(feed);
    await press(tab);
    await state(false);
    // A second send from the now populated topic must select its own card.
    await press(toggle);
    await state(true);
    await balloon();
    await overlay();
    await field.fill('Could you check the guest list too?');
    const [again] = await Promise.all([page.waitForResponse(r => sending(r.request())), press(send)]);
    const next = await again.json();
    assert.equal(next.status, 'committed');
    const second = result.second = next.result.message_id;
    assert.notEqual(second, id);
    await page.locator('#messages .message-card.waiting-landing[data-id="' + second + '"]').waitFor();
    await press(tab);
    await state(true);
    // Close before the delayed command reaches Core. A late receipt must not
    // take the reader away from Agents after the pencil was dismissed.
    await balloon();
    await overlay();
    await field.fill('Please bring the previous notes.');
    const pending = new Promise(resolve => { release = resolve; });
    const stall = async route => {
      if (sending(route.request())) await pending;
      return route.continue();
    };
    await page.route(commandPath, stall);
    const dismiss = async () => {
      try {
        await Promise.all([page.waitForRequest(sending), press(send)]);
        await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'detached' });
        await talk.and(page.locator(':focus')).waitFor();
      } finally { release(); }
    };
    const [late] = await Promise.all([page.waitForResponse(r => sending(r.request())), dismiss()]);
    const delayed = await late.json();
    assert.equal(delayed.status, 'committed');
    result.late = delayed.result.message_id;
    await page.unroute(commandPath, stall);
    await page.locator('#messages .message-card[data-id="' + result.late + '"]').waitFor({ state: 'attached' });
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
    assert.ok(!await sheet.isVisible());
    result.choice = 'Open survived a tab switch. Closed survived reload and a temporary roster reveal.';
    assert.deepEqual(result.errors, []);
  } catch (error) {
    await shot('failed').catch(() => {});
    result.failure = error.stack;
    throw error;
  } finally {
    release?.();
    await page.close();
    child.stdin.end();
    result.fixtureExit = await fixture.exit;
    assert.equal(result.fixtureExit.code, 0, fixture.errors());
    await writeFile(join(out, label + '.json'), JSON.stringify(result, null, 2));
    console.log(label, result.failure ? 'FAILED' : 'passed');
  }
}

try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper'])
    for (const single of [false, true]) await check(width, look, single);
  assert.ok(results.length);
} finally {
  await browser.close();
}
