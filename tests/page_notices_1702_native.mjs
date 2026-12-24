// Run from either checkout, passing chromium|webkit, an evidence folder and optional "base".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side = 'candidate'] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['lines.mjs', 'page-notices.mjs', 'toast-tray.mjs', 'message-removal.mjs', 'question-withdrawal.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const report = { side, engine, errors: [], checks: [] };
const base = side === 'base';
let browser, page;
const assertCommitted = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const frame = name => page.screenshot({ path: out + '/' + name + '.png', caret: 'initial' });
const passed = line => { report.checks.push(line); console.log(engine, line); };

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    const key = width + '-' + look;
    const { topic_id } = await control({ method: 'agent_topic', operation_id: key, title: 'Garden plans ' + key,
      body: 'Which part of the garden should we plant first?' });
    const post = async (id, body, intent = 'tell') => assertCommitted(await control({
      method: 'agent_message', topic_id, whole_topic: true, sender: 'person', operation_id: key + id, body,
      post_args: { intent, addressees: [agent], divergence_reason: 'Another part of the garden.' },
    })).message_id;
    const seen = await post('-read', 'The roof garden opens on Thursday.');
    assertCommitted(await control({ method: 'agent_read_and_ack', operation_id: key + '-ack', sender: agent, message_id: seen }));
    const root = assertCommitted(await control({ method: 'agent_message', topic_id, whole_topic: true,
      sender: agent, operation_id: key + '-root', post_args: { divergence_reason: 'Seeds for the garden.' }, body: 'Ready for planting.' })).message_id;
    const ask = assertCommitted(await control({ method: 'agent_message', topic_id, whole_topic: true, sender: 'person',
      operation_id: key + '-ask', body: 'Could you bring the seeds?', post_args: { reply_to: root, intent: 'ask', addressees: [agent] } })).message_id;
    assertCommitted(await control({ method: 'stack_act', sender: actor, operation_id: key + '-open',
      kind: 'stack.level', message_id: root, args: { level: 'open' } }));
    const unseen = assertCommitted(await control({ method: 'agent_message', topic_id, whole_topic: true, sender: 'person',
      operation_id: key + '-new', body: 'I can bring some seedlings.', post_args: { reply_to: root } })).message_id;
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const open = async path => {
      page = await context.newPage();
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => report.errors.push(error.stack || error.message));
      await page.goto(origin + path);
      await page.locator('body[data-ready=true]').waitFor();
    };
    await context.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => {
        if (window.refuse) {
          window.denied = value;
          window.hadConfirmation = !!document.querySelector('.page-toast[data-tone=done]');
          throw Error('Denied');
        }
        window.copied = value;
        window.copiedAt = performance.now();
      } } });
    }, look);
    await open('/?topic=' + topic_id);
    report.served ??= await verifyPencilBuild(page, build);
    await page.evaluate(() => {
      window.topNotices = [];
      for (const line of document.querySelectorAll('#app-status, #topic-navigation-status')) {
        const check = () => { if (!line.hidden) window.topNotices.push(line.textContent); };
        check();
        new MutationObserver(check).observe(line, { childList: true, attributes: true, subtree: true });
      }
    });
    const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
    const press = control => phone ? control.tap() : control.click();
    const action = async (id, label) => {
      await card(id).scrollIntoViewIfNeeded();
      await card(id).focus();
      const more = page.locator('.message-bar:visible').getByRole('button', { name: 'More for this message', exact: true });
      await press(more);
      await press(page.getByRole('menuitem', { name: new RegExp('^' + label + '$', 'i') }));
    };
    const notice = page.locator('.toast-tray .page-toast');
    const snap = async name => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await frame(key + '-' + name);
      if (base) return;
      const boxes = await page.evaluate(() => {
        const box = el => el?.getBoundingClientRect().toJSON();
        const reader = document.querySelector('#reader[open]');
        return { tray: box(document.querySelector('.page-toast')?.parentElement),
          send: box(document.querySelector(reader ? '#send-reply' : '#inline-send')),
          sheet: box(document.querySelector(reader ? '#reader-composer' : '#new-message-sheet')) };
      });
      (report.geometry ??= {})[key + '-' + name] = boxes;
      const { tray, send, sheet } = boxes;
      if (tray) {
        assert.ok(tray.right <= width && tray.left >= 0 && tray.top >= 0 && tray.right > width * .8, JSON.stringify(boxes));
        for (const box of [send, sheet]) if (box?.height && box.width)
          assert.ok(tray.bottom <= box.top || tray.top >= box.bottom || tray.right <= box.left || tray.left >= box.right, JSON.stringify(boxes));
      }
    };
    await action(seen, 'Copy Link');
    await page.waitForFunction(() => window.copied?.includes('http'));
    if (!base) await notice.filter({ hasText: 'Link copied.' }).waitFor();
    await snap('copy');
    await page.evaluate(() => { window.refuse = true; });
    await action(unseen, 'Copy Link');
    await page.getByText(/^The link could not be copied here/).first().waitFor({ state: 'attached' });
    // Sample immediately. Waiting for the old timer would hide a contradictory confirmation.
    const result = await page.evaluate(() => ({
      copied: window.copied, denied: window.denied, hadConfirmation: window.hadConfirmation,
      elapsed: performance.now() - window.copiedAt,
      notices: [...document.querySelectorAll('.page-toast > span')].map(node => node.textContent),
    }));
    (report.copyRefusal ??= {})[key] = result;
    assert.ok(result.copied.includes(seen) && result.denied.includes(unseen));
    if (!base) {
      assert.ok(result.hadConfirmation && result.elapsed < 3500, JSON.stringify(result));
      assert.deepEqual(result.notices, ['The link could not be copied here. Select it to copy it: ' + result.denied]);
    }
    await page.locator('#inline-send:visible').first().evaluate(button => button.scrollIntoView({ block: 'end' }));
    await snap('refused');
    if (!base) {
      await page.mouse.move(2, 2);
      assert.equal(await notice.count(), 1);
      assert.equal(await notice.getAttribute('data-tone'), 'trouble');
      await press(notice.getByRole('button', { name: 'Dismiss notice' }));
      assert.equal(await notice.count(), 0);
    }
    {
      // A recorded refusal is final for this attempt. A repeat gets a new operation.
      const refuseOnce = route => {
        const request = route.request().postDataJSON();
        if (request.kind !== 'message.retract') return route.continue();
        return route.fulfill({ json: { ...request, status: 'rejected', recorded: true,
          error: { code: 'FORBIDDEN', message: 'Only the author can retract this message.' } } });
      };
      await page.route('**/api/command', refuseOnce);
      await action(seen, 'Retract');
      await (base ? page.locator('#app-status') : notice).filter({ hasText: 'Only the author can retract this message.' })
        .waitFor({ state: 'attached' });
      await snap('refusal');
      await page.unroute('**/api/command', refuseOnce);
    }
    await action(seen, 'Retract');
    await card(seen).locator('.message-retracted').first().waitFor();
    await snap('retract');
    await page.waitForLoadState('networkidle');
    assert.equal(await notice.count(), 0);
    await action(unseen, 'Unsend');
    await card(unseen).waitFor({ state: 'hidden' });
    if (!base) await notice.filter({ hasText: 'Message unsent.' }).waitFor();
    await snap('unsend');
    await page.waitForLoadState('networkidle');
    await action(ask, 'Withdraw question');
    await card(ask).locator('.question-withdrawn').first().waitFor({ state: 'attached' });
    if (!base) await notice.filter({ hasText: 'Question withdrawn.' }).waitFor();
    await snap('withdraw');
    await page.evaluate(() => { window.refuse = false; });
    await press(page.locator('#topic-team-link'));
    const pill = page.locator('.topic-header-roster button[data-topic-agent="' + agent + '"]:visible').first();
    await pill.click({ button: 'right' });
    await press(page.getByText('Copy @name', { exact: true }));
    await page.waitForFunction(() => window.copied?.startsWith('@'));
    if (!base) await notice.filter({ hasText: 'Name copied.' }).waitFor();
    await snap('name');
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    // Exercise the installed page and navigation writers, not a separate mock tray.
    await page.evaluate(async () => {
      const app = document.querySelector('script[type=module][src$="/app.mjs"]');
      const { showLine } = await import(new URL('lines.mjs', app.src));
      showLine(document.getElementById('app-status'), 'This message was edited. Open it again for the new words.', { tone: 'note' });
      showLine(document.getElementById('topic-navigation-status'), Error('This dossier is no longer available in the feed.'));
    });
    if (!base) {
      await page.locator('.page-toast[data-tone=note]').waitFor();
      await page.locator('.page-toast[data-tone=trouble]').waitFor();
    }
    await snap('navigation');
    const top = await page.evaluate(() => window.topNotices);
    (report.top ??= {})[key] = top;
    if (base) assert.ok(top.some(words => words.includes('Message retracted.')));
    else assert.deepEqual(top, []);
    passed(key + ' retract, withdraw, unsend, copy name/link and clipboard refusal');
    if (look === 'paper') {
      // Don't interrupt the feed's pending reads and marks with a WebKit navigation.
      await page.close();
      await open('/?topic=' + topic_id + '&message=' + root);
      const reader = page.locator('#reader[open]');
      await reader.waitFor();
      await press(reader.locator('#reader-menu'));
      await press(page.getByRole('menuitem', { name: /^copy link$/i }));
      await page.waitForFunction(() => window.copied?.includes('http'));
      if (!base) {
        await page.locator('.page-toast').filter({ hasText: 'Link copied.' }).waitFor();
        assert.equal(await page.locator('#app-status').isVisible(), false);
        if (await reader.evaluate(node => node.matches(':modal')))
          assert.equal(await reader.locator('.page-toast').count(), 1);
      }
      await snap('reader');
    }
    await context.close();
  }
  await checkDirectComposer();
  // A failed startup must still offer its own Reload even without the tray.
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.route('**/app.mjs', route => route.abort('failed'));
  await page.goto(origin);
  await page.locator('#app-status').getByRole('button', { name: 'Reload Theseus', exact: true }).waitFor();
  await frame('startup');
  passed('startup retains an inline Reload');
  assert.deepEqual(report.errors, []);
} catch (error) {
  if (page && !page.isClosed()) {
    await frame('failure').catch(() => {});
    console.error(await page.locator('.message-menu-list:visible, .page-toast, #app-status').allTextContents());
  }
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(out + '/results.json', JSON.stringify(report, null, 2));
  assert.equal(ended.code, 0);
}

