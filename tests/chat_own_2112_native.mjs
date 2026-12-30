// Run from the checkout being tested with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'look.css', 'dossier-chat.mjs', 'stack-feed.mjs', 'card-reading.mjs']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

// Each layout gets two fresh Asks because withdrawal is permanent.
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
  const rich = await post(actor, '## Walk\n\n- Boots\n- Tickets\n\n~~~js\nlet pier = 5;\n~~~\n\n' +
    '| Stop | Time |\n| --- | --- |\n| Ferry | 9:15 |\n\n' +
    Array.from({ length: 14 }, (_, i) => 'Stop ' + (i + 1)).join('\n'), { reply_to: root });
  const photo = await commit({ method: 'agent_message', topic_id, sender: actor, reply_to: root, body: '',
    read: true, attachments: [{ name: 'Pier.png', png: [900, 560] }] });
  const first = await post(actor, 'Could you check the ferry times?', {
    reply_to: root, intent: 'ask', addressees: [agent] });
  await post(peer, 'I will bring tea.', { reply_to: root });
  const last = await post(actor, 'Please check the route.\n\n- Pier\n- Station', {
    reply_to: root, intent: 'ask', addressees: [agent, helper, peer] });
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  return { url: origin + '/?topic=' + topic_id, root, rich, photo, asks: [first, last],
    labels: ['Asks ' + agent, 'Asks ' + agent + ', ' + helper + ', ' + peer] };
}

function inspect(card) {
  const words = card.querySelector('.message-preview'), surface = card.querySelector('.chat-surface');
  const label = card.querySelector('.chat-ask-to'), wait = card.querySelector('.waiting-silence');
  const style = el => getComputedStyle(el);
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    .map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
  const contrast = node => {
    const layers = [];
    for (let el = node; el; el = el.parentElement) {
      if (el === card && surface && words.contains(node)) layers.unshift(style(surface).backgroundColor);
      layers.unshift(style(el).backgroundColor);
    }
    ctx.clearRect(0, 0, 1, 1);
    layers.forEach(paint);
    const bg = luminance();
    paint(style(node).color);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  };
  const box = surface?.getBoundingClientRect(), rect = words.getBoundingClientRect(), to = label?.getBoundingClientRect();
  const fits = b => b.width > 0 && b.left >= 0 && b.right <= innerWidth + 1;
  return { bubble: card.dataset.chatBubble, lines: rect.height / parseFloat(style(words).lineHeight),
    blocks: ['.md-heading', '.md-list', '.md-pre', '.md-table'].filter(s => words.querySelector(s)),
    textContrast: contrast(words), fill: surface && style(surface).backgroundColor,
    whole: box && fits(box) && rect.left >= box.left && rect.right <= box.right && rect.bottom <= box.bottom &&
      words.scrollHeight <= words.clientHeight + 1 && !card.querySelector('.chat-more'),
    label: label && { text: label.textContent, contrast: contrast(label), under: fits(to) && to.top >= box.bottom &&
      to.right <= box.right + 1, lines: to.height / parseFloat(style(label).lineHeight) },
    wait: wait && { name: wait.getAttribute('aria-label'), contrast: contrast(wait), fits: fits(wait.getBoundingClientRect()) } };
}

async function scene(facts, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  if (process.env.OWN_CHAT_CASE && process.env.OWN_CHAT_CASE !== key) return;
  const data = await seed(facts, key);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, errors: [], asks: [], withdrawals: [] };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(12000);
  const press = target => phone ? target.tap() : target.click();
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const center = target => target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(data.url);
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    const stack = page.locator('.reply-stack[data-view=chat][data-stack="' + data.root + '"]');
    const card = id => stack.locator('.message-card[data-id="' + id + '"]');
    await stack.waitFor();
    const rich = card(data.rich);
    await center(rich);
    report.rich = await rich.evaluate(inspect);
    await shot('rich');
    assert.deepEqual(report.rich.blocks, ['.md-heading', '.md-list', '.md-pre', '.md-table']);
    assert.equal(report.rich.bubble, before ? undefined : 'own');
    if (!before) assert.ok(report.rich.whole && report.rich.lines > 12 && report.rich.textContrast >= 4.5);
    const photo = card(data.photo);
    await center(photo);
    await photo.locator('.card-image[data-picture-loaded]').waitFor();
    report.photo = await photo.evaluate(async el => {
      const widths = [], picture = el.querySelector('.card-image'), bubble = el.querySelector('.chat-surface');
      for (let i = 0; i < 10; i++) {
        await new Promise(requestAnimationFrame);
        if (i >= 2) widths.push(picture.clientWidth);
      }
      const image = picture.getBoundingClientRect(), box = (bubble || el).getBoundingClientRect();
      return { widths, bubble: el.dataset.chatBubble, fits: box.left >= 0 && box.right <= innerWidth + 1 &&
        image.left >= box.left && image.right <= box.right && image.top >= box.top && image.bottom <= box.bottom };
    });
    await shot('photo');
    assert.equal(report.photo.bubble, before ? undefined : 'own');
    assert.ok(report.photo.fits && report.photo.widths[0] >= 150 && new Set(report.photo.widths).size === 1);
    for (const [index, id] of data.asks.entries()) {
      const ask = card(id);
      await center(ask);
      const sample = await ask.evaluate(inspect);
      report.asks.push(sample);
      await shot('ask-' + index);
      if (before) { assert.equal(sample.label, null); continue; }
      assert.equal(sample.bubble, 'own');
      assert.equal(sample.fill, report.rich.fill);
      assert.ok(sample.whole && sample.textContrast >= 4.5);
      assert.equal(sample.label?.text, data.labels[index]);
      assert.ok(sample.label.under && sample.label.contrast >= 4.5);
      if (phone && index) assert.ok(sample.label.lines > 1.5);
      assert.equal(sample.wait?.name, 'Waiting for a reply');
      assert.ok(sample.wait.fits && sample.wait.contrast >= 4.5);
      await press(ask.locator('.waiting-silence'));
      await page.getByRole('menuitem', { name: 'Silence', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await ask.focus();
      await press(page.locator('.message-bar:visible').getByRole('button', { name: 'More for this message', exact: true }));
      const withdraw = page.getByText('Withdraw question', { exact: true });
      await withdraw.waitFor();
      await shot('menu-' + index);
      const response = page.waitForResponse(r => {
        try { return r.request().postDataJSON()?.kind === 'message.withdraw'; } catch { return false; }
      });
      response.catch(() => {});
      await press(withdraw);
      const receipt = await (await response).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.message_id, id);
      await ask.waitFor({ state: 'hidden' });
      report.withdrawals.push(id);
    }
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
