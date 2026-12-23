// Real Core fixture and native pointer/touch gestures. Only the clipboard is
// simulated, for deterministic refusal and to leave the system clipboard alone.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', selected = ''] = process.argv.slice(2);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'toast-tray.mjs', 'copy-words.mjs', 'message-menu.mjs', 'notebook-page.mjs',
  'deck-page.mjs', 'outline-menus.mjs', 'notebook-rail-menu.mjs', 'workspace-links.mjs', 'wiki-links.mjs', 'image-rail-menu.mjs']);
await mkdir(out, { recursive: true });
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const runs = [];
const topic = 'copy-garden', notebook = 'garden-calendar';
const body = '## Quinces\n\nPlant by the south wall.\n\n## Pears\n\nChoose two varieties.';

async function seed(control) {
  const { origin, agent, actor } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'The kitchen garden' }] });
  const post = async (name, words, extras = {}) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'garden-' + name,
      topic_id: topic, source: 'topic', sender: agent, join: true, body: words, addressees: [actor], intent: 'tell',
      divergence_reason: 'Separate garden note.', ...extras });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const root = await post('root', 'Which trees should we plant?');
  await post('reply', 'Leave a path beside the quince.', { reply_to: root, reply_without_quote: 'Garden plan.' });
  for (const [kind, args] of [['stack.name', { name: 'Orchard plan' }],
    ['stack.cover', { nature: 'Decision', stands: 'Choose a sunny position for the fruit trees.', waiting: [] }]]) {
    const receipt = await control({ method: 'stack_act', sender: agent, kind, message_id: root,
      operation_id: 'garden-' + kind, args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const message = await post('message', 'Plant rosemary near the kitchen door.');
  const result = await control({ method: 'agent_page', operation_id: 'garden-page', item_id: notebook,
    title: 'Orchard calendar', topic_id: 't1', body });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return { origin, root, message };
}

function observe(look) {
  localStorage.setItem('theseus-look', look);
  window.writes = [];
  window.results = [];
  const writeText = async text => {
    if (window.deferCopy) await new Promise(resolve => { window.finishCopy = resolve; });
    if (window.refuseCopy) throw new DOMException('Clipboard refused', 'NotAllowedError');
    window.writes.push(text);
  };
  Object.defineProperty(navigator, 'clipboard', { value: { writeText } });
  const pending = new Map();
  new MutationObserver(() => {
    const now = performance.now();
    for (const node of document.querySelectorAll('.toast-tray > .copy-toast')) {
      if (pending.has(node)) continue;
      const result = { start: now, text: node.textContent, tone: node.dataset.tone };
      pending.set(node, result);
      window.results.push(result);
    }
    for (const [node, result] of pending) if (!node.isConnected) {
      result.elapsed = now - result.start;
      pending.delete(node);
    }
  }).observe(document, { subtree: true, childList: true });
}

async function exercise(context, { origin, message, root }, run) {
  const { width, look } = run, phone = width === 390;
  const press = target => phone ? target.tap() : target.click();
  // Close each entry page before the next so the sheet and Deck never
  // compete for the same writer, and WebKit can retire the old document.
  let page;
  const go = async query => {
    await page?.close();
    page = await context.newPage();
    page.on('pageerror', error => run.errors.push(error.stack ?? error.message));
    page.on('requestfailed', request => {
      if (request.url().endsWith('/api/command')) run.errors.push([request.postDataJSON()?.kind, query, request.failure()]);
    });
    await page.goto(origin + '/?' + query);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForLoadState('networkidle');
  };
  const shot = name => page.screenshot({ path: out + '/' + name + '-' + look + '-' + width + '.png' });
  const bounds = el => {
    const { width, height } = el.getBoundingClientRect();
    return { width, height, text: el.textContent, label: el.getAttribute('aria-label') };
  };
  async function copy(name, opener, type, expect, { fail = false, timed = false, frame = false } = {}) {
    run.step = name + ' ' + type;
    if (frame) await page.locator('.copy-toast').first().waitFor({ state: 'hidden' });
    await opener.waitFor();
    const before = await opener.evaluate(bounds);
    assert.ok(before.width && before.height, name);
    assert.equal(before.text, '⋯', name);
    const [index, count] = await page.evaluate(fail => {
      window.refuseCopy = fail;
      return [window.results.length, window.writes.length];
    }, fail);
    await press(opener);
    const menu = page.locator('[role=menu]:visible');
    await press(menu.getByRole('menuitem', { name: new RegExp('^Copy ' + type + '$', 'i') }));
    await page.waitForFunction(index => window.results.length > index, index);
    const toast = page.locator('.toast-tray > .copy-toast').last();
    await toast.waitFor();
    const actual = await toast.evaluate(async el => {
      // Tray placement runs on the next animation frame, including after layout changes.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const stacked = el.closest('#reader[data-layout=stacked]');
      const composerGap = stacked ? stacked.querySelector('#reader-composer').getBoundingClientRect().top -
        el.parentElement.getBoundingClientRect().bottom : null;
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent)';
      el.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      const box = el.getBoundingClientRect();
      return { composerGap, text: el.textContent, tone: el.dataset.tone, dot: getComputedStyle(el, '::before').backgroundColor,
        accent, buttons: el.querySelectorAll('button').length, role: el.firstElementChild.getAttribute('role'),
        host: el.parentElement.parentElement.id || el.parentElement.parentElement.tagName,
        visible: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth &&
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
        writes: window.writes.slice() };
    });
    const after = await opener.evaluate(bounds);
    run.checks.push({ name, type, before, after, actual });
    assert.deepEqual(after, before, name);
    assert.equal(actual.text, fail ? 'Could not copy' : type === 'link' ? 'Link copied' : type === 'selected cards' ? 'Cards copied' : 'Text copied');
    assert.equal(actual.tone, fail ? 'trouble' : 'done');
    assert.equal(actual.dot, fail ? 'rgb(230, 182, 85)' : actual.accent);
    if (name.startsWith('reader-') && name !== 'reader-wide')
      assert.ok(actual.composerGap >= 7.5, 'Tray must clear stacked Reader composer by 8 px, got ' + actual.composerGap);
    assert.equal(actual.buttons, 0);
    assert.equal(actual.role, 'status');
    assert.equal(actual.visible, true, name);
    assert.equal(actual.host, name.startsWith('reader') ? 'reader' : name.startsWith('notebook') && phone ? 'notebook-sheet-dialog' : 'BODY');
    assert.equal(actual.writes.length, count + (fail ? 0 : 1));
    if (!fail) assert.ok(actual.writes.at(-1).includes(expect), JSON.stringify(actual.writes));
    if (frame) await shot(name);
    if (timed) {
      await page.waitForFunction(i => !!window.results[i].elapsed, index);
      const elapsed = await page.evaluate(i => window.results[i].elapsed, index);
      run.checks.at(-1).elapsed = elapsed;
      assert.ok(elapsed >= 1950 && elapsed < 3000, name + ' ' + elapsed);
    }
  }
  await context.addInitScript(observe, look);
  const home = 'topic=' + topic;
  await go(home);
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  run.served = await verifyPencilBuild(page, build);
  const topicMenu = page.locator('#topic-menu');
  await copy('topic', topicMenu, 'link', home, { timed: true, frame: true });
  await copy('topic', topicMenu, 'link', home);
  const card = id => page.locator('#messages .message-card[data-id="' + id + '"]').first();
  const light = async id => phone ? card(id).tap({ position: { x: 5, y: 26 } }) : card(id).hover();
  const bar = page.locator('.message-bar [data-act=more]');
  for (const type of ['link', 'text']) {
    await light(message);
    await copy('message', bar, type, type === 'link' ? message : 'Plant rosemary', { frame: type === 'text' });
  }
  const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const dossierMenu = stack.locator('.stack-tools [data-tool=menu]').first();
  for (const type of ['text', 'link']) {
    if (phone) {
      // Focus the card so its dossier tools stay visible during the touch press.
      await card(root).focus();
      await card(root).and(page.locator('.lit')).waitFor();
      await dossierMenu.scrollIntoViewIfNeeded();
    } else await stack.hover();
    await copy('dossier', dossierMenu, type, type === 'link' ? root : 'Choose a sunny position', { frame: type === 'link' });
  }

  if (!phone) {
    await card(message).locator(':scope > .message-author').hover();
    await press(card(message).getByRole('button', { name: 'Pop out message', exact: true }));
    const floating = page.locator('[data-window-message="' + message + '"]');
    await copy('window', floating.locator('.message-window-more').first(), 'link', message, { frame: true });
    await press(floating.locator('.message-window-close'));
  }
  await go(home + '&message=' + message);
  const reader = page.locator('#reader[open]'), more = page.locator('#reader-menu');
  await more.waitFor();
  for (const shape of phone ? ['stacked'] : ['wide', 'stacked']) {
    if (!phone && (await reader.getAttribute('data-layout')) !== shape) {
      await press(more);
      await press(reader.locator('[role=menu]').getByText(new RegExp('^' + shape + '$', 'i')));
    }
    await page.locator('#reader[data-layout=' + shape + ']').waitFor();
    await copy('reader-' + shape, more, 'link', message, { frame: true });
    await copy('reader-' + shape, more, 'text', 'Plant rosemary');
  }
  await copy('reader-refused', more, 'text', '', { fail: true, frame: true, timed: true });

  const recovery = reader.locator('#reader-notice');
  await copy('reader-link-refused', more, 'link', '', { fail: true, frame: true });
  await recovery.waitFor();
  assert.ok((await recovery.innerText()).includes(message));
  assert.equal(await page.locator('#app-status').isVisible(), false);
  await copy('reader-link-retry', more, 'link', message);
  assert.equal(await recovery.isVisible(), false);

  // A late refusal must not move to the background page on Reader close.
  await page.locator('.copy-toast').first().waitFor({ state: 'hidden' });
  run.step = 'Reader closed before a refused clipboard write';
  const count = await page.evaluate(() => {
    window.refuseCopy = window.deferCopy = true;
    return window.results.length;
  });
  await press(more);
  await press(reader.getByRole('menuitem', { name: /^Copy link$/i }));
  await page.waitForFunction(() => Boolean(window.finishCopy));
  await press(reader.locator('#reader-close'));
  await reader.waitFor({ state: 'hidden' });
  const afterClose = await page.evaluate(async () => {
    window.finishCopy();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return window.results.length;
  });
  assert.equal(afterClose, count);
  assert.equal(await page.locator('#app-status').isVisible(), false);

  await go('topic=t1&page=' + notebook);
  const sheet = page.locator('.notebook-sheet');
  const pageMenu = sheet.locator('.notebook-menu');
  await pageMenu.waitFor();
  await copy('notebook', pageMenu, 'link', notebook, { frame: true });
  await copy('notebook', pageMenu, 'text', 'Quinces');
  const row = sheet.locator('.deck-card').first();
  if (!await row.isVisible()) {
    await press(pageMenu);
    await press(page.locator('[data-notebook-action=cards]'));
  }
  await row.waitFor();
  if (!phone) await row.hover();
  const quick = row.locator('.notebook-card-copy');
  await page.locator('.copy-toast').first().waitFor({ state: 'hidden' });
  await press(quick);
  await page.waitForFunction(() => window.writes.at(-1)?.startsWith('Quinces\n\nPlant'));
  await page.locator('.copy-toast').last().filter({ hasText: 'Text copied' }).waitFor();
  await shot('notebook-card');
  for (const type of ['text', 'link']) {
    if (!phone) await row.hover();
    await copy('notebook-menu', row.locator('.deck-menu'), type, type === 'link' ? 'card=' : 'Quinces', { frame: type === 'text' });
  }

  await go('cards=' + notebook + '&view=cards');
  const first = page.locator('#deck-page .deck-card').first();
  await first.waitFor();
  for (const type of ['text', 'link']) {
    if (!phone) await first.hover();
    await copy('deck', first.locator('.deck-menu'), type, type === 'link' ? 'card=' : 'Quinces', { frame: type === 'text' });
  }
  const picked = page.locator('#deck-page .deck-card[aria-current=true]');
  await picked.focus();
  await page.keyboard.press((await picked.getAttribute('data-index')) === '0' ? 'Shift+ArrowDown' : 'Shift+ArrowUp');
  await page.locator('#deck-page .deck-card.deck-selected').nth(1).waitFor();
  await copy('cards', page.locator('#deck-page .notebook-menu'), 'selected cards', '## Pears', { frame: true });
  await go('workspace=w1');
  const outcome = page.locator('#outcome-menu');
  await outcome.waitFor();
  await copy('outcome', outcome, 'link', 'workspace=w1', { frame: true });
  await copy('outcome-refused', outcome, 'link', '', { fail: true, timed: true, frame: true });
  assert.deepEqual(run.errors, []);
}
try {
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors',
    '--teardown-observations', out + '/teardown.jsonl']);
  const fixture = fixtureControl(child);
  try {
    const data = await seed(fixture.control);
    for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
      if (selected && selected !== width + '-' + look) continue;
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
        colorScheme: look === 'black' ? 'dark' : 'light', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
      const run = { width, look, checks: [], errors: [] };
      runs.push(run);
      context.setDefaultTimeout(6000);
      try {
        await exercise(context, data, run);
        console.log('PASS', engine, width, look, run.checks.length);
      } catch (error) {
        await context.pages().at(-1)?.screenshot({ path: out + '/failure.png' })
          .catch(capture => console.error('Could not capture the failing page', capture.message));
        console.error(run.step, run.errors, run.checks.at(-1));
        throw error;
      } finally { await context.close(); }
    }
    assert.ok(runs.length, 'A browser case matched ' + selected);
  } finally {
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    assert.equal(fixture.errors(), '');
  }
} finally {
  await browser.close();
  await writeFile(out + '/results.json', JSON.stringify({ engine, runs }, null, 2));
}
