// From each checkout run this driver with OUT chromium|webkit [--before].
// Only the disposable loopback fixture and test browsers are used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
const before = mode === '--before';
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const build = pencilBuild(['aim.css', 'stack-look.css', 'dossier-chat.mjs', 'reply-stacks.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness',
  '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, cases: [], folds: [] };
let browser;

async function seed({ actor, agent }, topic, folded = false) {
  const peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden', participants: [peer, agent] }] });
  const commit = async fields => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', sender, topic_id: topic,
    body, post_args, read: true, whole_topic: true });
  const root = await post(agent, 'How did the garden fare?', { divergence_reason: 'A new field report.' });
  const reply = (sender, body) => post(sender, body, { reply_to: root,
    ...(sender === agent && { reply_without_quote: 'Report on the whole garden.' }) });
  const ids = {
    peerBubble: await reply(peer, 'The wind has dropped.'),
    peerCard: await reply(peer, '- Beds covered\n- Gates closed'),
    agentCard: await reply(agent, '# Weather\n\nLight rain at dawn.'),
    ownCard: await reply(actor, '- Check the lanes\n- Clear the drain'),
    ownBubble: await reply(actor, 'I’ll be there by nine.'),
  };
  if (folded) {
    ids.text = await reply(peer, '- Bring the geraniums inside before dusk.');
    await reply(actor, 'How do they look?');
    ids.photo = await commit({ method: 'agent_message', sender: peer, topic_id: topic, reply_to: root,
      read: true, body: '', attachments: [{ name: 'garden.png', png: [32, 24] }] });
    for (const message_id of [ids.text, ids.photo]) {
      await commit({ method: 'agent_thumb', sender: agent, message_id });
      await commit({ method: 'stack_act', sender: actor, message_id, kind: 'message.fold', args: { folded: true } });
    }
  }
  const act = (kind, args) => commit({ method: 'stack_act', sender: actor, message_id: root, kind, args });
  await act('stack.name', { name: 'Overnight summary' });
  await act('stack.level', { view: 'chat', level: 'open' });
  return { root, ids };
}

function measure(el, ids) {
  const box = node => node.getBoundingClientRect().toJSON();
  const replies = el.querySelector(':scope > .stack-replies');
  const row = id => {
    const card = replies.querySelector('.message-card[data-id="' + id + '"]');
    const surface = card.querySelector('.chat-surface');
    const style = getComputedStyle(card), face = getComputedStyle(card, '::before');
    const visible = box(surface || card);
    return { visible, side: card.dataset.chatCard, bubble: card.dataset.chatBubble,
      initials: card.dataset.chatFace, content: face.content, color: face.backgroundColor,
      faceWidth: parseFloat(face.width), faceHeight: parseFloat(face.height),
      faceX: box(card).left + parseFloat(style.borderLeftWidth) + parseFloat(face.left),
      faceBottom: box(card).bottom - parseFloat(style.borderBottomWidth) - parseFloat(face.bottom),
      overflow: card.scrollWidth - card.clientWidth, clipped: style.overflowX !== 'visible' };
  };
  return { column: box(replies), pageOverflow: document.documentElement.scrollWidth - innerWidth,
    ...Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, row(id)])) };
}

function checkLayout({ column, peerBubble, ownBubble, peerCard, agentCard, ownCard, pageOverflow }) {
  const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, a + ' should match ' + b);
  assert.equal(peerBubble.bubble, 'peer');
  assert.equal(ownBubble.bubble, 'own');
  assert.ok(peerBubble.initials && peerBubble.visible.left > column.left);
  near(ownBubble.visible.right, column.right);
  assert.ok(pageOverflow <= 1);
  for (const card of [peerCard, agentCard, ownCard]) {
    assert.equal(card.bubble, undefined);
    assert.ok(card.visible.height > 0 && card.visible.width > 0);
    if (before) {
      near(card.visible.width, column.width);
      assert.equal(card.initials, undefined);
      continue;
    }
    assert.ok(card.overflow <= 1, 'card overflow ' + card.overflow);
    assert.ok(card.visible.width < column.width);
    if (card === ownCard) {
      assert.equal(card.side, 'own');
      near(card.visible.right, ownBubble.visible.right);
      assert.equal(card.initials, undefined);
      assert.equal(card.content, 'none');
    } else {
      assert.equal(card.side, 'peer');
      near(card.visible.left, peerBubble.visible.left);
      assert.ok(card.initials && card.content !== 'none' && !card.clipped);
      if (card === peerCard) assert.equal(card.initials, peerBubble.initials);
      near(card.faceX, column.left);
      near(card.faceBottom, card.visible.bottom);
      near(card.faceWidth, peerBubble.faceWidth);
      near(card.faceHeight, peerBubble.faceHeight);
      assert.ok(card.faceX + card.faceWidth < card.visible.left);
    }
  }
}

