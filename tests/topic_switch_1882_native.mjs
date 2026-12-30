// From either checkout, node /path/to/this/file OUTPUT ENGINE WIDTH LOOK SCHEME MODE TYPE TEAM ACTION
// Run control first. Pipe its frames.json into verify for the same scenario.
// Hold each real read separately. This diagnoses layout, never latency.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { json } from 'node:stream/consumers';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [out, engine, size, look, colorScheme, mode, type = 'system', team = 'quiet',
  action = 'observe'] = process.argv.slice(2);
const width = Number(size), phone = width === 390;
assert.ok(['chromium', 'webkit'].includes(engine) && [390, 1280].includes(width));
assert.ok(['paper', 'black'].includes(look) && ['light', 'dark'].includes(colorScheme));
assert.ok(['control', 'verify'].includes(mode));
assert.ok(['system', 'editorial'].includes(type) && ['quiet', 'agent', 'coordinator'].includes(team));
assert.ok(action === 'observe' || (phone && ['preview', 'tap', 'deny', 'fallback', 'refuse', 'cancel', 'withdraw', 'transfer', 'chip'].includes(action)));
const fallback = ['fallback', 'refuse', 'transfer'].includes(action), chip = action === 'chip';
const denied = action === 'deny' || action === 'refuse' || chip;
const opens = action === 'preview' || action === 'tap' || action === 'fallback';
const scenario = { engine, width, look, colorScheme, type, team, action };
const base = mode === 'verify' ? await json(process.stdin) : null;
if (base) {
  assert.equal(base.mode, 'control');
  assert.equal(base.complete, true);
  assert.deepEqual(base.scenario, scenario);
}
const here = file => import(pathToFileURL(resolve(file)));
const { fixtureControl } = await here('tests/fixture_control.mjs');
const { Api } = await here('web/api.mjs');
const { pencilBuild, verifyPencilBuild } = await here('tests/pencil_browser_build.mjs');
const build = pencilBuild(['inline-composer.mjs', 'topic-preview.mjs', 'in-place-navigation.mjs', 'rail-dense.css', 'wheelhouse.mjs', 'wheelhouse.css']);
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'cleanup.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const gates = new Map(['topic_opening', 'memory_items', 'topic_pulse'].map(name => [name, Promise.withResolvers()]));
const faults = [], reads = [], counts = {}, requests = new Map();
let browser, page, served, frames, complete = false, phase = 'setup';
try {
  const { origin, instance_id, actor, token, agent } = await control({ method: 'ready' });
  const [home, other] = ['Town projects', 'Garden shifts'].map((title, i) =>
    ({ id: 't-' + 'bc'[i].repeat(32), title }));
  if (team === 'coordinator') await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  if (team === 'agent') other.participants = [agent];
  const created = await control({ method: 'navigation_topics', topics: [home, other] });
  for (const receipt of created) assert.equal(receipt.status, 'committed');
  const root = created[1].result.message_id;
  assert.ok(root);
  // Match the original departure from a private, expanded designed pin.
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const post = await control({ method: 'agent_message', operation_id: crypto.randomUUID(), sender: actor,
    topic_id: home.id, source: 'topic', divergence_reason: 'Separate bulletin.',
    body: 'Garden shifts\n\nThe tool library opens early on Saturday.',
    design: { family: 'broadsheet', palette: { ground: '#f2eee5', ink: '#271f1b', accent: '#892e2d' },
      face: 'playfair-display', crop: 'whole', loudness: 1, seed: 42 } });
  assert.equal(post.status, 'committed');
  const pinned = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'topic_pin.set',
    target: { topic_id: home.id, message_id: post.result.message_id }, args: { kind: 'message', pinned: true },
    expected: { authority: { authority_id, authority_epoch } } });
  assert.equal(pinned.status, 'committed');
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] }
    : { executablePath: process.env.AIM_WEBKIT });
  page = await browser.newPage({ viewport: { width, height: phone ? 844 : 950 }, isMobile: phone,
    hasTouch: phone, colorScheme, serviceWorkers: 'block' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => faults.push(e.message));
  await page.addInitScript(({ look, instance_id, actor, type }) => {
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-type', type === 'system' ? '' : type);
    window.noteHits = [];
    document.addEventListener('click', event => {
      if (event.target.closest('#phone-note')) window.noteHits.push(location.search);
    }, true);
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
  }, { look, instance_id, actor, type });
  await page.goto(origin + '/?topic=' + home.id);
  await page.locator('body[data-ready=true] #topic-title').filter({ hasText: home.title }).waitFor();
  const press = locator => phone ? locator.tap() : locator.click();
  const pin = page.locator('#topic-pins .topic-pin-open').first();
  if (await pin.getAttribute('aria-expanded') !== 'true') await press(pin);
  await page.locator('#topic-pins [data-pin-message="' + post.result.message_id + '"][data-designed] .designed-card').waitFor();
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  await page.waitForLoadState('networkidle');
  served = await verifyPencilBuild(page, build);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.type || 'system'), type);
  const finish = request => {
    const read = requests.get(request);
    if (read) read.finished = performance.now();
  };
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  await page.route(url => url.pathname === '/api/view', async route => {
    const request = route.request(), { name, args } = request.postDataJSON();
    const owner = args?.owner_scope ?? args?.scope;
    const id = args?.topic_id ?? owner?.id ?? args?.workspace_id;
    const scope = id === other.id ? 'destination' : id === home.id ? 'source' :
      id === 'w1' ? 'workspace' : id ? (owner?.kind || 'other') + '/' + id : 'unscoped';
    const key = JSON.stringify([name, scope]);
    counts[key] = (counts[key] || 0) + 1;
    const entry = { name, scope, id, phase, start: performance.now() };
    reads.push(entry);
    requests.set(request, entry);
    if (scope === 'destination' && gates.has(name)) {
      await gates.get(name).promise;
      entry.released = performance.now();
      if (fallback && name === 'topic_opening')
        return route.fulfill({ status: 400, json: { instance_id, error: { code: 'VIEW_TOO_LARGE', message: 'Use separate reads.' } } });
      if (denied && name === 'memory_items') {
        const response = await route.fetch(), body = await response.json();
        assert.equal(body.reader_may_write, true);
        return route.fulfill({ response, json: { ...body, reader_may_write: false } });
      }
    }
    await route.continue().catch(() => {});
  });
  const shot = label => page.screenshot({ path: join(out, label + '.png') });
  phase = 'rail';
  if (phone) await page.locator('#rail-open').tap();
  const link = page.locator('#outline a[data-topic-id="' + other.id + '"]:not([data-dossier-id]):visible').first();
  const selector = '#messages .message-card[data-id="' + root + '"]';
  await link.evaluate((link, selector) => {
    const find = s => document.querySelector(s);
    const box = node => {
      if (!node || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      return width && height ? [x, y, width, height] : null;
    };
    const paint = node => {
      if (!box(node)) return null;
      const { backgroundColor, color, borderRadius } = getComputedStyle(node);
      return [backgroundColor, color, borderRadius];
    };
    const frames = [];
    let request;
    const tick = time => {
      const preview = Boolean(find('.topic-preview'));
      const pending = find('.phone-header-right > .preview-draft');
      const note = preview ? find('.topic-preview .preview-draft') : box(pending) ? pending : find('#phone-note');
      const rail = find(preview ? '.preview-right-rail' : '#things-open');
      const workspace = find(preview ? '.topic-preview .eyebrow' : '#workspace-name');
      const title = find(preview ? '.preview-title' : '#topic-title');
      const tabs = find(preview ? '.topic-preview .topic-header-tabs' : '.topic-header-bar .topic-header-tabs');
      frames.push({ time, preview, scrollY, top: box(find(selector))?.[1] ?? null,
        chip: box(find('#phone-for-you')), titleBox: box(title), menu: box(find('#topic-menu')),
        summary: box(find('#feed-wheelhouse')), headline: box(find('.wh-summary .wh-headline')),
        workspace: box(workspace)?.[1], title: box(title)?.[1], tabs: box(tabs)?.[1],
        stack: box(find(selector)?.closest('.reply-stack'))?.[1],
        space: box(find('.feed-summary-space'))?.[3], clear: Boolean(box(find('#feed-wheelhouse .wh-clear'))),
        notePaint: paint(note), railPaint: paint(rail),
        note: box(note), draft: box(note?.querySelector('svg')), rail: box(rail), icon: box(rail?.querySelector('svg')),
        pending: Boolean(box(pending)), enabled: note?.matches('button:enabled') ?? false,
        interactive: Boolean(box(find('#phone-note:enabled'))) });
      request = requestAnimationFrame(tick);
    };
    link.addEventListener('pointerdown', () => { request = requestAnimationFrame(tick); }, { capture: true, once: true });
    window.finishSwitch = () => { cancelAnimationFrame(request); return frames; };
  }, selector);
  const heldTap = async selector => {
    const glyph = page.locator(selector);
    assert.ok(await glyph.evaluate(node => {
      const b = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }), 'the glyph intercepts the tap');
    await glyph.tap();
    assert.deepEqual(await page.evaluate(() => window.noteHits), []);
    assert.equal(await page.locator('#new-message-sheet[open]').count(), 0);
  };
  phase = 'opening';
  await press(link);
  await page.locator('.topic-preview .preview-title').filter({ hasText: other.title }).waitFor();
  await shot('opening');
  // A question already on the rail chooses a waiting-message landing.
  // Let it arrive after the ordinary switch starts, before its first read.
  if (chip) {
    const text = 'Should we water the garden?';
    const asked = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id: other.id, sender: agent, join: true, whole_topic: true, read: true, body: text,
      post_args: { addressees: [actor], intent: 'ask', go_ahead: true,
        divergence_reason: 'Decide on watering separately.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text, options: [], default: null, reason: 'The gardener approves the watering schedule.' }] },
      } });
    assert.equal(asked.status, 'committed', JSON.stringify(asked));
  }
  if (base && (action === 'preview' || fallback || action === 'withdraw')) await heldTap('.topic-preview .preview-draft');
  if (action === 'withdraw') await page.keyboard.press('Tab');
  phase = 'first-card';
  gates.get('topic_opening').resolve();
  // The separate-read fallback needs notebook permission before it mounts.
  if (action === 'transfer') {
    const until = performance.now() + 10000;
    while (!reads.some(r => r.scope === 'destination' && r.name === 'memory_items')) {
      assert.ok(performance.now() < until, 'fallback did not request the notebook');
      await page.waitForTimeout(20);
    }
    await page.locator('.topic-preview').waitFor();
    await page.keyboard.press('Tab');
  }
  if (fallback) gates.get('memory_items').resolve();
  await page.locator(selector).waitFor();
  await page.locator('.feed-summary-space').waitFor();
  await shot('first-card');
  await page.waitForFunction(() => !document.querySelector('.topic-preview'));
  // Some first-card paints precede the notebook request itself.
  const deadline = performance.now() + 10000;
  while (!reads.some(r => r.scope === 'destination' && r.name === 'memory_items')) {
    assert.ok(performance.now() < deadline, 'missing destination notebook request');
    await page.waitForTimeout(20);
  }
  if (chip) await page.locator('#phone-for-you').waitFor();
  if (base && !fallback && (action === 'tap' || action === 'cancel' || denied))
    await heldTap('.phone-header-right > .preview-draft');
  if (action === 'cancel') {
    // Give the destination outline time to mount in both runs before
    // reopening it. Keep it open through the asynchronous star fetch.
    await page.waitForTimeout(300);
    await page.locator('#rail-open').tap();
    await page.locator('#rail.open').waitFor();
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.locator('#rail.open').waitFor({ state: 'detached' });
  }
  if (phone && action !== 'observe') await page.waitForTimeout(360);
  if (!fallback) assert.deepEqual(await page.evaluate(() => window.noteHits), []);
  phase = 'permission';
  gates.get('memory_items').resolve();
  if (phone && !denied) await page.locator('#phone-note:enabled').waitFor();
  if (denied && base) await page.locator('.phone-header-right > .preview-draft').waitFor({ state: 'detached' });
  if (!base && opens) await page.locator('#phone-note').tap();
  if (opens) {
    await page.locator('#phone-note[aria-expanded=true]').waitFor();
    await page.locator('#new-message-sheet[open]').waitFor();
  }
  await shot('permission');
  phase = 'settling';
  gates.get('topic_pulse').resolve();
  await page.locator(chip ? '#feed-wheelhouse .wh-waits' : '#feed-wheelhouse .wh-clear').waitFor();
  await page.locator('#feed-wheelhouse .wh-more:not(.wh-upcoming-more)').waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // In-place switches keep the original document's networkidle event.
  // Count through the last deferred read, including colors and capabilities.
  const until = performance.now() + 10000;
  while (reads.some(r => !r.finished || performance.now() - r.finished < 300)) {
    assert.ok(performance.now() < until, 'reads did not settle');
    await page.waitForTimeout(30);
  }
  await shot('settled');
  frames = await page.evaluate(() => window.finishSwitch());
  assert.deepEqual(faults, []);
  const hits = await page.evaluate(() => window.noteHits);
  assert.equal(hits.length, Number(opens));
  if (opens) assert.equal(new URLSearchParams(hits[0]).get('topic'), other.id);
  for (const name of gates.keys()) assert.ok(counts[JSON.stringify([name, 'destination'])] > 0, name);
  if (base) assert.deepEqual(counts, base.counts, 'view counts per name and scope must match control');
  const opening = frames.findIndex(f => f.preview), first = frames.findIndex(f => f.top !== null);
  const end = frames.at(-1);
  assert.ok(opening >= 0 && first > opening && frames[first].space > 0 && !frames[first].clear);
  assert.ok((chip ? end.chip : end.clear) && end.top !== null && (!phone || (denied ? !end.note : end.enabled)));
  if (mode === 'verify') {
    if (!chip) assert.ok(Math.abs(end.top - base.frames.at(-1).top) <= 1, 'settled card matches control');
    for (const frame of frames.slice(opening)) {
      for (const key of ['workspace', 'title', 'tabs'])
        assert.ok(Math.abs(frame[key] - end[key]) <= 1, key + ' ' + frame.time);
    }
    if (!chip) for (const frame of frames.slice(first)) {
      assert.ok(frame.top !== null && Math.abs(frame.top - end.top) <= 1, JSON.stringify(frame));
      assert.ok(Math.abs(frame.stack - end.stack) <= 1, JSON.stringify(frame));
      assert.equal(frame.scrollY, 0);
    }
    if (phone) {
      assert.ok(!end.pending);
      if (!fallback) {
        assert.ok(frames[first].pending);
        assert.equal(frames[first].enabled, false);
      }
      if (chip) assert.ok(frames.some(f => f.chip && f.pending), 'visible chip before refusal');
      for (const frame of frames.slice(opening)) {
        for (const key of ['rail', 'icon', ...(denied ? [] : ['note', 'draft'])]) {
          assert.ok(end[key] && frame[key]?.every((v, i) => Math.abs(v - end[key][i]) <= 1), key + ' ' + frame.time);
        }
        if (action === 'observe') {
          assert.deepEqual(frame.notePaint, end.notePaint, 'Note colors and shape');
          assert.deepEqual(frame.railPaint, end.railPaint, 'right rail colors and shape');
        }
        if (frame.preview || frame.pending) assert.equal(frame.interactive, false);
        if (denied && !frame.preview && frame.top !== null) {
          for (const key of ['chip', 'titleBox', 'menu']) {
            if (key === 'chip' && !frame.chip && (!chip || frame.pending)) continue;
            assert.ok(end[key] && frame[key]?.every((v, i) => Math.abs(v - end[key][i]) <= 1), key);
          }
        }
      }
    }
  }
  complete = true;
} catch (error) {
  faults.push(String(error));
  throw error;
} finally {
  frames ??= await page?.evaluate(() => window.finishSwitch?.()).catch(() => null);
  const start = frames?.find(f => f.preview || f.pending), end = frames?.find(f =>
    start && f.time >= start.time && !f.preview && !f.pending && (denied || f.enabled));
  for (const gate of gates.values()) gate.resolve();
  try {
    await writeFile(join(out, 'frames.json'), JSON.stringify({ scenario, mode, complete, phase,
      served, faults, counts, reads, frames, heldGlyphMs: phone && end ? end.time - start.time : null }, null, 2));
  } finally {
    try { await browser?.close(); }
    finally { fixture.stdin.end(); assert.equal((await exit).code, 0, errors()); }
  }
}
