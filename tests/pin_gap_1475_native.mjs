// Run against each checkout with OUT chromium|webkit [--before] [--plain].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const before = flags.includes('--before'), plain = flags.includes('--plain');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'single-dossier.mjs', 'wheelhouse.mjs']);
const results = [];
await mkdir(out, { recursive: true });

async function exercise(page, sample, control) {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const commit = async promise => {
    const receipt = await promise;
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const topic_id = 't1';
  const post = (sender, body, extra) => commit(control({ method: 'agent_message', operation_id: crypto.randomUUID(),
    topic_id, source: 'topic', sender, body, read: true, ...extra }));
  await control({ method: 'navigation_topics', topics: [{ id: 'pins-away', title: 'Field notes' }] });
  const { message_id: root } = await post(actor, 'Plan the ferry crossing', { divergence_reason: 'Saturday schedule.' });
  const update = plain ? Array.from({ length: 48 }, (_, i) => 'Trip ' + (i + 1) + ' leaves the west pier at noon.').join('\n\n') : 'The west pier is open.';
  const { message_id: reply } = await post(agent, update, { join: true, read: !sample.single, reply_to: root,
    reply_without_quote: 'A new update from the pier.' });
  const act = (kind, args) => commit(control({ method: 'stack_act', kind: 'stack.' + kind,
    operation_id: crypto.randomUUID(), sender: agent, message_id: root, args }));
  const stands = 'The boat is ready.';
  await act('birth', { nature: 'Build', reply_id: reply, stands, done_when: 'All passengers are aboard.' });
  const command = (kind, target, args, expected = {}) => commit(api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
    expected: { ...expected, authority: { authority_id, authority_epoch } },
  }));
  if (!plain) await command('topic_pin.set', { topic_id, message_id: root }, { kind: 'cover', pinned: true });
  if (sample.single) await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
  await page.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    // An unrelated later paint can remove the padding. Detect it during landing too.
    window.maxTop = 0;
    new MutationObserver(records => {
      for (const record of records) if (record.target.id === 'messages') {
        window.maxTop = Math.max(window.maxTop, parseFloat(record.target.style.paddingTop) || 0,
          Number(/padding-top:\s*([.\d]+)px/.exec(record.oldValue)?.[1]) || 0);
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'], attributeOldValue: true });
  }, sample.look);
  const key = JSON.stringify(['theseus.topicPlace', instance_id, actor, topic_id]);
  const strip = page.locator('#topic-pins');
  const cover = strip.locator('.dossier-cover');
  const first = page.locator('#messages > .reply-stack:visible').first();
  const frame = async phase => {
    await page.locator('body[data-ready=true]').waitFor();
    await cover.waitFor();
    await first.waitFor();
    await page.waitForLoadState('networkidle');
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    const state = await first.evaluate((node, key) => {
      const pins = document.getElementById('topic-pins').getBoundingClientRect();
      const list = document.getElementById('messages');
      return { y: scrollY, maxTop: window.maxTop, height: pins.height, gap: node.getBoundingClientRect().top - pins.bottom,
        padding: parseFloat(getComputedStyle(list).paddingTop), single: node.hasAttribute('data-center-dossier'),
        root: node.dataset.stack, look: document.documentElement.dataset.look,
        place: JSON.parse(sessionStorage.getItem(key)), navigation: performance.getEntriesByType('navigation')[0].type };
    }, key);
    sample.frames.push({ phase, ...state });
    await page.screenshot({ path: join(out, sample.label + '-' + phase + '.png'), animations: 'disabled', fullPage: true });
    assert.equal(state.root, root);
    assert.equal(state.single, sample.single);
    assert.equal(state.look, sample.look);
    return state;
  };
  await page.goto(origin + '/?topic=' + topic_id);
  if (plain) {
    sample.served = await verifyPencilBuild(page, build);
    return plainReturn(page, first, { origin, sample, root, reply, key });
  }
  const button = strip.locator('.topic-pin-open');
  if (sample.width === 390) await button.tap();
  else await button.click();
  await cover.waitFor();
  await page.evaluate(() => scrollTo(0, 0));
  const start = await frame('start');
  assert.equal(start.y, 0);
  assert.equal(start.padding, 0);
  sample.served = await verifyPencilBuild(page, build);
  for (const phase of ['return-1', 'return-2']) {
    await page.goto(origin + '/?topic=pins-away');
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForLoadState('networkidle');
    const saved = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), key);
    if (sample.single || before) assert.equal(saved?.root, root);
    if (!before) assert.equal(saved?.atTop, true);
    await page.goBack();
    await frame(phase);
  }
  const revision = Number(await cover.getAttribute('data-cover-quote-revision'));
  await act('cover', {
    stands: 'The boat is ready for boarding at the west pier once all returning passengers have stepped ashore and the crew has finished checking tickets.',
  });
  await strip.locator('.dossier-cover[data-cover-quote-revision="' + (revision + 1) + '"]').waitFor();
  const grown = await frame('grown');
  assert.ok(grown.height > start.height, 'the live pinned cover grew');
  if (before) {
    assert.ok(sample.frames.some(state => state.maxTop > 0), JSON.stringify(sample.frames));
    return;
  }
  for (const state of sample.frames) {
    assert.equal(state.maxTop, 0, state.phase);
    assert.equal(state.padding, 0, state.phase);
    assert.equal(state.y, 0, state.phase);
    assert.ok(Math.abs(state.gap - start.gap) <= 1, JSON.stringify(state));
  }
}