async function check(facts, width, look, scheme) {
  const name = [engine, width, look, scheme].join('-'), phone = width === 390;
  const result = { name, errors: [] };
  report.cases.push(result);
  const { root, ids } = await seed(facts, name);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  context.setDefaultTimeout(6500);
  const page = await context.newPage();
  page.on('pageerror', e => result.errors.push(e.message));
  const press = el => phone ? el.tap() : el.click();
  const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png') });
  try {
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    const stack = page.locator('.reply-stack[data-stack="' + root + '"]');
    const card = id => stack.locator('.message-card[data-id="' + id + '"]');
    await card(ids.ownBubble).locator('.chat-surface').waitFor();
    await card(ids.agentCard).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    result.rest = await stack.evaluate(measure, ids);
    await shot('chat');
    checkLayout(result.rest);
    assert.equal(await card(root).getAttribute('data-chat-card'), null);
    const change = async view => {
      const menu = stack.locator(':scope > .stack-tools [data-tool=menu]');
      if (phone && await menu.evaluate(el => getComputedStyle(el).opacity === '0')) {
        await stack.locator('.stack-who:visible').first().tap();
      }
      await press(menu);
      await press(page.locator('[data-dossier-view="' + view + '"]:visible'));
      await stack.and(page.locator('[data-view="' + view + '"]')).waitFor();
    };
    await change('cards');
    assert.equal(await stack.locator('[data-chat-card],[data-chat-face],[data-chat-bubble],.chat-surface').count(), 0);
    await change('chat');
    await card(ids.peerBubble).locator('.chat-surface').waitFor();
    result.returned = await stack.evaluate(measure, ids);
    checkLayout(result.returned);
    // A touch on the author's own words opens Edit. Use the card's padding
    // to inspect its toolbar without racing that transition.
    const light = async row => {
      await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      if (phone) {
        const position = { x: 8, y: 60 };
        assert.ok(await row.evaluate((el, point) => {
          const rect = el.getBoundingClientRect();
          return document.elementFromPoint(rect.left + el.clientLeft + point.x, rect.top + el.clientTop + point.y) === el;
        }, position), 'tap hits the card padding');
        await row.tap({ position });
      } else await row.hover();
    };
    const own = card(ids.ownCard), peer = card(ids.peerCard);
    await light(own);
    const toolbar = page.locator('.message-bar:visible');
    await toolbar.waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await own.getAttribute('data-card-edit'), null);
    result.tools = await toolbar.boundingBox();
    assert.ok(result.tools && result.tools.x >= -1 && result.tools.x + result.tools.width <= width + 1);
    await shot('tools');
    const writing = async (row, field, phase) => {
      await field.waitFor();
      result[phase] = await row.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const column = el.closest('.stack-replies').getBoundingClientRect();
        return { left: rect.left, right: rect.right, end: column.right, overflow: el.scrollWidth - el.clientWidth };
      });
      await shot(phase);
      const { left, right, end, overflow } = result[phase];
      const start = !before && phase === 'reply' ? result.rest.peerBubble.visible.left : result.rest.column.left;
      assert.ok(Math.abs(left - start) <= 1 && Math.abs(right - end) <= 1 && overflow <= 1, phase);
    };
    await press(toolbar.getByRole('button', { name: 'More for this message' }));
    await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
    const editor = own.locator('.message-edit-field[contenteditable=true]');
    await writing(own, editor, 'edit');
    await press(own.getByRole('button', { name: 'Cancel', exact: true }));
    await editor.waitFor({ state: 'detached' });
    await light(peer);
    await press(peer.locator(':scope > .message-reactions [data-reply-pill]'));
    const reply = peer.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true });
    await writing(peer, reply, 'reply');
    await press(peer.getByRole('button', { name: 'Close reply, keeping the writing' }));
    await reply.waitFor({ state: 'hidden' });
    result.closed = await stack.evaluate(measure, ids);
    checkLayout(result.closed);
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (e) {
    result.error = e.stack;
    await shot('failure').catch(() => {});
    console.error(name, e.message.slice(0, 350));
  } finally { await context.close(); }
}

