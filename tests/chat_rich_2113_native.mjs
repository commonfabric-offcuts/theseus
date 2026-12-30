// Run from the checkout under test with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'look.css', 'feed-passages.mjs', 'dossier-chat.mjs',
  'message-menu.mjs', 'card-scroll.mjs', 'message-format.mjs', 'message-controls.mjs',
  'feed-fence-copy.mjs', 'pane-keys.mjs', ...(before ? [] : ['chat-disclosure.mjs'])]);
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
  const root = await post(other, 'Plan for the ferry', {});
  const tell = body => post(other, body, { reply_to: root, intent: 'tell', addressees: [actor] });
  const notes = await tell('## Before boarding\n\n- Bring tickets\n- Meet at the east gate');
  const details = await tell('~~~js\nconst route = "East harbour to the lighthouse and back";\n~~~\n\n' +
    '| Departure | Pier | Destination |\n| --- | --- | --- |\n| 9:15 AM | East | Lighthouse |');
  const lines = n => Array.from({ length: n }, (_, i) => 'Stop ' + (i + 1)).join('\n');
  const exact = await tell(lines(12));
  const long = await tell('## Stops along the coast\n\n' + lines(17));
  const outline = await post(helper, 'The launch will wait for the last group. '.repeat(21), {
    reply_to: root, intent: 'tell', addressees: [agent], reply_without_quote: 'About the trip.' });
  const route = await tell(lines(32) + '\n\n~~~js\nconst distance = 17;\n~~~\n\n[Map `A1`](https://example.org/map)');
  const short = await tell('Ready to leave.');
  await level(root, 'chat');
  return { url: origin + '/?topic=' + topic_id, ids: { root, notes, details, exact, long, outline, route, short } };
}

function inspect(card) {
  const words = card.querySelector('.message-preview'), surface = card.querySelector('.chat-surface');
  const button = card.querySelector('.chat-more'), style = node => getComputedStyle(node);
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let node = card; node; node = node.parentElement) layers.unshift(style(node).backgroundColor);
  const paint = (color, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  };
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    .map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = node => {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of layers) paint(color);
    if (surface) paint(style(surface).backgroundColor, Number(style(surface).opacity));
    paint(style(node).backgroundColor);
    const bg = luminance();
    paint(style(node).color);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  };
  const text = words.getBoundingClientRect(), box = surface?.getBoundingClientRect();
  const leading = parseFloat(style(words).lineHeight);
  return { bubble: card.dataset.chatBubble, height: text.height, leading, lines: text.height / leading,
    scrollHeight: words.scrollHeight, mask: style(words).maskImage, top: box?.top,
    inside: !box || (box.left >= 0 && box.right <= innerWidth && text.left >= box.left && text.right <= box.right),
    blocks: ['.md-heading', '.md-list', '.md-pre', '.md-table'].filter(selector => words.querySelector(selector)),
    button: button && { label: button.textContent, expanded: button.getAttribute('aria-expanded'),
      controls: button.getAttribute('aria-controls') === words.id, contrast: contrast(button),
      inside: button.getBoundingClientRect().bottom <= box.bottom && button.getBoundingClientRect().top >= text.bottom,
      left: button.getBoundingClientRect().left - text.left, weight: style(button).fontWeight } };
}

