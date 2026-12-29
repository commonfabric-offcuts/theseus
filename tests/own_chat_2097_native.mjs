// Run from each checkout being compared, with AIM_PLAYWRIGHT_CORE (index.mjs)
// and AIM_CHROME set. Pass output directory, then chromium or webkit.
// Add --grey to check the grey agent cards and folders setting.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const build = pencilBuild(['dossier-chat.mjs', 'stack-look.css', 'marks.mjs']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py',
  '--live', '--freshness', '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const cases = [];
let browser;

async function seed({ actor, agent }, topic) {
  const peer = 'fixture-other-person', writer = 'aim-ux';
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Harbor walk', participants: [peer, writer, agent] },
  ] });
  let serial = 0;
  async function commit(request) {
    const receipt = await control({ ...request, operation_id: topic + '-' + ++serial });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  }
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id: topic,
    sender, body, post_args, whole_topic: true, read: true });
  const root = await post(agent, 'Where shall we meet?', { divergence_reason: 'Planning our walk.' });
  const reply = (who, words) => post(who, words, { reply_to: root,
    ...(who === writer && { reply_without_quote: 'A suggestion for the group.' }) });
  const ids = [
    await reply(actor, 'At the east pier.'),
    await reply(peer, 'Great, I can walk there.'),
    await reply(peer, 'What time?'),
    await reply(writer, 'Before the ferry leaves.'),
    await reply(actor, 'Let’s meet at nine.'),
    await reply(actor, 'I’ll bring a map.'),
    await reply(actor, 'See you there.'),
  ];
  await commit({ method: 'stack_act', sender: actor, message_id: root, kind: 'stack.level',
    args: { view: 'chat', level: 'open' } });
  return ids;
}

function snapshot(cards) {
  const box = el => el?.getClientRects().length ? el.getBoundingClientRect().toJSON() : null;
  return cards.map(card => {
    const author = card.querySelector(':scope > .message-author');
    const face = getComputedStyle(card, '::before');
    return { id: card.dataset.id, side: card.dataset.chatBubble, run: card.dataset.chatRun,
      row: box(card), bubble: box(card.querySelector(':scope > .chat-surface')),
      name: box(author.querySelector('.author-name')), time: box(author.querySelector('time')),
      words: box(card.querySelector(':scope > .message-preview')),
      label: author.querySelector('.message-time')?.innerText, timestamp: author.querySelector('time')?.textContent,
      fill: getComputedStyle(card.querySelector('.chat-surface')).backgroundColor,
      ink: getComputedStyle(card.querySelector('.message-preview')).color,
      face: card.dataset.chatFace, content: face.content, faceLeft: face.left,
      faceColor: face.color, faceBackground: face.backgroundColor };
  });
}

