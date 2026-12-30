import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['look.mjs', 'look.css', 'look-touch.css', 'rails.css', 'rail-dense.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const runs = [];
let browser;
const defaults = {
  density: 'regular', oneOutcome: '', dossierRailView: 'automatic', prose: 'brief', dim: '0', look: 'paper', bench: '', agentColors: 'vivid',
  agentPills: '', agentCards: '', highlight: '2', type: 'editorial', paragraphs: 'on', newDossiers: 'cards', chatReplies: '7',
  pointerLight: '', lightColour: '', foldOnSwipe: '',
};

async function verify(page, { origin, token }, run) {
  const phone = run.width === 390;
  const panel = page.locator('#settings-dialog');
  const start = page.locator('#settings-open');
  const close = () => press(panel.locator('.settings-close:visible'));
  const back = async () => {
    if (phone && await panel.locator('.settings-back').isVisible()) await press(panel.locator('.settings-back'));
  };
  const choose = async name => {
    await back();
    await press(panel.locator('[data-section="' + name + '"]'));
  };
  const reset = panel.getByRole('button', { name: 'Reset to defaults' });
  const controlFor = (name, value) => panel.locator(name === 'dim' ? `button[data-dim-set="${value}"]`
    : `${name === 'density' ? '.rail-density' : '[data-switch="' + name + '"]'} button[data-value="${value}"]`);
  const press = locator => phone ? locator.tap() : locator.click();
  const pick = async (name, value) => {
    const button = controlFor(name, value);
    if (!await button.isVisible()) await choose(await button.evaluate(b => b.closest('section').getAttribute('aria-label')));
    await press(button);
    assert.equal(await button.getAttribute('aria-pressed'), 'true', name + ' ' + value);
  };
  const choices = () => panel.evaluate(p => Object.fromEntries([...p.querySelectorAll('.pref-row [role=group]')].map(group => {
    const button = group.querySelector('[aria-pressed=true]');
    return [group.dataset.switch ?? group.parentElement.dataset.pref, button?.dataset.value ?? button?.dataset.dimSet];
  })));
  const undo = page.locator('.release-toast').filter({ hasText: 'Preferences reset' }).getByRole('button', { name: 'Undo' });
  const dimValue = async () => {
    await page.waitForFunction(() => document.querySelector('.rail-dim')?.getAttribute('aria-description')?.includes('kept in Core'));
    const view = await page.request.post(origin + '/api/view', {
      headers: { Origin: origin, Authorization: 'Bearer ' + token }, data: { name: 'rail_dimming', args: { version: 2 } },
    });
    assert.equal(view.status(), 200);
    return (await view.json()).value;
  };
  let navigating = false;
  page.on('pageerror', error => {
    if (navigating && error.message.includes('due to access control checks')) run.navigation.push(error.message);
    else run.errors.push(error.message);
  });
  const open = async () => {
    navigating = true;
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    navigating = false;
    if (phone) await page.locator('#rail-open').tap();
    await start.waitFor();
    await panel.locator('[data-switch=paragraphs] [aria-pressed=true]').waitFor({ state: 'attached' });
    await panel.locator('[data-dim-set][aria-pressed=true]').waitFor({ state: 'attached' });
  };
  const shot = name => page.screenshot({ path: `${out}/${name}-${run.width}.png`, animations: 'disabled' });
  const geometry = async () => {
    const info = await panel.evaluate(p => {
      const rail = p, box = p.getBoundingClientRect();
      const buttons = [...p.querySelectorAll('button, summary')].filter(b => b.getClientRects().length);
      return { overflow: rail.scrollWidth - rail.clientWidth, minHeight: Math.min(...buttons.map(b => b.getBoundingClientRect().height)),
        outside: buttons.filter(b => b.getBoundingClientRect().right > box.right + 1 || b.getBoundingClientRect().left < box.left - 1)
          .map(b => b.textContent || b.getAttribute('aria-label')) };
    });
    assert.deepEqual(info.outside, []);
    assert.ok(info.overflow <= 1, JSON.stringify(info));
    if (phone) assert.ok(info.minHeight >= 44, JSON.stringify(info));
    return info;
  };
  await open();
  run.served = await verifyPencilBuild(page, build);
  assert.equal(await panel.evaluate(p => p.open), false);
  assert.equal(await panel.locator('button:visible').count(), 0);
  assert.equal(await panel.locator('[title]').count(), 0);
  if (phone) await start.tap();
  else { await start.focus(); await start.press('Enter'); }
  await reset.waitFor();
  assert.deepEqual(await panel.locator('[data-section]').evaluateAll(rows => rows.map(row => row.dataset.section)),
    ['You','Appearance','Reading','Side rail','Gestures','Keyboard shortcuts','Notifications','People','Group chats','Health','Help']);
  for (const label of ['Appearance', 'Reading', 'Side rail', 'Gestures', 'Notifications']) {
    const button = panel.locator('button[data-section="' + label + '"]');
    assert.equal((await button.textContent()).slice(1), label);
  }
  if (phone) {
    run.spacing = [];
    for (const density of ['compact', 'regular', 'roomy']) {
      await pick('density', density);
      run.spacing.push(await page.evaluate(() => ['.ol-name', 'a.nav-item[data-topic-id=t13081]']
        .map(selector => {
          const row = document.querySelector('#outline ' + selector);
          return { height: row.getBoundingClientRect().height, size: parseFloat(getComputedStyle(row).fontSize) };
        })));
    }
    for (const i of [0, 1]) {
      const [compact, regular, roomy] = run.spacing.map(row => row[i]);
      assert.equal(compact.height, 44);
      assert.equal(regular.height, 44);
      assert.ok(regular.size > compact.size && roomy.height > regular.height, JSON.stringify(run.spacing));
    }
  }
  await pick('density', 'compact');
  await pick('type', 'editorial');
  for (const [look, value] of [['Paper', 'paper'], ['Black', 'black'], ['Bookends', '']]) {
    await pick('look', value);
    assert.equal(await panel.locator('[data-pref=bench]').isVisible(), look !== 'Black');
    run[look] = await geometry();
    await shot('settings-' + look);
  }
  await pick('density', 'roomy');
  // Seed each saved view with a different topic through its existing gesture.
  for (const id of ['1', '2']) {
    await pick('dim', id);
    if (!phone) {
      await close();
      await page.locator('#outline a[data-topic-id=t1308' + id + ']').click({ modifiers: ['Alt'] });
      await press(start);
    }
  }
  const saved = await dimValue();
  assert.equal(saved.selected, 2);
  for (const [index, set] of saved.sets.entries()) {
    assert.ok(set.topics.some(([, topic, dimmed]) => topic === 't1308' + (index + 1) && dimmed));
  }
  run.saved = saved;
  await pick('bench', 'graphite');
  await pick('bench', 'midnight');
  await pick('agentColors', 'vivid');
  await pick('agentColors', '');
  await pick('agentPills', 'grey');
  await pick('agentCards', 'grey');
  await pick('highlight', '4');
  await pick('type', 'terminal');
  await pick('paragraphs', 'on');
  await pick('paragraphs', 'off');
  await pick('lightColour', 'lighter');
  await pick('lightColour', 'darker');
  await pick('pointerLight', 'off');
  assert.equal(await panel.locator('[data-switch=lightColour]').isVisible(), false);
  await pick('foldOnSwipe', 'on');
  const changed = await choices();
  assert.equal(Object.keys(changed).length, Object.keys(defaults).length);
  assert.equal(await page.locator('html').getAttribute('data-highlight'), 'sky');
  await open();
  await press(start);
  assert.ok(await panel.evaluate(p => p.open));
  assert.deepEqual(await choices(), changed);
  for (let n = 0; n < 2; n++) {
    await back();
    await press(reset);
    await undo.waitFor();
    if (n) await press(reset);
    assert.deepEqual(await dimValue(), { ...saved, selected: 0 });
    assert.deepEqual(await choices(), defaults);
    assert.ok(await panel.evaluate(p => p.open));
    assert.equal(await page.locator('html').getAttribute('data-highlight'), 'yellow');
    if (!n) await shot('reset');
    await press(undo);
    assert.deepEqual(await choices(), changed);
    assert.deepEqual(await dimValue(), saved);
  }
  await pick('look', 'black');
  const black = await choices();
  await back();
  await press(reset);
  await press(undo);
  assert.deepEqual(await choices(), black);
  assert.deepEqual(await dimValue(), saved);
  assert.equal(await page.evaluate(() => localStorage.getItem('theseus-bench')), 'midnight');
  await pick('look', '');
  await close();
  await open();
  assert.equal(await panel.evaluate(p => p.open), false);
  assert.deepEqual(await choices(), changed);
  // A topic move keeps the document but replaces the rail foot with a copy.
  await page.evaluate(() => { window.prefsCheck = true; });
  await press(page.locator('#outline a[data-topic-id=t13081]'));
  await page.waitForURL(/topic=t13081/);
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(await page.evaluate(() => window.prefsCheck), true);
  if (phone && !await start.isVisible()) await page.locator('#rail-open').tap();
  await press(start);
  await reset.waitFor();
  assert.deepEqual(await choices(), changed);
  assert.equal(await panel.locator('.pref-row [role=group]').count(), Object.keys(defaults).length);
  await pick('dim', '1');
  assert.deepEqual(await dimValue(), { ...saved, selected: 1 });
  await back();
  await press(reset);
  assert.deepEqual(await dimValue(), { ...saved, selected: 0 });
  await press(undo);
  assert.deepEqual(await dimValue(), { ...saved, selected: 1 });
  await pick('agentCards', '');
  await pick('paragraphs', 'on');
  await pick('density', 'compact');
  await back();
  await press(reset);
  assert.deepEqual(await choices(), defaults);
  assert.deepEqual(await dimValue(), { ...saved, selected: 0 });
  await open();
  assert.deepEqual(await choices(), defaults);
  assert.equal(await panel.evaluate(p => p.open), false);
  run.reset = await dimValue();
  assert.deepEqual(run.reset, { ...saved, selected: 0 });
  assert.deepEqual(run.errors, []);
}

try {
  const facts = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: 't13081', title: 'A second topic' }, { id: 't13082', title: 'A third topic' },
  ] });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440,390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      hasTouch: width === 390, reducedMotion: 'reduce' });
    await context.addInitScript(({ instance, actor }) => {
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
    }, { instance: facts.instance_id, actor: facts.actor });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const run = { width, errors: [], navigation: [] };
    runs.push(run);
    try { await verify(page, facts, run); run.passed = true; }
    catch (error) {
      run.failure = error.stack;
      await page.screenshot({ path: `${out}/failure-${width}.png` }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ engine, runs, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(`${engine} Prefs passed at 1440 and 390 px`);
