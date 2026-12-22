// Run from each checkout with node tests/cover_sections_1618_native.mjs OUT chromium|webkit [--before].
// Uses the app's compiled modules and a disposable HTTP fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const build = pencilBuild(['cover-sections.mjs', 'dossier-cover.mjs', 'cover-quote-selection.mjs',
  'cover-evidence-folds.mjs', 'message-windows.mjs', 'stack-look.css']);
const results = [], faults = [];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, errors, exit } = fixtureControl(child);
let browser;

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function setup(topic, actor, agent, preview) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Bridge reopening', participants: [agent] }] });
  const post = (key, sender, body, extra = {}) => commit({ method: 'agent_message', operation_id: topic + '-' + key,
    topic_id: topic, source: 'topic', sender, body, ...extra });
  const { message_id: root } = await post('root', actor, 'Prepare the updated trail map', {
    divergence_reason: 'Isolated bridge map.' });
  const reply = { reply_to: root, reply_without_quote: 'Update the trail map.' };
  const { message_id: answer } = await post('reply', agent, 'I will check the bridge.', { ...reply, join: true });
  const act = (kind, args) => commit({ method: 'stack_act', kind: 'stack.' + kind,
    operation_id: topic + '-' + kind, sender: agent, message_id: root, args });
  await act('birth', { nature: 'Build', reply_id: answer, done_when: 'Every sign matches the printed map.',
    stands: 'The ridge trail is ready.\n\n## Survey notes {folded}\n\nThe team checked the bridge on foot.' });
  if (preview) {
    await act('cover', { payload: { kind: 'preview', text: 'Review the map', message_id: answer,
      link: 'https://example.test/map' } });
  } else {
    await act('cover', { sections: {
      why: 'Visitors need a safe route.',
      what: ['| Task | Do | Evidence |', '| --- | --- | --- |', '| Sign | Keep / Edit | [Report](#report) |',
        '| Map | Keep / Edit | Ready |', '', '## Report', '', 'East bridge reopened.'].join('\n'),
      how: '| Slot | Task |\n| --- | --- |\n| Now | Print the map |\n| Next | Check signs |',
      settled: 'Use the east crossing.',
    } });
    const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
    const text = 'Which tasks should we keep?';
    await post('question', agent, text, { whole_topic: true, post_args: {
      ...reply, intent: 'ask', addressees: [actor], ask_wait: { root_id: root, cover_revision,
        questions: [{ actor_id: actor, text, options: [], default: null, reason: 'Choose once per task.' }] },
    } });
  }
  return root;
}

