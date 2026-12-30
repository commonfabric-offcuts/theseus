// Run from the checkout being tested with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'look.css', 'dossier-chat.mjs', 'reply-stacks.mjs', 'fold.mjs', 'message-menu.mjs']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

// Use new messages in every scene so that each open changes a saved personal fold.
async function seed({ origin, actor, agent }, topic_id) {
  const helper = 'fixture-planning-agent', peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Harbor walk', participants: [peer, agent, helper] },
  ] });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id, sender, body,
    read: true, whole_topic: true, post_args });
  const root = await post(agent, 'Where shall we meet?', { divergence_reason: 'Planning our walk.' });
  const own = await post(actor, 'I will bring the tickets and check the departure boards at the station before we leave for the island with the rest of the morning tour group.\nSee you there.', { reply_to: root });
  const first = await post(peer, 'I can bring the map.\nWe should meet early.', { reply_to: root });
  const last = await post(peer, 'The footpath is open again.\nThe bridge is open too.', { reply_to: root });
  const note = await post(helper, 'I checked the tide chart for Saturday.\nThe ferry can leave.', {
    reply_to: root, reply_without_quote: 'About the crossing.', intent: 'tell', addressees: [agent] });
  const photo = await commit({ method: 'agent_message', topic_id, sender: actor, reply_to: root, body: '',
    read: true, attachments: [{ name: 'Pier.png', png: [640, 480] }] });
  const rich = await post(helper, '# Departures\n\nTake the ferry.', {
    reply_to: root, reply_without_quote: 'About the crossing.', intent: 'tell', addressees: [agent] });
  const ids = { own, first, last, note, photo, rich };
  for (const id of Object.values(ids)) await commit({ method: 'stack_act', sender: actor, kind: 'message.fold',
    message_id: id, args: { folded: true } });
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  return { url: origin + '/?topic=' + topic_id, root, ids };
}

function inspect(card) {
  const words = card.querySelector('.message-folded > .folded-words'), surface = card.querySelector('.chat-surface');
  const style = el => getComputedStyle(el);
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    .map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
  const contrast = node => {
    const layers = [];
    for (let el = node; el; el = el.parentElement) {
      if (el === card && surface) layers.unshift(style(surface).backgroundColor);
      layers.unshift(style(el).backgroundColor);
    }
    ctx.clearRect(0, 0, 1, 1);
    layers.forEach(paint);
    const bg = luminance();
    paint(style(node).color);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  };
  const box = surface?.getBoundingClientRect(), rect = words.getBoundingClientRect();
  const face = getComputedStyle(card, '::before');
  return { bubble: card.dataset.chatBubble, run: card.dataset.chatRun, face: card.dataset.chatFace,
    faceOpacity: Number(face.opacity), cursor: style(words).cursor, words: words.textContent,
    font: [style(words).fontSize, style(words).lineHeight, style(words).fontFamily],
    lines: rect.height / parseFloat(style(words).lineHeight), contrast: contrast(words),
    ellipsis: style(words).textOverflow, overflowing: words.scrollWidth > words.clientWidth,
    picture: Boolean(card.querySelector('.fold-picture')?.getClientRects().length),
    hiddenBody: !card.querySelector('.message-preview')?.getClientRects().length,
    fill: surface && style(surface).backgroundColor, ring: surface && style(surface).borderTopWidth,
    inBounds: box && box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1 &&
      rect.left >= box.left && rect.right <= box.right + 1 && rect.top >= box.top && rect.bottom <= box.bottom + 1 };
}

