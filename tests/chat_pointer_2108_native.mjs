// Run from the checkout under test with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'reply-stacks.mjs', 'dossier-chat.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed() {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'morning', helper = 'fixture-planning-agent';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Morning notes', participants: [agent, helper] }] });
  const other = await control({ method: 'emoji_reactor', topic_id, register: true });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id, sender, body,
    read: true, whole_topic: true, post_args });
  const level = (message_id, view) => commit({ method: 'stack_act', sender: actor,
    kind: 'stack.level', message_id, args: { level: 'open', view } });
  const heading = 'Boarding details.\n\n', text = 'The ferry is at the **west pier**.';
  const root = await post(other, 'Where do we meet?', {});
  const parent = await post(other, heading + text, { reply_to: root });
  const tickets = await post('person', 'I have the tickets. ' + 'Board the ferry at noon. '.repeat(6), { reply_to: root });
  const reply = { reply_to: parent, reply_passage: { source: { kind: 'message', id: parent, revision: 1 },
    start: heading.length, end: heading.length + text.length }, intent: 'tell', addressees: [actor] };
  const peer = await post(agent, 'At noon.\n\n> Look for the red gate.', reply);
  const continued = await post(agent, 'Bring water.', reply);
  const own = await post('person', '> ' + text + '\n\nYes.', { reply_to: parent });
  const outline = await post(helper, 'OK', { ...reply, addressees: [agent] });
  const distinct = await post('person', '> A separate quote.\n\nIs that still true?', { reply_to: tickets });
  await level(root, 'chat');
  const second = await post(other, 'Second crossing?', {});
  const source = await post(other, heading + text, { reply_to: second });
  await post('person', 'Saturday.', { reply_to: second });
  const cards = await post(agent, 'At noon.', { ...reply, reply_to: source, reply_passage: { ...reply.reply_passage,
    source: { ...reply.reply_passage.source, id: source } } });
  await level(second, 'cards');
  return { url: origin + '/?topic=' + topic_id, parent, ids: { peer, continued, own, outline, distinct, cards } };
}

function inspect(echo) {
  const entry = echo.nextElementSibling;
  const card = entry.matches('.message-card') ? entry : entry.querySelector('.message-card');
  const style = getComputedStyle(echo), line = getComputedStyle(card, '::after');
  const preview = card.querySelector('.message-preview');
  const quote = [...preview.querySelectorAll(':scope > .md-quote')];
  const visible = node => node.getClientRects().length > 0;
  const result = { side: echo.dataset.chatSide, bubble: card.dataset.chatBubble,
    quotes: quote.filter(visible).map(q => q.innerText.trim()), allQuotes: quote.length,
    text: preview.innerText, italic: style.fontStyle, border: style.borderTopWidth,
    radius: style.borderRadius, shadow: style.boxShadow, fill: style.backgroundColor,
    line: line.content, label: echo.getAttribute('aria-label'),
    pointer: echo.querySelector('.reply-echo-excerpt').dataset.words };
  if (!result.bubble) return result;
  const rect = echo.getBoundingClientRect(), bounds = card.getBoundingClientRect();
  const sheet = card.querySelector('.chat-surface'), surface = sheet.getBoundingClientRect();
  const own = result.side === 'own', edge = own ? 'right' : 'left';
  const width = parseFloat(line.width), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const surfaceStyle = getComputedStyle(sheet);
  const x = own ? surface.right - parseFloat(line.right) - width : surface.left + parseFloat(line.left);
  const y = bounds.top + parseFloat(line.top);
  const byline = card.querySelector('.message-author').getBoundingClientRect();
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let node = echo.parentElement; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  const luminance = color => {
    ctx.clearRect(0, 0, 1, 1);
    for (const fill of layers) { ctx.fillStyle = fill; ctx.fillRect(0, 0, 1, 1); }
    ctx.globalAlpha = Number(style.opacity);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    ctx.globalAlpha = 1;
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  };
  const bg = luminance(style.backgroundColor), fg = luminance(style.color);
  return { ...result, contrast: (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05),
    width, inset: parseFloat(line[edge]) / rem, column: line.gridColumn === surfaceStyle.gridColumn,
    fits: rect.left >= bounds.left && rect.right <= bounds.right && echo.scrollWidth <= echo.clientWidth + 1,
    hit: echo.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
    edge: rect[edge] - surface[edge], fromPointer: y - rect.bottom, intoSurface: y + parseFloat(line.height) - surface.top,
    inside: x >= surface.left && x + width <= surface.right && x >= rect.left && x + width <= rect.right,
    clear: !byline.width || x + width <= byline.left || x >= byline.right,
    behind: Number(line.zIndex) < Number(surfaceStyle.zIndex), events: line.pointerEvents };
}

async function scene({ url, ids, parent }, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, errors: [] };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(30000);
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const pointer = id => page.locator('#messages .reply-echo + [data-id="' + id + '"]').locator('xpath=preceding-sibling::*[1]');
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    for (const [name, id] of Object.entries(ids)) {
      const echo = pointer(id);
      await echo.waitFor();
      await echo.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const row = report[name] = await echo.evaluate(inspect);
      if (name === 'peer' || name === 'outline') await shot(name);
      assert.match(row.label, /Go to /);
      if (name !== 'distinct') assert.equal(row.pointer, before || name === 'cards'
        ? 'Boarding details.' : 'The ferry is at the west pier.');
      if (name === 'cards') {
        assert.equal(row.side, undefined);
        assert.equal(row.quotes.length, 1);
        assert.equal(row.italic, 'normal');
        continue;
      }
      assert.equal(row.side, ['own', 'distinct'].includes(name) ? 'own' : 'peer');
      assert.ok(row.hit, 'pointer takes the click');
      if (before) {
        assert.equal(row.quotes.length, row.allQuotes);
        assert.equal(row.border, '1px');
        continue;
      }
      assert.equal(row.italic, 'italic');
      assert.equal(row.border, '0px');
      assert.match(row.shadow, /inset/);
      assert.equal(row.width, 1.5);
      assert.equal(row.inset, .5);
      assert.ok(row.column && row.fits);
      assert.ok(Math.abs(row.edge) < 1 && row.inside && row.clear, name + ' alignment and byline');
      assert.ok(Math.abs(row.fromPointer) < 1 && Math.abs(row.intoSurface - 8) < 1, name + ' thread ends');
      assert.ok(row.behind && row.events === 'none');
      assert.ok(row.contrast >= 4.5, name + ' contrast ' + row.contrast);
      assert.equal(row.allQuotes, name === 'peer' ? 2 : 1);
      assert.deepEqual(row.quotes, name === 'peer' ? ['Look for the red gate.'] :
        name === 'distinct' ? ['A separate quote.'] : []);
    }
    for (const id of [ids.peer, ids.own]) {
      const echo = pointer(id);
      await (phone ? echo.tap() : echo.click());
      await page.waitForFunction(parent => document.activeElement?.closest('[data-id]')?.dataset.id === parent, parent);
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    console.error(key, error.message.slice(0, 200));
    await shot('failure').catch(e => console.error(key, 'failure screenshot', e.message));
  } finally { await page.close(); }
}
try {
  const seedData = await seed();
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await scene(seedData, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