// A folded photo with an inline reply time can spill out of its card
// without changing the width of the page. Measure the actual children.
async function checkFolds(facts, width) {
  const name = [engine, width, 'folds'].join('-');
  const result = { name, errors: [] };
  report.folds.push(result);
  const { ids } = await seed(facts, name, true);
  // Keep the fixture's real timestamps, but show them at 11 AM or 11 PM.
  // The widest hour must still leave room for the first few letters.
  const east = 11 - new Date().getUTCHours() % 12;
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true,
    isMobile: true, colorScheme: 'light', reducedMotion: 'reduce', timezoneId: east ? 'Etc/GMT-' + east : 'UTC' });
  page.setDefaultTimeout(6500);
  page.on('pageerror', e => result.errors.push(e.message));
  const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
  try {
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    const photo = card(ids.photo), thumb = photo.locator('.folded-thumb');
    await thumb.waitFor();
    await photo.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    for (const key of ['photo', 'text']) {
      result[key] = await card(ids[key]).evaluate(el => {
        const box = selector => el.querySelector('.message-folded ' + selector)?.getBoundingClientRect().toJSON();
        const range = new Range();
        range.selectNodeContents(el.querySelector('.message-folded .folded-words').lastChild);
        return { card: el.getBoundingClientRect().toJSON(), sender: box('.folded-author'), words: box('.folded-words'),
          image: box('.fold-picture'), thumb: box('.folded-thumb'), start: range.getBoundingClientRect().left,
          marker: box('.reply-echo-marker'), time: el.querySelector('.message-folded .reply-echo-marker')?.dataset.words,
          face: el.dataset.chatFace };
      });
      assert.match(result[key].time, /\d\d:\d\d/);
    }
    await page.screenshot({ path: join(out, name + '.png') });
    if (!before) {
      for (const row of [result.photo, result.text]) {
        assert.ok(row.face && row.card.right <= width);
        assert.ok(row.marker.right <= row.words.right, 'inline time fits before the text is clipped');
        assert.ok(row.thumb.width >= 44 && row.thumb.height >= 44);
        for (const part of [row.sender, row.words, row.thumb, ...(row.image ? [row.image] : [])]) {
          assert.ok(part.left >= row.card.left && part.right <= row.card.right && part.width > 0);
          assert.ok(part.top >= row.card.top && part.bottom <= row.card.bottom && part.height > 0);
        }
      }
      assert.ok(result.photo.image.width >= 22 && result.photo.image.height >= 22);
      assert.ok(result.text.words.right - result.text.start >= 30, 'room for “Bri…” after the two-digit hour');
      const [response] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/command'
        && r.request().postDataJSON()?.kind === 'message.thumb'), thumb.tap()]);
      assert.equal(response.request().postDataJSON().target.message_id, ids.photo);
      result.reaction = (await response.json()).status;
      assert.equal(result.reaction, 'committed');
      assert.equal(await photo.getAttribute('data-folded'), 'true');
    }
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (e) {
    result.error = e.stack;
    console.error(name, e.message.slice(0, 350));
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [320, 375, 390]) await checkFolds(facts, width);
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    await check(facts, width, look, scheme);
  }
  const all = [...report.cases, ...report.folds];
  console.log(engine, report.version, all.filter(c => c.passed).length, 'of', all.length, 'passed');
  if (all.some(c => !c.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
