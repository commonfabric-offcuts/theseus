import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['inline-composer.mjs', 'sheet-dossier.mjs', 'sheet-dossier-reply.mjs', 'sheet-dense.css', 'reactions.mjs']);
const output = process.argv[2];
const png = await readFile(new URL('fixtures/media/one.png', import.meta.url));
const question = 'Could you check the weather station notes?';
const passage = 'weather station notes';
const paragraphs = ['The north station reported clear skies.', 'The afternoon summary is ready.'];
const long = Array.from({ length: 22 }, (_, i) => 'Station reading number ' + (i + 1) + ' was recorded.');
const regression = process.env.AIM_PENCIL_DOSSIER_REGRESSION;

function geometry(node) {
  const card = node.closest('article').getBoundingClientRect();
  const scroll = node.closest('[data-dossier-scroll]').getBoundingClientRect();
  return { top: card.top - scroll.top, bottom: card.bottom - scroll.bottom, height: card.height,
    viewport: scroll.height };
}

async function verify(page, facts, key, scenario) {
  page.setDefaultTimeout(10000);
  const fromTopic = scenario === 'thumbs-topic';
  await page.goto(facts.origin + (fromTopic ? '/?topic=t1' : '/?workspace=w1'));
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const destination = Promise.withResolvers();
  if (scenario === 'open') await page.route('**/api/view', async route => {
    if (route.request().postDataJSON()?.name === 'reply_destination') await destination.promise;
    await route.continue();
  });
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  const field = sheet.locator('#inline-writing-body');
  await field.fill(question);
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/command') &&
    reply.request().postDataJSON()?.kind === 'message.post');
  await field.press('Meta+Enter');
  const post = await (await response).json();
  assert.equal(post.status, 'committed');
  const root = post.result.message_id;
  const scroll = sheet.getByRole('region', { name: 'Dossier messages' });
  await scroll.getByText(question, { exact: true }).waitFor();
  const composer = sheet.getByRole('region', { name: 'Posted dossier' });
  const replyField = composer.getByRole('textbox', { name: 'Reply', exact: true });
  const target = composer.locator('#inline-dossier-reply-target');
  const open = sheet.getByRole('link', { name: 'Open in Conversation', exact: true });
  const sendReply = composer.getByRole('button', { name: 'Send reply', exact: true });
  let rightEdge;
  if (scenario === 'open') {
    try {
      await open.waitFor();
      assert.equal(await open.evaluate(node => node.closest('form')?.className), 'sheet-dossier-reply');
      assert.equal(await sendReply.isVisible(), false);
      assert.equal(await sheet.getByText('Sent', { exact: true }).isVisible(), true);
      assert.equal(await sheet.getByRole('button', { name: 'New question', exact: true }).isVisible(), true);
      rightEdge = await open.evaluate(node => node.getBoundingClientRect().right);
      if (output) await page.screenshot({ path: output + '/' + key + '-unavailable.png', animations: 'disabled' });
    } finally { destination.resolve(); }
  }
  await replyField.waitFor();
  await target.filter({ hasText: question }).waitFor();
  assert.equal(await composer.getByRole('button', { name: 'Reply', exact: true }).count(), 0);
  const waitForReplyFocus = () => page.waitForFunction(() => {
    const field = document.querySelector('.sheet-dossier-reply textarea');
    return field && field === document.activeElement && !field.readOnly && field.value === '';
  });
  await waitForReplyFocus();

  if (scenario === 'open') {
    const width = page.viewportSize().width;
    const plus = composer.getByRole('button', { name: 'Add to this message', exact: true });
    const add = await plus.boundingBox();
    assert.ok(add && add.height >= 44 && add.width >= 44, 'Add image keeps its full touch target');
    for (const control of [plus, open, sendReply]) {
      assert.ok(await control.evaluate(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), `${await control.getAttribute('aria-label') ?? await control.innerText()} receives a tap at ${width} px`);
    }
    const box = await open.boundingBox(), send = await sendReply.boundingBox();
    assert.ok(box && send && box.height >= 44 && box.height === send.height && box.y === send.y);
    assert.ok(add.x >= 0 && add.x + add.width < box.x && box.x + box.width < send.x && send.x + send.width <= width);
    assert.ok(Math.abs(send.x + send.width - rightEdge) <= 1, 'the single link stays aligned with the right edge');
    const link = new URL(await open.getAttribute('href'), facts.origin);
    assert.equal(link.searchParams.get('topic'), facts.topic);
    assert.equal(link.searchParams.get('message'), root);
    assert.equal(link.searchParams.get('land'), 'dossier');
    if (output) await page.screenshot({ path: output + '/' + key + '-writable.png', animations: 'disabled' });
    if (width === 320) {
      await page.touchscreen.tap(add.x + add.width / 2, add.y + add.height / 2);
      const panel = composer.getByRole('dialog', { name: 'Add to this message', exact: true });
      await panel.getByRole('button', { name: 'Add image', exact: true }).waitFor();
      if (output) await page.screenshot({ path: output + '/' + key + '-image-panel.png', animations: 'disabled' });
      await panel.getByRole('button', { name: 'Close', exact: true }).tap();
      const reply = 'I can confirm the readings.';
      await replyField.fill(reply);
      await sendReply.tap();
      await scroll.getByText(reply, { exact: true }).waitFor();
    }
    const navigating = page.waitForURL(url => url.searchParams.get('topic') === facts.topic);
    if (width === 320) await open.tap();
    else {
      await open.focus();
      await page.keyboard.press('Enter');
    }
    await navigating;
    return;
  }

  async function reply(name, body) {
    const result = await control({ method: 'agent_message', operation_id: key + '-' + name, topic_id: facts.topic,
      whole_topic: true, body, post_args: { reply_to: root, part: true, addressees: [facts.actor], intent: 'tell',
        reply_passage: { source: { kind: 'message', id: root, revision: 1 },
          start: question.indexOf(passage), end: question.indexOf(passage) + passage.length } } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  }

  async function separate(name, body) {
    const result = await control({ method: 'agent_message', operation_id: key + '-' + name, topic_id: facts.topic,
      sender: 'person', whole_topic: true, body, post_args: {} });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  }

  if (scenario === 'thumbs' || fromTopic) {
    const words = 'The coordinator confirmed the readings.';
    const id = await reply('thumb-source', words);
    const card = scroll.locator('article').filter({ hasText: words });
    const chip = card.locator('button[data-react=thumb]');
    const phone = page.viewportSize().width <= 390;
    await card.waitFor();
    assert.equal(await scroll.locator('article').filter({ hasText: question }).locator('[data-thumb-chip]').count(), 0);
    if (!phone) {
      await sheet.getByRole('tab', { name: 'Conversation', exact: true }).hover();
      await chip.waitFor({ state: 'attached' });
      assert.equal(await chip.evaluate(node => getComputedStyle(node).opacity), '0');
      const restingHeight = (await card.boundingBox()).height;
      await card.hover();
      assert.ok(await chip.evaluate(node => Number(getComputedStyle(node).opacity) > 0));
      assert.equal((await card.boundingBox()).height, restingHeight, 'revealing the invite does not resize its card');
      await sheet.getByRole('tab', { name: 'Conversation', exact: true }).hover();
      await card.focus();
      await page.keyboard.press(key.startsWith('webkit-') ? 'Alt+Tab' : 'Tab');
      assert.equal(await chip.evaluate(node => node === document.activeElement), true);
    }
    await chip.waitFor();
    assert.ok(await chip.evaluate(node => node.classList.contains('reaction-first') &&
      getComputedStyle(node).borderTopStyle === 'dotted' &&
      getComputedStyle(node.firstElementChild).filter.includes('grayscale(1)')));
    if (phone) assert.ok((await chip.boundingBox()).height >= 44);
    if (output) await page.screenshot({ path: output + '/' + key + '-thumb-invite.png', animations: 'disabled' });
    const press = async expected => {
      const request = page.waitForRequest(req => req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'message.thumb');
      if (phone) await chip.tap();
      else await chip.press('Enter');
      const sent = (await request).postDataJSON();
      assert.deepEqual(sent.target, { message_id: id });
      assert.equal(sent.args.thumbed, expected);
      await card.locator(`[data-react=thumb][aria-pressed=${JSON.stringify(String(expected))}]:not([aria-busy])`).waitFor();
    };
    await press(true);
    assert.equal(await chip.locator('.reaction-number').textContent(), '1');
    assert.match(await chip.getAttribute('aria-label'), /Thumbs-up: you/);

    const external = async (suffix, thumbed) => {
      const result = await control({ method: 'agent_thumb', sender: 'fixture-other-person', operation_id: key + '-' + suffix,
        message_id: id, thumbed });
      assert.equal(result.status, 'committed', JSON.stringify(result));
    };
    await external('their-thumb', true);
    await chip.locator('.reaction-number').getByText('2', { exact: true }).waitFor();
    assert.match(await chip.getAttribute('title'), /fixture-other-person/);
    assert.equal(await chip.getAttribute('title'), await chip.getAttribute('aria-label'));
    if (!phone) assert.equal(await chip.evaluate(node => node === document.activeElement), true);
    if (output) await page.screenshot({ path: output + '/' + key + '-thumb-count.png', animations: 'disabled' });

    if (phone && key.startsWith('chromium-')) {
      assert.equal(await chip.evaluate(node => Boolean(node.closest('#messages'))), fromTopic);
      await chip.scrollIntoViewIfNeeded();
      const { x, y, width, height } = await chip.boundingBox();
      const point = { x: x + width / 2, y: y + height / 2 };
      const touch = await page.context().newCDPSession(page);
      const readReactions = () => facts.api.view('reactions', { message_id: id });
      const before = await readReactions();
      const writes = [];
      const track = req => { if (req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'message.thumb') writes.push(req); };
      const names = sheet.locator('.reaction-names-popover');
      page.on('request', track);
      try {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        try {
          await names.waitFor({ timeout: 2500 });
          assert.match(await names.innerText(), /Thumbs-up:.*you/);
          assert.match(await names.innerText(), /fixture-other-person/);
          if (output) await page.screenshot({ path: output + '/' + key + '-thumb-hold.png', animations: 'disabled' });
        } finally {
          await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.deepEqual((await readReactions()).reactions, before.reactions);
        assert.equal(writes.length, 0, 'a hold and release sends no thumbs-up command');
        assert.equal(await chip.getAttribute('aria-pressed'), 'true');
      } finally {
        page.off('request', track);
        await touch.detach();
      }
    }

    await press(false);
    await sheet.locator('.reaction-names-popover').waitFor({ state: 'detached' });
    assert.equal(await chip.locator('.reaction-number').textContent(), '1');
    assert.match(await chip.getAttribute('title'), /^Thumbs-up: fixture-other-person\./);
    await external('their-unthumb', false);
    await card.locator('button.reaction-first').waitFor({ state: 'attached' });
    if (key.startsWith('chromium-1280-')) {
      for (let n = 1; n <= 14; n++) await reply('thumb-later-' + n, 'Later station report ' + n);
      await scroll.getByText('Later station report 14', { exact: true }).waitFor();
      const latest = await facts.api.view('topic_messages', { topic_id: facts.topic, dossier_id: root, limit: 12 });
      assert.ok(!latest.items.some(item => item.id === id), 'the target is outside the newest page');
      if (!await card.count()) await composer.getByRole('button', { name: 'Earlier replies', exact: true }).click();
      await card.scrollIntoViewIfNeeded();
      const earlierCard = await card.elementHandle();
      await external('earlier-thumb', true);
      await chip.locator('.reaction-number').getByText('1', { exact: true }).waitFor();
      assert.equal(await card.evaluate((node, earlier) => node === earlier, earlierCard), true);
    }
    return;
  }

  if (scenario === 'focus') {
    const dots = scroll.getByRole('img', { name: 'Waiting for a reply', exact: true });
    const rootCard = scroll.locator('article').filter({ hasText: question });
    await rootCard.getByRole('img', { name: 'Waiting for a reply', exact: true }).waitFor();
    assert.equal(await dots.count(), 1);
    assert.equal(await dots.locator('span').count(), 3);
    const animation = await dots.locator('span').first().evaluate(dot => getComputedStyle(dot).animationName);
    assert.equal(animation, key.includes('-390-') ? 'none' : 'item-waiting');
    if (output) await page.screenshot({ path: output + '/' + key + '-waiting.png', animations: 'disabled' });

    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'New message', exact: true }).click();
    await sheet.getByRole('tab', { name: 'Conversation', exact: true }).waitFor();
    await waitForReplyFocus();

    const later = 'The morning readings are ready for review.';
    await replyField.fill(later);
    await composer.getByRole('button', { name: 'Send reply', exact: true }).click();
    await composer.getByText('Reply sent', { exact: true }).waitFor();
    await waitForReplyFocus();
    await scroll.locator('article').filter({ hasText: later }).getByRole('img', { name: 'Waiting for a reply', exact: true }).waitFor();
    assert.equal(await dots.count(), 1);

    const words = 'I’ll check the readings this morning.';
    await reply('focus-arrival', words);
    await scroll.getByText(words, { exact: true }).waitFor();
    await dots.waitFor({ state: 'detached' });
    await waitForReplyFocus();
    return;
  }

  if (scenario === 'retry') {
    let failures = 0;
    await page.route('**/api/view', route => {
      const request = route.request().postDataJSON();
      if (request.name !== 'reply_destination' || request.args.topic_id !== facts.topic || failures)
        return route.continue();
      failures++;
      return route.fulfill({ json: { instance_id: facts.instance_id,
        error: { code: 'TEMPORARY_READ', message: 'The fixture refused this destination read once.' } } });
    });
    const newest = 'This reply will be available on the next read.';
    const failure = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.name === 'reply_destination');
    await reply('newest', newest);
    await (await failure).finished();
    assert.equal(failures, 1);
    await separate('commit', 'An unrelated Conversation update triggers the next dossier read.');
    await target.filter({ hasText: newest }).waitFor();
    assert.equal(await replyField.inputValue(), '');
    return;
  }

  if (scenario === 'split') {
    await reply('older', 'An older reply stays in the original dossier.');
    const words = 'This older branch will be split away.';
    const branch = await separate('branch', [words, ...long].join('\n\n'));
    const place = async (suffix, into) => {
      const result = await control({ method: 'stack_act', kind: 'stack.join', sender: facts.actor,
        operation_id: key + '-' + suffix, message_id: branch, args: { into } });
      assert.equal(result.status, 'committed', JSON.stringify(result));
    };
    await place('join', root);
    for (let n = 1; n <= 12; n++) await reply('fill-' + n, 'Before the split ' + n);
    await scroll.getByText('Before the split 12', { exact: true }).waitFor();
    const branchWords = scroll.getByText(words, { exact: true });
    if (!await branchWords.count()) await composer.getByRole('button', { name: 'Earlier replies', exact: true }).click();
    await branchWords.waitFor();
    await branchWords.evaluate(node => {
      const scroll = node.closest('[data-dossier-scroll]');
      scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    });
    const batch = Promise.withResolvers();
    const hold = async route => {
      const request = route.request().postDataJSON();
      if (request.name === 'topic_messages' && request.args.dossier_id === root) await batch.promise;
      return route.continue();
    };
    await page.route('**/api/view', hold);
    const arrival = 'A new reply in the original dossier.';
    try {
      await place('split', null);
      await reply('split-arrival', arrival);
    } finally {
      batch.resolve();
      await page.unroute('**/api/view', hold);
    }
    await scroll.getByText(arrival, { exact: true }).waitFor();
    await branchWords.waitFor({ state: 'detached' });
    const { items } = await facts.api.view('stack_positions', { topic_id: facts.topic, message_ids: [branch] });
    assert.equal(items[0].stack_position.root_id, branch);
    return;
  }

  const cue = sheet.getByRole('button', { name: 'New below', exact: true });
  const atBottom = () => scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await reply('initial', ['Initial details start here.', ...long].join('\n\n'));
  await scroll.getByText(long.at(-1), { exact: true }).waitFor();
  await atBottom();
  await reply('two-paragraphs', paragraphs.join('\n\n'));
  const short = scroll.getByText(paragraphs[1], { exact: true });
  await short.waitFor();
  const visible = await short.evaluate(geometry);
  assert.ok(visible.top >= -2 && visible.bottom <= 2, JSON.stringify(visible));
  assert.equal(await cue.isVisible(), false);

  await atBottom();
  await reply('tall', ['Long report starts here.', ...long].join('\n\n'));
  const tall = scroll.getByText('Long report starts here.', { exact: true });
  await tall.waitFor();
  const start = await tall.evaluate(geometry);
  assert.ok(Math.abs(start.top) <= 2 && start.height > start.viewport, JSON.stringify(start));

  await scroll.evaluate(node => { node.scrollTop = 60; });
  const top = await scroll.evaluate(node => node.scrollTop);
  await reply('cue', 'The report has been filed.');
  await cue.waitFor();
  assert.ok(Math.abs(await scroll.evaluate(node => node.scrollTop) - top) <= 2, 'live arrival preserves the scroll position');
  await cue.click();
  const last = await scroll.getByText('The report has been filed.', { exact: true }).evaluate(geometry);
  assert.ok(last.top >= -2 && last.bottom <= 2, JSON.stringify(last));
  assert.equal(await cue.isVisible(), false);

  for (let n = 1; n <= 7; n++) await reply('filler-' + n, 'Follow-up number ' + n);
  await scroll.getByText('Follow-up number 7', { exact: true }).waitFor();
  const initial = scroll.getByText('Initial details start here.', { exact: true });
  await initial.evaluate(node => {
    const scroll = node.closest('[data-dossier-scroll]');
    scroll.scrollTop += node.closest('article').getBoundingClientRect().top - scroll.getBoundingClientRect().top + 32;
  });
  const position = await initial.evaluate(geometry);
  const boundary = 'The newest note crossed the page boundary.';
  const parent = await reply('boundary', boundary);
  await cue.waitFor();
  assert.ok(Math.abs((await initial.evaluate(geometry)).top - position.top) <= 2, 'the visible card survives a page rollover');
  await target.filter({ hasText: boundary }).waitFor();
  if (output) await page.screenshot({ path: output + '/' + key + '-new-below.png', animations: 'disabled' });
  await cue.click();

  const plus = composer.getByRole('button', { name: 'Add to this message', exact: true });
  const send = composer.getByRole('button', { name: 'Send reply', exact: true });
  const size = await plus.boundingBox();
  assert.ok(size.width >= 44 && size.height >= 44, 'the plus is at least 44px square');
  await plus.click();
  if (output) await page.screenshot({ path: output + '/' + key + '-plus.png', animations: 'disabled' });
  const fileChooser = page.waitForEvent('filechooser');
  await composer.getByRole('button', { name: 'Add image', exact: true }).click();
  await (await fileChooser).setFiles({ name: 'chosen.png', mimeType: 'image/png', buffer: png });
  await composer.getByRole('button', { name: 'chosen.png · Ready', exact: true }).waitFor();
  const newer = 'A newer note arrived during image selection.';
  await reply('image-pin', newer);
  await scroll.getByText(newer, { exact: true }).waitFor();
  assert.match(await target.innerText(), /crossed the page boundary/);
  assert.equal(await replyField.inputValue(), '');

  async function transfer(type, name) {
    const handled = await replyField.evaluate((field, { type, name, bytes }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(bytes), char => char.charCodeAt(0))], name, { type: 'image/png' }));
      const event = type === 'paste'
        ? new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: dt })
        : new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
      return !field.dispatchEvent(event);
    }, { type, name, bytes: png.toString('base64') });
    assert.equal(handled, true);
    await composer.getByRole('button', { name: name + ' · Ready', exact: true }).waitFor();
  }
  await transfer('paste', 'pasted.png');
  await transfer('drop', 'dropped.png');
  await composer.getByRole('button', { name: 'Remove chosen.png', exact: true }).click();
  await composer.getByRole('button', { name: 'chosen.png · Ready', exact: true }).waitFor({ state: 'detached' });
  if (output) await page.screenshot({ path: output + '/' + key + '-images.png', animations: 'disabled' });
  const published = page.waitForResponse(result => result.url().endsWith('/api/command') &&
    result.request().postDataJSON()?.kind === 'message.send');
  await send.click();
  const receipt = await (await published).json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  const message = await facts.api.view('source', { kind: 'message', id: receipt.result.message_id });
  assert.equal(message.reply_to, parent);
  assert.equal(message.body, '');
  assert.deepEqual(message.attachments.map(item => item.name).sort(), ['dropped.png', 'pasted.png']);
  await composer.getByText('Reply sent', { exact: true }).waitFor();
  assert.equal(await replyField.evaluate(field => field === document.activeElement), true);
  assert.equal(await replyField.inputValue(), '');
}