// The direct-message Send circle is inset inside a separate sticky composer.
// Exercise the shared message menu and measure the pill, not just its button.
async function checkDirectComposer() {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/person_pages.py', '--bubbles']);
  const dmFixture = fixtureControl(child);
  try {
    const { origin, dm } = await dmFixture.control({ method: 'ready' });
    report.direct = {};
    for (const width of [390, 760, 1440]) for (const look of ['paper', 'black']) {
      const phone = width <= 760;
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
        isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => report.errors.push(error.stack || error.message));
      await page.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async link => { window.copied = link; } } });
      }, look);
      await page.goto(origin + '/?topic=' + dm);
      const pill = page.locator('#messages[data-direct] #inline-composer');
      await pill.waitFor();
      // Reuse a tray that was created before the page became a DM.
      if (phone && look === 'black') await page.evaluate(async () => {
        const app = document.querySelector('script[type=module][src$="/app.mjs"]');
        const { mountToast } = await import(new URL('toast-tray.mjs', app.src));
        const messages = document.getElementById('messages');
        const earlier = document.createElement('div');
        earlier.hidden = true;
        messages.removeAttribute('data-direct');
        try { mountToast(document, earlier); }
        finally { messages.dataset.direct = ''; }
      });
      const bubble = page.locator('#messages > .dm-bubble').filter({ hasText: 'receipts tonight' });
      const id = await bubble.getAttribute('data-id');
      // Wait for a stable bubble after the initial jump to the latest message.
      await page.evaluate(() => document.fonts.ready);
      await bubble.scrollIntoViewIfNeeded();
      if (phone) await bubble.dispatchEvent('contextmenu', { button: 2 });
      else {
        await bubble.hover();
        await bubble.locator('.dm-more').click();
      }
      const menu = page.locator('.message-menu-list:visible').first();
      await menu.waitFor();
      assert.doesNotMatch(await menu.ariaSnapshot(), /new dossier|file to wiki/i);
      await menu.getByRole('menuitem', { name: /^Copy Link$/i }).click();
      if (!base) await page.locator('.page-toast').filter({ hasText: 'Link copied.' }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const key = width + '-' + look;
      assert.ok(id && await page.evaluate(id => window.copied?.includes(id), id));
      const boxes = await pill.evaluate(el => ({
        pill: el.getBoundingClientRect().toJSON(),
        tray: document.querySelector('.page-toast')?.parentElement.getBoundingClientRect().toJSON(),
        gap: parseFloat(getComputedStyle(document.documentElement).fontSize) / 2,
      }));
      report.direct[key] = boxes;
      await frame('dm-' + key);
      if (!base) {
        const { pill, tray, gap } = boxes;
        assert.ok(pill.height && tray?.height, JSON.stringify(boxes));
        if (phone) assert.ok(tray.bottom <= pill.top - gap + 0.5, JSON.stringify(boxes));
        else assert.ok(tray.left >= pill.right && tray.bottom > pill.top, JSON.stringify(boxes));
      }
      await page.close();
    }
  } finally {
    child.stdin.end();
    assert.equal((await dmFixture.exit).code, 0);
  }
}