async function exercise(page, { origin, root, actor, topic, width, look, preview, key }) {
  const scope = 'theseus:cover-sections:1:' + JSON.stringify([actor, topic, root]);
  const outer = 'theseus:cover-deep-dive:1:' + JSON.stringify([actor, root]);
  const saved = JSON.stringify([JSON.stringify(['structured', 'what'])]);
  await page.addInitScript(({ look, scope, saved }) => {
    localStorage.setItem('theseus-look', look);
    if (!localStorage.getItem(scope)) localStorage.setItem(scope, saved);
    window.foldWrites = [];
    for (const name of ['setItem', 'removeItem']) {
      const original = Storage.prototype[name];
      Storage.prototype[name] = function (...args) {
        if (this === localStorage && /^theseus:cover-(deep-dive|sections):/.test(args[0])) window.foldWrites.push(args);
        return original.apply(this, args);
      };
    }
  }, { look, scope, saved });
  const sheet = page.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
  const toggle = sheet.locator('.cover-deep-toggle'), body = sheet.locator('.cover-deep-body');
  const press = node => width === 390 ? node.tap() : node.click();
  const storage = () => page.evaluate(([scope, outer]) =>
    [localStorage.getItem(scope), localStorage.getItem(outer), window.foldWrites], [scope, outer]);
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await toggle.waitFor();
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  };
  await page.goto(origin + '/?topic=' + topic + (preview ? '&at=waiting' : ''));
  await ready();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  const row = { key, served: await verifyPencilBuild(page, build),
    theme: await sheet.evaluate(n => ({ look: document.documentElement.dataset.look,
      light: matchMedia('(prefers-color-scheme: light)').matches, background: getComputedStyle(n).backgroundColor })) };
  assert.equal(row.theme.light, look === 'paper');
  results.push(row);
  if (preview) {
    const landing = sheet.locator('.cover-reader-waits .cover-payload.waiting-landing');
    await landing.waitFor();
    assert.equal(await landing.evaluate(node => document.activeElement === node), true);
    assert.equal(await body.isVisible(), false);
    assert.deepEqual(await storage(), [saved, null, []]);
    row.preview = 'Focus above Deep dive, no preference write';
    return;
  }
  const field = name => body.locator('.cover-structured-section').filter({ has: page.locator('.cover-section-label', { hasText: name }) });
  const what = field('What'), why = field('Why'), first = what.locator('.cover-row-choice').first();
  const heading = what.locator('summary');
  const shot = async state => {
    await page.mouse.move(1, 1);
    const size = page.viewportSize();
    const height = await sheet.evaluate(node => node.scrollHeight);
    if (height > size.height - 200) await page.setViewportSize({ ...size, height: height + 400 });
    await sheet.evaluate(async node => {
      node.scrollIntoView({ block: 'center' });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    await sheet.screenshot({ path: join(output, key + '-' + state + '.png'), animations: 'disabled' });
    await page.setViewportSize(size);
  };
  const cue = sheet.getByRole('button', { name: 'Choose in What ›' });
  if (before) {
    await press(toggle);
    await shot('before');
    row.sections = await body.locator('details.cover-section').count();
    assert.equal(row.sections, 0);
    await press(toggle);
    await press(cue);
    row.priorJump = await storage();
    assert.equal(row.priorJump[1], 'open');
    return;
  }
  const states = () => body.locator('details.cover-section').evaluateAll(nodes => nodes.map(n => n.open));
  assert.deepEqual(await states(), [false, false, false, true, false, false]);
  assert.equal(await heading.locator('.cover-choice-count').textContent(), '· 2 rows to choose');
  for (let visit = 0; visit < 2; visit++) {
    if (width === 390) await press(cue);
    else await cue.press('Enter');
    await first.waitFor();
    assert.ok(await first.evaluate(n => document.activeElement === n && n.getBoundingClientRect().top >= 0 &&
      n.getBoundingClientRect().bottom <= innerHeight));
    assert.equal(await heading.locator('time').isVisible(), false);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.deepEqual(await storage(), [saved, null, []]);
    await page.reload();
    await ready();
    assert.equal(await body.isVisible(), false);
    assert.equal(await what.evaluate(n => n.open), false);
  }
  row.jumps = 2;
  await press(toggle);
  await body.waitFor();
  assert.deepEqual(await storage(), [saved, 'open', [[outer, 'open']]]);
  row.closed = await body.locator('.cover-structured-section:not([open]) > summary').evaluateAll(nodes =>
    nodes.map(n => ({ heading: n.innerText, gap: n.getBoundingClientRect().right - n.querySelector('time').getBoundingClientRect().right,
      overflow: n.scrollWidth - n.clientWidth, chevron: getComputedStyle(n, '::before').content })));
  assert.equal(row.closed.length, 3);
  assert.ok(row.closed.every(n => n.gap < 6 && n.gap >= 0 && n.overflow <= 1 && n.chevron.includes('›')), JSON.stringify(row.closed));
  await shot('closed');
  await heading.press('Space');
  await first.waitFor();
  await press(first);
  const report = what.locator('.cover-evidence-toggle');
  await press(report);
  const evidence = what.locator('.cover-evidence-row');
  await evidence.waitFor();
  assert.match(await evidence.innerText(), /East bridge reopened/);
  await press(heading);
  assert.equal(await first.isVisible(), false);
  await heading.press('Enter');
  assert.equal(await first.getAttribute('aria-pressed'), 'true');
  assert.equal(await evidence.isVisible(), true);
  assert.equal(await heading.locator('time').isVisible(), false);
  assert.equal(await sheet.evaluate(n => n.scrollWidth - n.clientWidth), 0);
  await shot('open');
  await press(report);
  assert.equal(await evidence.isVisible(), false);
  await press(report);
  await evidence.waitFor();
  row.evidence = 'Twice, with pick retained across collapse';
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).some(v => v.open && v.section === '["structured","what"]'), scope);
  // A real storage event collapses the other copy over its focused button.
  await first.focus();
  const other = await page.context().newPage();
  try {
    await other.goto(origin + '/?topic=' + topic);
    await other.evaluate(([scope, saved]) => localStorage.setItem(scope, saved), [scope, saved]);
    await first.waitFor({ state: 'hidden' });
    assert.ok(await heading.evaluate(n => n === document.activeElement));
    assert.equal(await body.isVisible(), true);
  } finally { await other.close(); }
  row.focus = 'Cross-tab collapse focused the local summary';
  await press(why.locator('summary'));
  const words = why.locator('.cover-section-body .md-p');
  await words.scrollIntoViewIfNeeded();
  await words.evaluate(n => {
    document.activeElement.blur();
    const r = document.createRange();
    r.selectNodeContents(n);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  assert.equal(await page.evaluate(() => getSelection().toString()), 'Visitors need a safe route.');
  await page.keyboard.press('Enter');
  const composer = page.locator('#reply-' + root + '-composer');
  await composer.waitFor();
  assert.equal(await composer.locator('textarea').first().inputValue(), '> Visitors need a safe route.\n\n');
  assert.equal(await composer.locator('.cover-quote-attribution').textContent(), 'From the cover · Why');
  row.quote = 'Exact text and Why attribution';
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) for (const preview of [false, true]) {
    if (flags.includes('--quick') && (width !== 390 || look !== 'paper')) continue;
    const key = [engine, width, look, preview ? 'preview' : 'table'].join('-'), topic = 'fold-' + key;
    const root = await setup(topic, actor, agent, preview);
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 },
      reducedMotion: 'reduce', isMobile: width === 390, hasTouch: width === 390, colorScheme: look === 'black' ? 'dark' : 'light' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => faults.push([key, error.message]));
      try {
        await exercise(page, { origin, root, actor, topic, width, look, preview, key });
        await page.waitForLoadState('networkidle');
        console.log(key, 'passed');
      } catch (error) {
        await page.screenshot({ path: join(output, key + '-failure.png') });
        throw error;
      }
    } finally { await context.close(); }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, engine + '.json'), JSON.stringify({ results, faults }, null, 2) + '\n');
}