// A previous visit saved the opening below temporary content that is now gone.
// Start with the old stored format, then use the application's own next save.
async function plainReturn(page, first, { origin, sample, root, reply, key }) {
  // In-place visits reuse a document whose networkidle event has already
  // fired. Finish the new page's reads before another real navigation.
  const pending = new Set();
  let last = 0;
  page.on('request', req => { if (['/api/view', '/api/command'].includes(new URL(req.url()).pathname)) pending.add(req); });
  const finish = req => { if (pending.delete(req)) last = Date.now(); };
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  const settled = async () => {
    const start = Date.now();
    while (pending.size || Date.now() - Math.max(start, last) < 450) {
      assert.ok(Date.now() - start < 10000, 'plain fixture did not settle');
      await page.waitForTimeout(50);
    }
  };
  const measure = async phase => {
    await page.locator('body[data-ready=true]').waitFor();
    await first.waitFor();
    await page.waitForLoadState('networkidle');
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    const frame = await first.evaluate((node, id) => {
      const list = document.querySelector('#messages');
      const entry = node.querySelector('[data-id="' + id + '"]');
      return {
        y: scrollY, end: document.scrollingElement.scrollHeight - innerHeight, top: node.getBoundingClientRect().top, padding: parseFloat(getComputedStyle(list).paddingTop),
        maxTop: window.maxTop, cardTop: entry?.getBoundingClientRect().top, root: node.dataset.stack, single: node.hasAttribute('data-center-dossier'),
        pins: document.querySelector('#topic-pins').getBoundingClientRect().height,
        wheelhouse: document.querySelector('#feed-wheelhouse').getBoundingClientRect().height,
        look: document.documentElement.dataset.look,
      };
    }, reply);
    sample.frames.push({ phase, ...frame });
    await page.screenshot({ path: join(out, sample.label + '-' + phase + '.png'), animations: 'disabled' });
    assert.equal(frame.root, root);
    assert.equal(frame.single, true);
    assert.equal(frame.look, sample.look);
    assert.equal(frame.pins, 0);
    assert.equal(frame.wheelhouse, 0);
    return frame;
  };
  const leave = async () => {
    await page.goto(origin + '/?topic=pins-away');
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForLoadState('networkidle');
  };
  await first.waitFor();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => scrollTo(0, 0));
  const start = await measure('start');
  assert.equal(start.y, 0);
  const doc = await page.evaluate(() => window.railVisit = crypto.randomUUID());
  const visit = async id => {
    const press = node => sample.width === 390 ? node.tap() : node.click();
    if (sample.width === 390) await press(page.locator('#rail-open'));
    const target = page.locator('#outline a[data-topic-id="' + id + '"]');
    if (!await target.isVisible()) await press(page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure'));
    await Promise.all([
      page.waitForRequest(req => new URL(req.url()).pathname === '/api/view' &&
        req.postDataJSON()?.name === 'topic_pins' && req.postDataJSON().args.topic_id === id),
      press(target),
    ]);
    await page.locator('body[data-ready=true]').waitFor();
    await settled();
    assert.equal(await page.evaluate(() => window.railVisit), doc);
  };
  for (const phase of ['rail-1', 'rail-2']) {
    await visit('pins-away');
    // An unscrolled rail visit can end before a scroll event ever saved an offset.
    if (phase === 'rail-1') await page.evaluate(({ key, root }) =>
      sessionStorage.setItem(key, JSON.stringify({ single: true, root })), { key, root });
    await visit('t1');
    const result = await measure(phase);
    if (!before) {
      assert.equal(result.y, 0);
      assert.equal(result.maxTop, 0);
      assert.ok(Math.abs(result.top - start.top) <= 1, JSON.stringify(result));
    }
  }
  await leave();
  await page.evaluate(({ key, root, offset }) => sessionStorage.setItem(key, JSON.stringify({ single: true, root, offset })),
    { key, root, offset: start.top + 140 });
  for (const phase of ['return-1', 'return-2']) {
    if (phase === 'return-2') await leave();
    await page.goBack();
    const restored = await measure(phase);
    if (!before) {
      assert.equal(restored.maxTop, 0);
      assert.equal(restored.padding, 0);
      assert.equal(restored.y, 0);
      assert.ok(Math.abs(restored.top - start.top) <= 1, JSON.stringify(restored));
    }
  }
  if (before) assert.ok(sample.frames.find(f => f.phase === 'return-1').maxTop > 0);
  const reading = first.locator('[data-id="' + reply + '"]');
  await reading.evaluate(node => scrollBy(0, node.getBoundingClientRect().top + 100));
  await settled();
  const middle = await measure('reading');
  assert.ok(middle.y > 0 && middle.y < middle.end - 100, 'reading within the natural range');
  await leave();
  sample.reading = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), key);
  assert.equal(sample.reading.id, reply);
  if (!before) assert.ok(Math.abs(sample.reading.cardTop - middle.cardTop) <= 1);
  await page.goBack();
  const resumed = await measure('resumed');
  if (!before) assert.ok(Math.abs(resumed.cardTop - middle.cardTop) <= 1, JSON.stringify({ middle, resumed }));
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) for (const single of [false, true]) {
    if (plain && !single) continue;
    if (flags.includes('--quick') && (width !== 390 || look !== 'black')) continue;
    const sample = { label: [engine, width, look, single ? 'one' : 'feed'].join('-'), version: browser.version(), look,
      width, single, frames: [], errors: [] };
    results.push(sample);
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
    const { control, exit, errors } = fixtureControl(child);
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => sample.errors.push(error.stack));
    try {
      await exercise(page, sample, control);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(sample.errors, []);
      console.log(sample.label, 'passed');
    } catch (error) {
      await page.screenshot({ path: join(out, sample.label + '-failure.png') });
      throw error;
    } finally {
      await page.close();
      child.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
}