function contrast(ink, paper) {
  function light(rgb) {
    const [r, g, b] = rgb.match(/[\d.]+/g).map(value => {
      const c = Number(value) / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }
  const a = light(ink), b = light(paper);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

function checkRuns(rows) {
  assert.deepEqual(rows.map(r => [r.side, r.run]), [
    ['own', 'only'], ['peer', 'first'], ['peer', 'last'], ['outline', 'only'],
    ['own', 'first'], ['own', 'middle'], ['own', 'last'],
  ]);
  for (const r of rows) {
    const first = ['first', 'only'].includes(r.run), last = ['last', 'only'].includes(r.run);
    assert.equal(Boolean(r.time), first, 'one timestamp per run');
    assert.equal(Boolean(r.name), first && r.side !== 'own', 'only other speakers have a visible name');
    assert.equal(Boolean(r.face), last && r.side !== 'own', 'only other speakers have a final chip');
    if (r.side !== 'own') {
      if (last) assert.ok(r.content.includes(r.face));
      continue;
    }
    assert.equal(r.content, 'none');
    if (first) {
      assert.equal(r.label.trim(), r.timestamp, 'no stranded author separator');
      assert.ok(r.time.bottom <= r.bubble.top + 1 && r.time.right <= r.bubble.right + 1);
      assert.ok(Math.abs(r.time.right - r.words.right) <= 1, 'time aligns with the right text inset');
    }
    const peer = rows[2];
    assert.ok(Math.abs(r.row.right - r.bubble.right - parseFloat(peer.faceLeft)) <= 1, 'outer edges match');
  }
}

async function scene(facts, width, look, scheme) {
  const phone = width === 390;
  const name = [engine, width, look, scheme].join('-');
  const result = { name, errors: [] };
  cases.push(result);
  const ids = await seed(facts, name);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  const shot = stage => page.screenshot({ path: join(out, name + '-' + stage + '.png') });
  const press = locator => phone ? locator.tap() : locator.click();
  page.on('pageerror', e => result.errors.push(e.message));
  page.setDefaultTimeout(6000);
  try {
    const grey = process.argv.includes('--grey');
    await page.addInitScript(({ look, grey }) => {
      localStorage.setItem('theseus-look', look);
      if (grey) localStorage.setItem('theseus-agent-cards', 'grey');
    }, { look, grey });
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    const rows = page.locator('#messages .stack-replies .message-card[data-chat-bubble]');
    await rows.nth(6).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (grey) assert.equal(await page.locator('html').getAttribute('data-agent-cards'), 'grey');
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    const own = rows.nth(4), words = own.locator(':scope > .message-preview');
    await own.evaluate(card => card.scrollIntoView({ block: 'center', behavior: 'instant' }));
    result.rows = await rows.evaluateAll(snapshot);
    assert.deepEqual(result.rows.map(r => r.id), ids);
    await shot('rest');
    const bar = page.locator('.message-bar:visible');
    if (!phone) {
      await words.hover();
      await bar.waitFor();
      result.hover = await bar.boundingBox();
      await shot('hover');
    }
    await press(words);
    await bar.waitFor();
    result.bar = await bar.boundingBox();
    result.bubble = await own.locator('.chat-surface').boundingBox();
    result.lit = await rows.evaluateAll(snapshot);
    await shot('pressed');
    const field = own.locator('.message-edit-in-card .message-edit-field');
    async function edit() {
      await press(bar.getByRole('button', { name: 'More for this message' }));
      await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
      await field.waitFor();
      await page.waitForFunction(() => document.activeElement?.matches('.message-edit-in-card .message-edit-field[contenteditable=true]'));
      assert.equal(await field.innerText(), 'Let’s meet at nine.');
    }
    async function cancelEdit() {
      await press(own.getByRole('button', { name: 'Cancel', exact: true }));
      await field.waitFor({ state: 'detached' });
    }
    await edit();
    result.editor = await own.locator('.message-edit-in-card').boundingBox();
    result.editBubble = await own.locator('.chat-surface').boundingBox();
    result.colors = await field.evaluate(el => {
      const sheet = el.closest('.message-edit-in-card');
      const cancel = getComputedStyle(sheet.querySelector('[data-act=cancel]'));
      return { ink: getComputedStyle(el.querySelector('.md-p') || el).color,
        paper: getComputedStyle(sheet).backgroundColor, cancel: cancel.color, button: cancel.backgroundColor };
    });
    const { ink, paper, cancel, button } = result.colors;
    result.draftContrast = contrast(ink, paper);
    result.cancelContrast = contrast(cancel, button);
    await shot('edit');
    await cancelEdit();
    // Do it again on the same message to catch a stale toolbar or editor.
    await press(words);
    await edit();
    await cancelEdit();
    assert.deepEqual(result.errors, []);
    const { hover, bar: pressed, editor, bubble, editBubble } = result;
    if (hover) assert.ok(hover.x + hover.width <= bubble.x, 'hover bar sits beside the bubble');
    assert.ok(pressed.y >= bubble.y + bubble.height && pressed.x >= 0 && pressed.x + pressed.width <= width);
    assert.ok(editor.y >= editBubble.y + editBubble.height && editor.x >= 0 && editor.x + editor.width <= width);
    checkRuns(result.rows);
    checkRuns(result.lit);
    checkRuns(await rows.evaluateAll(snapshot));
    assert.ok(result.draftContrast >= 4.5 && result.cancelContrast >= 4.5, JSON.stringify(result.colors));
    result.passed = true;
  } catch (error) {
    result.error = error.stack;
    await shot('failure').catch(() => {});
    console.error(name, error.message.slice(0, 340));
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark'])
    await scene(facts, width, look, scheme);
  console.log(engine, browser.version(), cases.filter(c => c.passed).length, 'of', cases.length, 'passed');
  if (cases.some(c => !c.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), cases }, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