async function scene(facts, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  if (process.env.FOLDED_CHAT_CASE && process.env.FOLDED_CHAT_CASE !== key) return;
  const data = await seed(facts, key);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, errors: [], rows: {}, opens: [] };
  report.foldWrites = 0;
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const act = request.postDataJSON();
    if (act?.kind === 'message.fold') report.foldWrites++;
  });
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(12000);
  const press = target => phone ? target.tap() : target.click();
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const center = target => target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  try {
    await page.addInitScript(({ look, colorScheme }) => {
      localStorage.setItem('theseus-look', look);
      if (colorScheme === 'dark') localStorage.setItem('theseus-type', 'editorial');
    }, { look, colorScheme });
    await page.goto(data.url);
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (colorScheme === 'dark') assert.equal(await page.locator('html').getAttribute('data-type'), 'editorial');
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    const stack = page.locator('.reply-stack[data-view=chat][data-stack="' + data.root + '"]');
    const card = id => stack.locator('.message-card[data-id="' + id + '"]');
    await stack.waitFor();
    if (await page.locator('#agent-coordination-show button[aria-pressed=false]').isVisible())
      await press(page.locator('#agent-coordination-show button'));
    if (before) for (const id of [data.ids.note, data.ids.rich]) {
      const toggle = stack.locator('.message-fold[data-id="' + id + '"] > .fold-line');
      if (await toggle.isVisible()) await press(toggle);
    }
    await center(card(data.ids.last));
    for (const [name, id] of Object.entries(data.ids)) {
      const folded = card(id);
      await folded.locator('.message-folded').waitFor();
      report.rows[name] = await folded.evaluate(inspect);
    }
    await shot('folded');
    const { own, first, last, note, photo } = report.rows;
    assert.equal(photo.words, 'Picture');
    assert.equal(first.words, 'I can bring the map.');
    if (before) {
      for (const row of Object.values(report.rows)) assert.equal(row.bubble, undefined);
    } else {
      assert.deepEqual([own, first, last, note, photo].map(row => row.bubble), ['own', 'peer', 'peer', 'outline', 'own']);
      assert.equal(report.rows.rich.bubble, 'outline');
      assert.equal(report.rows.rich.words, 'Departures');
      assert.ok(!first.face && last.face && note.face && !own.face);
      assert.equal(note.faceOpacity, .62);
      assert.equal(note.fill, 'rgba(0, 0, 0, 0)');
      assert.equal(note.ring, '1px');
      assert.ok(own.overflowing);
      for (const row of Object.values(report.rows)) {
        assert.ok(row.inBounds && row.hiddenBody && !row.picture);
        assert.ok(row.contrast >= 4.5 && Math.abs(row.lines - 1) < .08);
        assert.equal(row.ellipsis, 'ellipsis');
        assert.equal(row.cursor, 'pointer');
      }
    }
    // Capture the old fold and opening on Live. On the candidate also
    // tap down the stack without dismissing the preceding touch bar.
    for (const name of before ? ['own'] : Object.keys(data.ids)) {
      const id = data.ids[name], target = card(id), line = target.locator('.message-folded');
      if (name === 'note' || name === 'rich') {
        const author = target.locator('.message-author .author-name[data-open-agent]');
        await center(author);
        await press(author);
        // The fixture agent is a topic participant outside the outcome team.
        await page.locator('body[data-topic-agents] #team-page').waitFor();
        await press(page.getByRole('tab', { name: 'Feed', exact: true }));
        await line.waitFor();
        assert.equal(report.foldWrites, report.opens.length, 'opening Agents must not change a fold');
        (report.byline ??= []).push(name);
      }
      await center(line);
      const response = page.waitForResponse(r => {
        try { return r.request().postDataJSON()?.kind === 'message.fold'; } catch { return false; }
      });
      response.catch(() => {});
      await press(line);
      const receipt = await (await response).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.message_id, id);
      assert.equal(receipt.result.folded, false);
      await line.waitFor({ state: 'detached' });
      await target.waitFor();
      if (!before && !['photo', 'rich'].includes(name)) {
        // Opening can light the bubble. Check the active tint separately
        // from the resting fill without moving focus between line presses.
        const paint = await target.evaluate(el => {
          const surface = el.querySelector('.chat-surface');
          const probe = document.createElement('span');
          probe.hidden = true;
          probe.style.backgroundColor = 'var(--chat-hover-fill,color-mix(in srgb,var(--chat-ink) 4%,var(--message-card-surface)))';
          surface.append(probe);
          const tint = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { lit: el.classList.contains('lit'), shown: getComputedStyle(surface).backgroundColor, tint };
        });
        (report.paint ??= {})[name] = paint;
        assert.equal(paint.shown, paint.lit ? paint.tint : report.rows[name].fill);
        const font = await target.locator('.message-preview').evaluate(el => {
          const style = getComputedStyle(el);
          return [style.fontSize, style.lineHeight, style.fontFamily];
        });
        assert.deepEqual(font, report.rows[name].font);
      }
      if (name === 'rich') await target.locator('.message-preview').waitFor();
      report.opens.push(name);
      assert.equal(report.foldWrites, report.opens.length, 'one fold write per line press');
    }
    // Focus has moved to the final reply. Check each earlier bubble at rest.
    if (!before) for (const name of ['own', 'first', 'last', 'note', 'photo']) {
      const target = card(data.ids[name]);
      assert.equal(await target.evaluate(el => el.classList.contains('lit')), false);
      const shown = await target.locator('.chat-surface').evaluate(el => getComputedStyle(el).backgroundColor);
      assert.equal(shown, report.rows[name].fill);
    }
    await shot('open');
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    await shot('failure').catch(e => console.error(key, e.message));
    console.error(key, error.message.slice(0, 300));
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await scene(facts, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (!reports.length || reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
