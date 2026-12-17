import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, mode] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser, page;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'wheel-725';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop reading' }] });
  const commit = async request => {
    const receipt = await control({ sender: agent, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (key, data) => commit({ method: 'agent_message', operation_id: '725-' + key, topic_id: topic,
    source: 'topic', addressees: [actor], intent: 'tell', ...data });
  const { message_id: root } = await post('cover', { join: true, member: true,
    divergence_reason: 'Separate native scrolling fixture.', body: 'Window scrolling workshop.' });
  await commit({ method: 'stack_act', kind: 'stack.cover', message_id: root, operation_id: '725-cover-act',
    args: { nature: 'Tracking', stands: 'Workshop record.' } });
  const lines = Array.from({ length: 32 }, (_, n) => `Workshop line ${n + 1}. The shelves hold samples.`).join('\n\n');
  const { message_id: imageMessage } = await post('image', { body: 'Scroll test illustration.\n\n' + lines,
    divergence_reason: 'Separate illustration.', attachments: [{ name: 'Workshop.png', png: [1600, 1100] }] });
  const { message_id: short } = await post('short', { body: 'A short note for the workshop.',
    divergence_reason: 'Separate short note.' });
  // Keep both test messages in the Feed instead of grouping them under Notices.
  for (const id of [imageMessage, short]) await post('reply-to-' + id, { reply_to: id,
    reply_without_quote: 'Keep this example in a dossier.', body: 'On the shelf.' });
  for (let n = 0; n < 10; n++) await post('reply-' + n, { reply_to: root, reply_without_quote: 'Workshop record.',
    body: `Workshop detail ${n + 1}.\n\n` + lines.slice(0, 280) });

  let notebook;
  if (mode === '--notebook') {
    [notebook] = (await control({ method: 'seed', topic_id: topic, memory_items: 1 })).item_ids;
    await commit({ method: 'memory_revise', operation_id: '725-notebook', item_id: notebook, expected_revision: 1,
      title: 'Workshop Notebook', body: Array.from({ length: 20 }, (_, n) => `## Note ${n + 1}\n\nKeep this sample.`).join('\n\n') });
  }
  await control({ method: 'navigation_topics', topics: Array.from({ length: 48 }, (_, n) => ({
    id: 'wheel-725-rail-' + n, title: 'Pencil rail topic ' + n,
  })) });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const look of ['paper', 'bookends']) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 810 }, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark',
    });
    if (look === 'paper') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    const runtime = [], actions = [];
    page.on('pageerror', error => runtime.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command') && request.method() === 'POST') actions.push(request.postDataJSON().kind);
    });
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(() => document.scrollingElement.scrollHeight > innerHeight + 500);
    const top = () => page.evaluate(() => scrollY);
    const settled = () => page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }));
    const point = async (target, x = .5, y = .5) => {
      const box = await target.boundingBox();
      assert.ok(box, 'wheel target is visible');
      await page.mouse.move(box.x + box.width * x, Math.min(806, box.y + box.height * y));
    };
    const wheel = async (target, dx, dy, name, x, y, waitForScroll) => {
      await point(target, x, y);
      const before = await top();
      const writes = actions.length;
      await page.mouse.wheel(dx, dy);
      await settled();
      await waitForScroll?.();
      const after = await top();
      reports.push({ look, name, dx, dy, before, after });
      assert.equal(after, before, name);
      assert.deepEqual(actions.slice(writes).filter(kind => /fold|aside|trash|archive/.test(kind)), [], name);
    };
    const image = page.locator('.image-window');
    const imageBody = image.locator('.floating-window-body');
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.locator('.knowledge-resources [data-rail-image] img').first().click();
    await page.getByRole('tab', { name: 'Feed', exact: true }).press('Enter');
    await imageBody.locator('img').waitFor();
    await page.evaluate(() => scrollTo(0, 140));
    await settled();
    await wheel(imageBody, 0, 230, 'Fit image contains a vertical wheel');
    await wheel(imageBody, -130, 0, 'Fit image contains a sideways swipe');
    await wheel(image.locator('.floating-window-header'), 0, 230, 'image header contains a wheel');
    await wheel(image.locator('.floating-window-footer'), 45, -220, 'image footer contains a diagonal');
    await image.getByRole('button', { name: 'Screen size' }).click();
    const transform = () => imageBody.locator('img').evaluate(el => el.style.transform);
    const before = await transform();
    await wheel(imageBody, 140, 170, '100 percent image pans');
    assert.notEqual(await transform(), before);
    await wheel(imageBody, 3000, 3000, 'image pans to its bottom right');
    const edge = await transform();
    await wheel(imageBody, 140, 170, 'image at its edge stays put');
    assert.equal(await transform(), edge);

    await image.getByRole('link', { name: 'Open message ›' }).click();
    const reader = page.locator('#reader[open]');
    const reading = reader.locator('#source-body');
    await reading.waitFor();
    assert.ok(await reading.evaluate(el => el.scrollHeight - el.clientHeight > 500));
    await reading.evaluate(el => { el.scrollTop = 0; });
    await wheel(reading, 0, 170, 'Reader text scrolls locally');
    assert.ok(await reading.evaluate(el => el.scrollTop > 0));
    await wheel(reading, 170, 0, 'Reader left swipe leaves the feed still');
    await reader.waitFor();
    await reading.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await wheel(reading, 80, 250, 'Reader at the bottom contains a diagonal');
    await reading.evaluate(el => { el.scrollTop = 0; });
    await wheel(reading, 0, -250, 'Reader at the top contains a wheel');
    await wheel(reader.locator('.reader-header'), 0, 220, 'Reader header contains a wheel');
    const readerFold = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/command')) return false;
      const request = response.request().postDataJSON();
      return request.kind === 'message.fold' && request.target.message_id === imageMessage;
    });
    await point(reading);
    await page.mouse.wheel(-650, 0);
    assert.equal((await (await readerFold).json()).status, 'committed');
    await reader.waitFor({ state: 'hidden' });
    reports.push({ look, name: 'Reader right swipe folds its own message', id: imageMessage });
    await image.getByRole('button', { name: 'Close window' }).click();
    await commit({ method: 'stack_act', sender: actor, kind: 'message.fold', message_id: imageMessage,
      operation_id: '725-unfold-' + look, args: { folded: false } });

    const card = page.locator(`#messages .message-card[data-id="${short}"]`);
    await card.locator(':scope > .message-author').hover();
    await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
    const shortWindow = page.locator(`[data-window-message="${short}"]`);
    await shortWindow.waitFor();
    await page.evaluate(() => scrollTo(0, 140));
    await settled();
    await wheel(shortWindow.locator('.message-window-body'), 0, 200, 'short message does not pass the wheel through');
    await wheel(shortWindow.locator('.message-window-body'), 180, 0, 'short message left swipe folds nothing');
    const original = shortWindow.locator('.message-card[data-id="' + short + '"]');
    await original.locator('.message-preview').hover();
    const windowBar = page.locator('.message-bar[data-window-controls]:visible');
    await wheel(windowBar, 0, 180, 'floating message toolbar contains a wheel');
    await windowBar.getByRole('button', { name: 'More for this message' }).click();
    const windowMenu = page.locator('.message-menu-list[data-window-controls]:visible');
    await wheel(windowMenu, 0, 180, 'floating message menu contains a wheel');
    await page.keyboard.press('Escape');
    await windowMenu.waitFor({ state: 'hidden' });
    await original.locator('.author-name').click();
    const agentCard = page.locator('.window-agent-card');
    await wheel(agentCard, 0, 150, 'floating message agent card contains a wheel');
    await page.keyboard.press('Escape');
    await agentCard.waitFor({ state: 'hidden' });
    await shortWindow.locator('.message-window-close').click();

    const cover = page.locator(`#messages [data-dossier="${root}"] > .dossier-cover`);
    await cover.getByRole('button', { name: 'Pop out cover' }).press('Enter');
    const coverWindow = page.locator(`[data-window-cover="${root}"]`);
    const coverBody = coverWindow.locator('.message-window-body');
    await coverBody.waitFor();
    const fence = '```text\n' + 'long code line '.repeat(180) + '\n```';
    for (let n = 0; n < 4; n++) {
      const { message_id: id } = await post(`long-${look}-${n}`, { reply_to: root,
        reply_without_quote: 'Workshop record.', body: `Incoming workshop detail ${n + 1}.\n\n` + lines.slice(0, 300) + (n === 1 ? '\n\n' + fence : '') });
      await coverBody.locator(`[data-floating-entry][data-id="${id}"]`).waitFor();
    }
    assert.ok(await coverBody.evaluate(el => el.scrollHeight - el.clientHeight > 200));
    await coverBody.evaluate(el => { el.scrollTop = 0; });
    await wheel(coverBody, 0, 200, 'cover scrolls locally', .65, .7);
    assert.ok(await coverBody.evaluate(el => el.scrollTop > 0));
    const code = coverBody.locator('.md-pre').first();
    await code.scrollIntoViewIfNeeded();
    // Let scroll anchoring settle after the programmatic move before sending a native wheel.
    await settled();
    const codeTop = await code.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const target = document.elementFromPoint(bounds.x + bounds.width / 2, Math.min(806, bounds.y + bounds.height / 2));
      if (!el.contains(target) || el.scrollWidth - el.clientWidth <= 500) return null;
      return el.closest('.message-window-body').scrollTop;
    });
    assert.notEqual(codeTop, null, 'the centered pointer hits overflowing code');
    await wheel(code, 0, 100, 'vertical wheel over wide code scrolls the cover', .5, .5, () =>
      page.waitForFunction(({ root, before }) => {
        const body = document.querySelector(`[data-window-cover="${root}"] .message-window-body`);
        return body?.scrollTop > before;
      }, { root, before: codeTop }, { timeout: 2500 }));
    await coverBody.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await wheel(coverBody, 0, 220, 'cover at the bottom contains a wheel', .65, .7);
    await wheel(coverWindow.locator('.message-window-header:visible').first(), 0, -160, 'cover header contains a wheel');
    await page.screenshot({ path: join(out, look + '-cover.png') });
    await coverWindow.locator('.message-window-close').click();

    const outside = await top();
    await page.mouse.move(300, 360);
    await page.mouse.wheel(0, 230);
    await settled();
    assert.ok(await top() > outside);
    reports.push({ look, name: 'feed scrolls again outside the windows', before: outside, after: await top() });

    if (notebook) {
      const section = page.locator('#things .things-sec[data-key="notebook"]');
      if (await section.getAttribute('open') === null) await section.locator('summary').click();
      await section.locator(`[data-page-id="${notebook}"]`).click();
      const window = page.locator(`[data-notebook-page="${notebook}"]`);
      const deck = window.locator('.notebook-window-page');
      await deck.getByText('Note 1', { exact: true }).waitFor();
      const clippedWords = deck.locator('.deck-words').first();
      await wheel(clippedWords, 0, 210, 'Notebook deck scrolls over clipped card text');
      assert.ok(await deck.evaluate(el => el.scrollTop > 0));
      await deck.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await wheel(deck, -160, 230, 'Notebook deck contains a diagonal at its bottom', .6, .65);
      await window.getByRole('button', { name: 'Close, keeping your writing' }).click();

      await section.getByRole('button', { name: '+ New page' }).click();
      const draft = page.locator('.notebook-window').filter({ has: page.getByRole('textbox', { name: 'Page title' }) });
      const title = draft.getByRole('textbox', { name: 'Page title' });
      await title.fill('Shelf '.repeat(120));
      const start = await title.evaluate(el => {
        el.scrollLeft = 0;
        window.titleWheel = null;
        window.addEventListener('wheel', event => {
          if (event.target === el) window.titleWheel = { prevented: event.defaultPrevented, trusted: event.isTrusted };
        }, { once: true, passive: true });
        return { left: el.scrollLeft, room: el.scrollWidth - el.clientWidth, overflow: getComputedStyle(el).overflowX };
      });
      assert.ok(start.room > 100, 'the Notebook title has text beyond its visible width');
      await wheel(title, 170, 0, 'Notebook title receives a sideways wheel');
      const titleWheel = await title.evaluate(el => ({ ...window.titleWheel, left: el.scrollLeft }));
      reports.push({ look, name: 'Notebook title native wheel result', start, after: titleWheel });
      assert.equal(titleWheel.trusted, true);
      assert.equal(titleWheel.prevented, false);
      assert.ok(titleWheel.left > start.left, 'the title text pans within its box');
      await draft.getByRole('button', { name: 'Close, keeping your writing' }).click();
      await draft.getByRole('button', { name: 'Discard', exact: true }).click();
      await draft.waitFor({ state: 'hidden' });
    }

    // Use a shorter desktop to exercise the pencil's real scrollable rail.
    await page.setViewportSize({ width: 1280, height: 440 });
    const rail = page.locator('#rail');
    const disclosure = rail.locator('.ol-outcome[data-workspace-id=w1] .ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
    await page.waitForFunction(() => {
      const rail = document.querySelector('#rail');
      return rail.scrollHeight - rail.clientHeight >= 100;
    });
    await page.locator('#new-message').click();
    await page.locator('#new-message-sheet[open]').waitFor();
    await rail.evaluate(el => { el.scrollTop = 0; });
    await point(rail, .4, .25);
    await page.mouse.wheel(0, 230);
    await settled();
    assert.ok(await rail.evaluate(el => el.scrollTop > 0));
    reports.push({ look, name: 'pencil passes the wheel to the rail', before: 0, after: await rail.evaluate(el => el.scrollTop) });
    assert.deepEqual(runtime, []);
    await context.close();
  }
} catch (error) {
  reports.push({ error: error.stack, url: page?.url() });
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ reports, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