try {
  if (output) await mkdir(output, { recursive: true });
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, version, args) => api.command({ v: 1,
    instance_id: facts.instance_id, operation_id, kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, workspace_revision: version } });
  const member = await command('workspace.member_set', '169-member', workspace.version,
    { actor_id: facts.agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '169-coordinator', member.result.version,
    { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  const other = await command('workspace.member_set', '203-other-person', coordinator.result.version,
    { actor_id: 'fixture-other-person', present: true });
  assert.equal(other.status, 'committed');
  facts.topic = workspace.conversation_id;
  facts.api = api;
  for (const [name, engine, executablePath] of [
    ['webkit', webkit, process.env.AIM_WEBKIT], ['chromium', chromium, process.env.AIM_CHROME],
  ]) {
    const browser = await engine.launch({ executablePath });
    try {
      for (const width of [320, 390, 1280]) {
        const phone = width <= 390;
        const theme = (name === 'webkit') === phone ? 'light' : 'dark';
        const scenarios = width === 320 ? ['open'] : ['open', 'thumbs', 'focus', 'normal', 'retry', 'split'];
        if (width === 390 && name === 'chromium') scenarios.push('thumbs-topic');
        for (const scenario of scenarios.filter(scenario => !regression || scenario === regression ||
          regression === 'thumbs' && scenario === 'thumbs-topic')) {
          const colorScheme = scenario === 'thumbs-topic' ? 'light' : theme;
          const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: phone,
            colorScheme, reducedMotion: scenario === 'focus' && width === 1280 ? 'no-preference' : 'reduce' });
          const key = name + '-' + width + '-' + colorScheme + (scenario === 'normal' ? '' : '-' + scenario);
          try { await verify(await context.newPage(), facts, key, scenario); }
          finally { await context.close(); }
          console.log(name + ' ' + width + ' ' + scenario + ' passed');
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