async function scene({ url, ids }, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, errors: [] };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(30000);
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.addInitScript(() => {
      const getter = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight').get;
      const rect = Element.prototype.getBoundingClientRect;
      window.capReads = [];
      window.previewRects = [];
      Element.prototype.getBoundingClientRect = function () {
        if (this.matches('.message-preview') && this.parentElement?.dataset.chatCap)
          window.previewRects.push({ id: this.parentElement.dataset.id, stack: new Error().stack });
        return rect.call(this);
      };
      Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get() {
        if (this.matches('.message-preview') && this.parentElement?.dataset.chatCap)
          window.capReads.push(this.parentElement.dataset.id);
        return getter.call(this);
      } });
    });
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    const row = name => page.locator('#messages .message-card[data-id="' + ids[name] + '"]');
    const center = locator => locator.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await row('short').waitFor();
    await center(row('details'));
    await settle();
    await shot('blocks');
    report.rows = {};
    for (const name of Object.keys(ids)) report.rows[name] = await row(name).evaluate(inspect);
    const rows = report.rows;
    assert.deepEqual(rows.notes.blocks, ['.md-heading', '.md-list']);
    assert.deepEqual(rows.details.blocks, ['.md-pre', '.md-table']);
    assert.equal(rows.root.bubble, undefined);
    assert.equal(rows.short.bubble, 'peer');
    for (const name of ['notes', 'details', 'long', 'outline', 'route'])
      assert.equal(rows[name].bubble, before ? undefined : name === 'outline' ? 'outline' : 'peer', name);
    await center(row('long'));
    await settle();
    await shot('closed');
    assert.equal(rows.exact.button, null);
    assert.equal(rows.short.button, null);
    if (!before) {
      for (const [name, value] of Object.entries(rows)) {
        assert.ok(value.inside, name + ' stays within its bubble and viewport');
        if (!value.button) continue;
        assert.ok(Math.abs(value.lines - 12) < .1, name + ' ' + value.lines);
        assert.ok(value.scrollHeight > value.height);
        assert.match(value.mask, /linear-gradient/);
        assert.equal(value.button.label, 'Show more');
        assert.equal(value.button.expanded, 'false');
        assert.equal(value.button.weight, '600');
        assert.ok(value.button.inside && value.button.controls && Math.abs(value.button.left) < 1);
        assert.ok(value.button.contrast >= 4.5, name + ' contrast ' + value.button.contrast);
      }
      assert.ok(rows.long.button && rows.outline.button && rows.route.button);
      assert.ok(Math.abs(rows.exact.lines - 12) < .1, 'exactly 12 lines');
      await page.evaluate(() => { window.capReads.length = window.previewRects.length = 0; });
      for (const name of ['route', 'short', 'notes', 'long']) { await center(row(name)); await settle(); }
      report.scrollReads = await page.evaluate(() => window.capReads);
      report.scrollRects = await page.evaluate(() => window.previewRects);
      const card = row('long'), button = card.locator('.chat-more');
      const toolbar = page.locator('.message-bar:visible');
      const full = toolbar.locator('[data-act=full]');
      const checkBar = async () => {
        assert.ok(await toolbar.isVisible(), 'the toolbar stayed on the reply');
        return full.isVisible();
      };
      report.cycles = [];
      for (let i = 0; i < 2; i++) {
        await center(card);
        if (!phone) await button.hover();
        await settle();
        const closed = await card.evaluate(inspect);
        const tools = phone ? [] : [await checkBar()];
        const press = () => phone ? button.tap() : i ? button.press('Enter') : button.click();
        await press();
        await settle();
        const open = await card.evaluate(inspect);
        report.cycles.push({ closed, open, tools });
        if (!phone) tools.push(await checkBar());
        assert.equal(open.button?.label, 'Show less');
        assert.equal(open.button.expanded, 'true');
        assert.equal(open.mask, 'none');
        assert.ok(open.lines > 12 && Math.abs(open.height - open.scrollHeight) < 1);
        assert.ok(Math.abs(open.top - closed.top) < 2, 'bubble moved by ' + (open.top - closed.top));
        if (!i) await shot('open');
        if (!phone) {
          if (i) assert.ok(await button.evaluate(el => document.activeElement === el), 'keep keyboard focus on Show less');
          // Keep the pointer still while the button returns to its original place.
          await button.press('Enter');
        } else await press();
        await settle();
        if (!phone) tools.push(await checkBar());
        assert.equal((await card.evaluate(inspect)).button.label, 'Show more');
        assert.equal(await card.locator('.card-reply-composer').count(), 0);
      }
      assert.deepEqual(report.scrollReads, []);
      assert.deepEqual(report.scrollRects, []);
      if (!phone) for (const { tools } of report.cycles)
        assert.deepEqual(tools, [true, false, true], 'Show full message follows the same bubble');
      if (!phone) {
        const route = row('route');
        await center(route);
        await settle();
        const copies = page.locator('.feed-fence-copy[data-message="' + ids.route + '"]');
        assert.equal(await copies.count(), 2);
        assert.equal(await copies.evaluateAll(nodes => nodes.filter(el => !el.hidden).length), 0, 'no Copy overlay below the cutoff');
        const copy = copies.first();
        await route.press('ArrowRight');
        await settle();
        assert.equal(await route.getAttribute('data-chat-cap'), 'open');
        assert.ok(await copy.evaluate(el => document.activeElement === el && !el.hidden), 'Right reveals Copy');
        await page.keyboard.press('Tab');
        await settle();
        report.linkRevealed = await route.locator('.message-preview a').evaluate(link => {
          const box = link.getBoundingClientRect();
          return document.activeElement === link && box.top >= 0 && box.bottom <= innerHeight;
        });
        assert.ok(report.linkRevealed, 'Tab reaches the visible map link');
      }
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    await shot('failure').catch(e => console.error(key, e.message));
    console.error(key, error.message.slice(0, 200));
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
