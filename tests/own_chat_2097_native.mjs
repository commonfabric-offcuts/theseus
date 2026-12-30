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
  '--live', '--freshness', '--other-person', '--agent-colors'],
  { env: { ...process.env, THESEUS_DELEGATED_ACTS: '1' } });
const { control, exit, errors } = fixtureControl(child);
const cases = [], credits = [];
let browser;

async function seed({ actor, agent }, topic, writerName) {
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
  // Different minute digits can push a peer's timestamp onto a second line.
  // Pin the direct scene so base and head exercise the same wrapping.
  const sent = new Date().setHours(0, 3, 0, 0);
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id: topic,
    sender, body, post_args, whole_topic: true, read: true, ...(!writerName && { at_ms: sent + serial }) });
  const root = await post(agent, 'Where shall we meet?', { divergence_reason: 'Planning our walk.' });
  const reply = (who, words) => post(who, words, { reply_to: root,
    ...(who === writer && { reply_without_quote: 'A suggestion for the group.' }) });
  // Keep each conversation within Chat’s initial seven replies. All writes
  // finish before navigation, so no reload interrupts a pending command.
  const delegated = (body, continuation = true) => commit({ method: 'dossier_fold_delegated',
    topic_id: topic, reply_to: root, writer_name: writerName, body, continuation });
  const ids = writerName ? [
    await reply(actor, 'Is the pier open?'),
    await delegated('Meet at nine.', false), await reply(actor, 'Meet at nine.'),
    await delegated('The ferry is on time.'), await delegated('Board at gate two.'),
    await reply(actor, 'I’m here.'),
  ] : [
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
  assert.equal(new Set(ids).size, ids.length);
  return { root, ids };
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

async function checkDirect({ page, rows, ids, result, phone, press, shot, width }) {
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
  // A click on desktop would fold the message. Hover already shows More.
  if (phone) await press(words);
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
  if (!phone) await words.hover();
  else if (!await own.evaluate(card => card.classList.contains('lit'))) await press(words);
  await edit();
  await cancelEdit();
  assert.deepEqual(result.errors, []);
  const { hover, bar: pressed, editor, bubble, editBubble } = result;
  if (hover) {
    assert.ok(Math.abs(hover.x + hover.width - bubble.x - bubble.width) < 1, 'hover bar ends at the right corner');
    assert.ok(hover.y < bubble.y && hover.y + hover.height >= bubble.y, 'hover bar meets the top edge');
  }
  if (phone) assert.ok(pressed.y >= bubble.y + bubble.height);
  else assert.deepEqual(pressed, hover);
  assert.ok(pressed.x >= 0 && pressed.x + pressed.width <= width);
  assert.ok(editor.y >= editBubble.y + editBubble.height && editor.x >= 0 && editor.x + editor.width <= width);
  checkRuns(result.rows);
  checkRuns(result.lit);
  checkRuns(await rows.evaluateAll(snapshot));
  assert.ok(result.draftContrast >= 4.5 && result.cancelContrast >= 4.5, JSON.stringify(result.colors));
}

async function checkWriter({ page, stack, rows, ids, writerName, result, phone, press, shot }) {
  const card = id => stack.locator('.message-card[data-id="' + id + '"]');
  const header = id => card(id).locator(':scope > .message-author');
  const gap = r => r.bubble.top - r.time.bottom;
  async function checkCredit() {
    await rows.nth(ids.length - 1).waitFor();
    const tail = await rows.evaluateAll(snapshot);
    result.credit = tail;
    assert.deepEqual(tail.map(r => r.id), ids);
    assert.deepEqual(tail.map(r => r.run), ['only', 'only', 'only', 'first', 'last', 'only']);
    for (const [i, r] of tail.entries()) {
      assert.equal(r.side, 'own');
      assert.equal(r.content, 'none');
      assert.equal(!!r.time, i !== 4);
      assert.equal(!!r.name, i === 1 || i === 3);
      if (i !== 1 && i !== 3) continue;
      const line = header(r.id);
      assert.equal(await line.getAttribute('data-delegated'), 'true');
      const credit = line.locator('.chat-for-you');
      assert.equal(await credit.innerText(), 'for you');
      assert.ok(!await line.locator('.delegated-for').isVisible());
      assert.equal(r.label.trim(), '· ' + r.timestamp);
      const writer = line.locator('.author-name');
      assert.equal(await writer.textContent(), writerName);
      r.metrics = await writer.evaluate(el => {
        const style = getComputedStyle(el);
        const line = el.closest('.message-author');
        const rect = selector => line.querySelector(selector).getBoundingClientRect().toJSON();
        return { star: rect('.card-star'), suffix: rect('.chat-for-you'), align: style.textAlign,
          clipped: el.scrollWidth > el.clientWidth, ellipsis: style.textOverflow,
          overflow: style.overflowX, lineOverflow: line.scrollWidth - line.clientWidth };
      });
      const { star, suffix, clipped, ellipsis, overflow, lineOverflow } = r.metrics;
      assert.ok(star.left >= r.row.left - 1 && star.right <= r.name.left, 'star precedes the credit');
      assert.ok(r.name.width > 0 && r.name.right <= suffix.left && suffix.right <= r.time.left);
      assert.ok(Math.abs(r.name.top - suffix.top) <= 2 && Math.abs(suffix.top - r.time.top) <= 2, 'one line');
      assert.ok(Math.abs(gap(r) - gap(tail[2])) <= 1, 'same timestamp baseline above the bubble');
      assert.ok(Math.abs(r.time.right - r.words.right) <= 1 && lineOverflow <= 1, 'right text inset');
      assert.equal(clipped, writerName.length >= 40);
      if (clipped) assert.deepEqual([ellipsis, overflow, r.metrics.align], ['ellipsis', 'hidden', 'end']);
    }
    assert.ok(Math.abs(tail[1].bubble.width - tail[2].bubble.width) <= 1, 'same words, same bubble width');
  }
  await checkCredit();
  await card(ids[3]).evaluate(c => c.scrollIntoView({ block: 'center', behavior: 'instant' }));
  if (!phone) await card(ids[3]).locator('.message-preview').hover();
  await shot('credit');
  const changeView = async view => {
    const more = stack.locator(':scope > .stack-tools [data-tool=menu]');
    // Expanding the card can already expose More and squeeze out the author.
    if (phone && await more.evaluate(el => getComputedStyle(el).opacity === '0')) {
      await stack.locator('.stack-who:visible').first().tap();
    }
    await press(more);
    await press(page.locator('[data-dossier-view="' + view + '"]:visible'));
    await stack.and(page.locator('[data-view="' + view + '"]')).waitFor();
  };
  await changeView('cards');
  const target = ids[1];
  // Cards can collapse a whole group, then show an earlier row for each reply.
  if (!await card(target).isVisible()) {
    await press(stack.locator('.stack-run[aria-expanded=false]:visible').first());
    await card(target).waitFor();
  }
  for (const row of ['.message-earlier', '.message-folded']) {
    const folded = card(target).locator(':scope > ' + row);
    if (await folded.isVisible()) await press(folded);
  }
  const principal = header(target).locator('.delegated-for');
  await principal.waitFor();
  result.principal = await principal.innerText();
  assert.equal(result.principal, 'for fixture-person');
  assert.equal(await header(target).locator('.author-name').textContent(), writerName);
  assert.ok(!await header(target).locator('.chat-for-you').isVisible());
  await shot('cards');
  await changeView('chat');
  await checkCredit();
}

async function scene(facts, width, look, scheme, writerName) {
  const phone = width <= 390;
  const name = [engine, width, look, scheme, ...(writerName ? ['writer', writerName.length] : [])].join('-');
  const result = { name, errors: [] };
  (writerName ? credits : cases).push(result);
  const { root, ids } = await seed(facts, name, writerName);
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
    const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
    const rows = stack.locator('.stack-replies .message-card[data-chat-bubble]');
    await rows.nth(ids.length - 1).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (grey) assert.equal(await page.locator('html').getAttribute('data-agent-cards'), 'grey');
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    if (writerName) {
      await checkWriter({ page, stack, rows, ids, writerName, result, phone, press, shot });
    } else {
      await checkDirect({ page, rows, ids, result, phone, press, shot, width });
    }
    assert.deepEqual(result.errors, []);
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
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    await scene(facts, width, look, scheme);
    await scene(facts, width, look, scheme, 'Harbor guide');
  }
  for (const width of [320, 390]) for (const length of [40, 300])
    await scene(facts, width, 'paper', 'light', 'W'.repeat(length));
  console.log(engine, browser.version(), cases.filter(c => c.passed).length, 'of', cases.length, 'passed');
  console.log(engine, 'writer', credits.filter(c => c.passed).length, 'of', credits.length, 'passed');
  if ([...cases, ...credits].some(c => !c.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), cases, credits }, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
