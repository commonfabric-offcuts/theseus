import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = process.env.AIM_ENGINE ?? 'chromium', mode] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser, operation = 0, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    const key = `notices-${width}-${look}`, phone = width === 390;
    if (process.env.AIM_NOTICE_ONLY && process.env.AIM_NOTICE_ONLY !== key) continue;
    const touch = process.env.AIM_NOTICE_ALTERNATE ? !phone : phone;
    const cell = { key, touch, faults: [] };
    results.push(cell);
    const [{ result: { message_id: opening } }] = await control({ method: 'navigation_topics',
      topics: [{ id: key, title: 'Field notes', participants: [agent] }] });
    const post = async body => {
      const receipt = await control({ method: 'agent_message', operation_id: `notice-${++operation}`, sender: agent,
        source: 'topic', topic_id: key, body, addressees: [actor], divergence_reason: 'Independent notice.' });
      assert.equal(receipt.status, 'committed');
      return receipt.result.message_id;
    };
    const rows = async () => (await control({ method: 'agent_view', actor, name: 'topic_open_dossiers',
      args: { topic_id: key, limit: 40, include_notices: true } })).items;
    const first = await post('The east trail is open again. We replaced the last two signs this morning.');
    const second = await post('The north bridge inspection is complete. The crew has moved on to the lower trail.');
    const star = async () => {
      const saved = await control({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: second,
        operation_id: key + '-star', args: { starred: true } });
      assert.equal(saved.status, 'committed');
    };
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: look === 'black' ? 'dark' : 'light',
      hasTouch: touch, isMobile: phone, reducedMotion: 'reduce' });
    await context.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    // Capture the real menu's copy target without writing the system clipboard.
    await context.addInitScript(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.copied = text; } });
    });
    const visit = async () => {
      page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => cell.faults.push(error.message));
      await page.goto(origin + '/?topic=' + key);
      await page.locator('body[data-ready=true]').waitFor();
      return page.locator(phone ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
    };
    let dock = await visit();
    const notices = () => dock.locator('button[data-open-notices]');
    const header = page.locator('#messages .notices-page-heading');
    const cards = page.locator('#messages > [data-notice-card]:visible');
    const press = button => touch ? button.tap() : button.click();
    const openDock = async () => {
      if (await dock.evaluate(el => el.open)) return;
      await press(phone ? page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first()
        : dock.locator('.things-disclosure'));
    };
    const openNotices = async () => {
      await openDock();
      await press(notices());
      await header.getByRole('heading', { name: 'Notices' }).waitFor();
      await cards.nth(1).waitFor();
    };
    await openNotices();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.dossier)), [second, first]);
    await page.screenshot({ path: join(out, key + '.png') });
    const toolbar = page.locator('.message-bar:visible');
    if (mode === 'promote') {
      const more = cards.first().locator('.notice-actions [data-tool=menu]');
      const menu = page.getByRole('menu', { name: 'This message', exact: true });
      await press(more);
      await menu.waitFor();
      // A real reply promotes the first notice, leaving too few for the
      // Notices page. Neither the popup nor its focus may outlive the opener.
      const reply = await control({ method: 'agent_message', operation_id: 'promote-' + key, sender: agent,
        source: 'topic', topic_id: key, body: 'The bridge has reopened.', addressees: [actor],
        reply_to: second, reply_without_quote: 'An update on the entire post.' });
      assert.equal(reply.status, 'committed');
      await header.waitFor({ state: 'detached' });
      await menu.waitFor({ state: 'detached' });
      await page.locator('#messages :focus').waitFor();
      assert.deepEqual(cell.faults, []);
      cell.promoted = true;
      await context.close();
      console.log('PASS', key, 'live promotion');
      continue;
    }
    const light = async target => {
      if (touch) await target.tap({ position: { x: 5, y: 26 } });
      else await target.locator(':scope > .message-preview').hover();
      await target.and(page.locator('.lit')).waitFor();
    };
    if (mode === 'menu-before' || mode === 'menu') {
      const before = mode === 'menu-before';
      cell.lights = [];
      for (let i = 0; i < 2; i++) {
        const card = cards.nth(i).locator('.message-card').first();
        await light(card);
        await page.screenshot({ path: join(out, key + '-lit-' + (i + 1) + '.png') });
        cell.lights.push(await toolbar.count());
        assert.equal(cell.lights[i], before ? 1 : 0);
      }
      if (before) {
        await press(toolbar.locator('[data-act=more]'));
        const menu = page.getByRole('menu', { name: 'This message', exact: true });
        await menu.waitFor();
        cell.menu = await menu.locator('[data-menu-key]').evaluateAll(nodes => nodes.map(n => n.dataset.menuKey));
        assert.deepEqual(cell.faults, []);
        await context.close();
        continue;
      }
    }
    await star();
    const starred = page.locator('[data-notice-card][data-dossier="' + second + '"] .card-star[aria-pressed=true]');
    await starred.waitFor();
    if (mode === 'before') {
      await page.screenshot({ path: join(out, key + '-star.png') });
      assert.equal(await cards.locator('[data-tool=keep]').count(), 2);
      assert.equal(await cards.locator('.notice-actions').count(), 0);
    } else {
      const count = async n => {
        await cards.nth(n - 1).waitFor();
        await cards.nth(n).waitFor({ state: 'hidden' });
        assert.equal(await cards.count(), n);
      };
      const action = (id, name) => page.locator('[data-notice-card][data-dossier="' + id + '"] .notice-actions')
        .getByRole('button', { name, exact: true });
      const receipt = async (button, kind) => {
        const [response] = await Promise.all([page.waitForResponse(r =>
          r.url().includes('/api/command') && r.request().postDataJSON().kind === kind), press(button)]);
        const saved = await response.json();
        assert.equal(saved.status, 'committed', JSON.stringify(saved));
        return response.request().postDataJSON();
      };
      const group = name => header.getByRole('button', { name, exact: true });
      const focused = (id, name) => page.locator('[data-notice-card][data-dossier="' + id +
        '"] [data-notice-action="' + name + '"]:focus').waitFor();
      const exited = async (batch = false) => {
        await header.waitFor({ state: 'detached' });
        await page.locator(':is(.things-disclosure,.pinned-dock-button,#open-dossiers-count' +
          (batch ? ',[data-open-notices]' : '') + '):focus').waitFor();
        assert.equal(await page.locator('.notice-actions').count(), 0);
        assert.equal(await page.locator('[data-dossier="' + opening + '"] > .stack-tools [data-tool=keep]').count(), 1);
      };
      const undo = async count => {
        const toast = page.locator('.release-toast:visible').filter({ hasText: count === 1 ? 'Archived 1 notice' : 'Archived 2 notices' });
        await receipt(toast.getByRole('button', { name: /Undo/ }), 'stack.batch_undo');
      };
      cell.layout = await cards.evaluateAll(nodes => nodes.map(card => {
        const group = card.querySelector('.notice-actions');
        const buttons = [...group.querySelectorAll('button')];
        const rect = group.getBoundingClientRect();
        const byline = card.querySelector('.message-author');
        const bounds = card.getBoundingClientRect();
        return {
          words: buttons.map(button => button.textContent),
          noClose: !card.querySelector('[data-tool=keep]'),
          hit: buttons.every(button => {
            const r = button.getBoundingClientRect();
            return r.height >= 44 && r.width >= 44 && button.scrollWidth <= button.clientWidth &&
              button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
          clear: [...byline.children].every(child => [...child.getClientRects()].every(r =>
            r.right <= rect.left || r.bottom <= rect.top || r.top >= rect.bottom)),
          fits: rect.left >= bounds.left && rect.right <= bounds.right && card.scrollWidth <= card.clientWidth &&
            document.documentElement.scrollWidth <= innerWidth,
        };
      }));
      for (const layout of cell.layout)
        assert.deepEqual(layout, { words: ['Dossier', 'Archive', '⋯'], noClose: true, hit: true, clear: true, fits: true });

      if (mode === 'menu') {
        const menu = page.getByRole('menu', { name: 'This message', exact: true });
        const choice = key => menu.locator('[data-menu-key="' + key + '"]');
        const more = id => action(id, 'More for this message');
        const card = cards.nth(1).locator('.message-card').first();
        // Walk the *whole* card, including controls shown only while lit.
        // Stopping at ⋯ would miss a loop from Reply back to Dossier.
        const walk = async (key, destination) => {
          const stops = [];
          for (let i = 0; i < 16; i++) {
            await page.keyboard.press(key);
            const step = await page.evaluate(() => {
              const at = document.activeElement;
              const owner = at.closest('[data-notice-card]');
              return { id: owner?.dataset.dossier, lit: owner?.querySelector('.message-card.lit')?.dataset.id,
                card: at.matches('.message-card'), name: at.dataset.noticeAction ?? at.dataset.tool ??
                  at.dataset.react ?? (at.matches('[data-reply-pill]') ? 'reply' : at.classList[0]) };
            });
            assert.equal(step.lit, step.id, JSON.stringify(step));
            if (step.card) {
              assert.equal(step.id, destination);
              return stops;
            }
            assert.equal(step.id, second);
            stops.push(step.name);
          }
          assert.fail(key + ' repeated controls: ' + stops.join(', '));
        };
        await cards.first().locator('.message-card').first().focus();
        cell.tab = await walk('Tab', first);
        assert.deepEqual(cell.tab.slice(0, 4), ['card-star', 'dossier', 'archive', 'menu']);
        assert.ok(cell.tab.includes('thumb') && cell.tab.includes('reply'), JSON.stringify(cell.tab));
        assert.equal(new Set(cell.tab).size, cell.tab.length);
        assert.deepEqual(await walk('Shift+Tab', second), [...cell.tab].reverse());
        const checkMenu = async id => {
          await menu.waitFor();
          assert.equal(await more(id).getAttribute('aria-expanded'), 'true');
          assert.equal(await cards.locator('.message-card.lit').getAttribute('data-id'), id);
          assert.equal(await toolbar.count(), 0);
          const keys = await menu.locator('[data-menu-key]').evaluateAll(nodes => nodes.map(n => n.dataset.menuKey));
          for (const key of ['star', 'Copy Link', 'Ask for update', 'reply', 'open-reader'])
            assert.ok(keys.includes(key), JSON.stringify(keys));
          return keys;
        };
        await press(more(second));
        cell.menu = await checkMenu(second);
        await page.screenshot({ path: join(out, key + '-menu.png') });
        const dimensions = el => [el.textContent, el.offsetWidth, el.offsetHeight];
        const beforeCopy = await more(second).evaluate(dimensions);
        await press(choice('Copy Link'));
        await page.locator('.toast-tray > .copy-toast[data-tone=done]').filter({ hasText: /^Link copied$/ }).waitFor();
        assert.deepEqual(await more(second).evaluate(dimensions), beforeCopy);
        assert.ok((await page.evaluate(() => window.copied)).includes(second));
        assert.ok(await more(second).evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
        await card.focus();
        await page.keyboard.press('ArrowUp');
        await cards.first().locator('.message-card.lit').waitFor();
        assert.equal(await toolbar.count(), 0);
        await page.keyboard.press('ArrowDown');
        await card.and(page.locator('.lit')).waitFor();
        assert.equal(await toolbar.count(), 0);
        for (let i = 0; i < 5 && !await more(first).evaluate(el => el === document.activeElement); i++)
          await page.keyboard.press('Tab');
        assert.ok(await more(first).evaluate(el => el === document.activeElement));
        await page.keyboard.press('Enter');
        await checkMenu(first);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        assert.ok(await more(first).evaluate(el => el === document.activeElement));
        await page.keyboard.press('Space');
        await checkMenu(first);
        for (const on of [true, false]) {
          if (!on) await press(more(first));
          const star = await receipt(choice('star'), 'message.star');
          assert.equal(star.target.message_id, first);
          assert.equal(star.args.starred, on);
        }
        const thumb = card.locator('.message-reactions [data-react=thumb]:visible').first();
        assert.equal((await receipt(thumb, 'message.thumb')).target.message_id, first);
        await press(card.locator('[data-reply-pill]'));
        const field = card.getByRole('textbox', { name: 'Reply', exact: true });
        await field.waitFor();
        assert.ok(await field.evaluate(el => el === document.activeElement));
        await page.keyboard.press('Escape');
        await field.waitFor({ state: 'hidden' });
        await press(more(first));
        assert.equal((await receipt(choice('Ask for update'), 'message.refresh')).target.message_id, first);
        assert.equal(await toolbar.count(), 0);
        assert.equal((await receipt(action(second, 'Dossier'), 'stack.aside')).target.message_id, second);
        await count(1);
        const archived = await receipt(action(first, 'Archive'), 'stack.batch');
        assert.deepEqual(archived.args.targets.map(t => t.message_id), [first]);
        await header.waitFor({ state: 'detached' });
        // Reopen the very same agent post as a normal dossier. The viewer's
        // standalone opening has byline tools of its own.
        await openDock();
        await press(dock.locator('[data-open-dossier="' + second + '"]'));
        const ordinary = page.locator('#messages .message-card[data-id="' + second + '"]:visible');
        await ordinary.waitFor();
        assert.equal(await ordinary.locator('xpath=ancestor::*[@data-notice-card]').count(), 0);
        // Opening a dossier selects its header, which deliberately blocks
        // hover until focus leaves it. Start on the neighbouring message.
        await page.locator('#messages .message-card[data-id="' + opening + '"]').focus();
        await light(ordinary);
        await toolbar.locator('[data-act=more]').waitFor();
        assert.deepEqual(cell.faults, []);
        await context.close();
        console.log('PASS', key, touch ? 'touch' : 'pointer');
        continue;
      }

      const keyboardUndo = async kind => {
        const [response] = await Promise.all([page.waitForResponse(r =>
          r.url().includes('/api/command') && r.request().postDataJSON().kind === kind), page.keyboard.press('Meta+z')]);
        assert.equal((await response.json()).status, 'committed');
      };
      await press(action(second, 'Archive'));
      await page.getByText('Starred notices stay in Dossiers. Remove the star to archive this notice.', { exact: true }).waitFor();
      assert.ok((await rows()).some(row => row.root_id === second && row.notice && row.starred));
      await page.screenshot({ path: join(out, key + '-star.png') });
      let unpause;
      const unstarGate = new Promise(resolve => { unpause = resolve; });
      const holdUnstar = async route => {
        if (route.request().postDataJSON().kind === 'message.star') await unstarGate;
        await route.continue();
      };
      await page.route('**/api/command*', holdUnstar);
      const removing = receipt(page.locator('.notice-star-hint button'), 'message.star');
      try {
        await starred.waitFor({ state: 'detached' });
        assert.ok(await action(second, 'Archive').isDisabled());
      } finally { unpause(); }
      const removed = await removing;
      await page.unroute('**/api/command*', holdUnstar);
      assert.equal(removed.args.starred, false);
      await action(second, 'Archive').and(page.locator(':enabled')).waitFor();
      assert.ok((await rows()).some(row => row.root_id === second && row.notice && !row.starred));
      cell.starGuard = true;

      // Hold the actual command before sending it, without replacing the response.
      let release;
      const paused = new Promise(resolve => { release = resolve; });
      await page.route('**/api/command*', async route => {
        if (route.request().postDataJSON().kind === 'stack.batch') await paused;
        await route.continue();
      });
      await page.evaluate(root => {
        window.opened = false;
        new MutationObserver(() => {
          if (document.querySelector('[data-open-dossier="' + root + '"]')) window.opened = true;
        }).observe(document.body, { subtree: true, childList: true });
      }, second);
      const bylineStar = id => page.locator('[data-notice-card][data-dossier="' + id + '"] .card-star');
      const targetStar = bylineStar(second);
      const showStar = async () => {
        const card = page.locator('[data-notice-card][data-dossier="' + second + '"] .message-card').first();
        if (phone) await card.focus();
        else await card.hover();
        await targetStar.waitFor({ state: 'visible', timeout: 2400 });
      };
      const starWrites = [];
      page.on('request', request => {
        if (request.url().includes('/api/command') && request.postDataJSON()?.kind === 'message.star')
          starWrites.push(request.postDataJSON().target.message_id);
      });
      const pending = receipt(action(second, 'Archive'), 'stack.batch');
      try {
        const disabled = page.locator('.notice-actions button:disabled,.notices-page-heading button:disabled');
        await disabled.nth(5).waitFor();
        assert.equal(await disabled.count(), 6);
        // Use real input even when Playwright considers the control disabled.
        await showStar();
        assert.equal(await targetStar.getAttribute('aria-disabled'), 'true');
        assert.equal(await bylineStar(first).getAttribute('aria-disabled'), null);
        const box = await targetStar.boundingBox();
        const point = [box.x + box.width / 2, box.y + box.height / 2];
        assert.ok(await targetStar.evaluate((el, [x, y]) => document.elementFromPoint(x, y) === el, point));
        if (phone) await page.touchscreen.tap(...point);
        else await page.mouse.click(...point);
        await targetStar.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        assert.equal(await targetStar.getAttribute('aria-pressed'), 'false');
        // A pending placement disables Dossier and Archive. Tab must still
        // reach the message menu and come back without triggering either.
        await page.keyboard.press('Tab');
        assert.ok(await action(second, 'More for this message').evaluate(el => el === document.activeElement));
        await page.keyboard.press('Shift+Tab');
        assert.ok(await targetStar.evaluate(el => el === document.activeElement));
        await page.screenshot({ path: join(out, key + '-pending.png') });
        // The other notice's More menu still works, but it must not offer
        // normal dossier placement while this archive is awaiting a receipt.
        await press(action(first, 'More for this message'));
        const more = page.getByRole('menu', { name: 'This message', exact: true });
        await more.locator('[data-menu-key="open-reader"]').waitFor();
        assert.equal(await more.locator('[data-menu-key="keep-dossier"]').count(), 0);
        await page.keyboard.press('Escape');
        await more.waitFor({ state: 'detached' });
      } finally { release(); }
      const archived = await pending;
      assert.equal(archived.args.act, 'stack.aside');
      assert.ok(archived.args.notices_only && archived.args.clear_new);
      assert.deepEqual(archived.args.targets.map(t => t.message_id), [second]);
      await count(1);
      await focused(first, 'archive');
      assert.ok(!(await rows()).some(row => row.root_id === second));
      await page.locator('.shelf-dossier[data-id="' + second + '"]').first().waitFor({ state: 'attached' });
      assert.equal(await page.evaluate(() => window.opened), false);
      if (phone) await undo(1);
      else await keyboardUndo('stack.batch_undo');
      await count(2);
      assert.ok((await rows()).find(row => row.root_id === second).notice);
      assert.deepEqual(starWrites, []);
      assert.equal(await targetStar.getAttribute('aria-disabled'), null);
      await showStar();
      const restored = await receipt(targetStar, 'message.star');
      assert.equal(restored.args.starred, true);
      await starred.waitFor();
      await receipt(targetStar, 'message.star');
      await action(second, 'Archive').and(page.locator(':enabled')).waitFor();
      assert.deepEqual(starWrites, [second, second]);
      cell.starDuringArchive = true;
      cell.directArchive = true;

      await receipt(action(first, 'Archive'), 'stack.batch');
      await count(1);
      await focused(second, 'archive');
      await receipt(action(second, 'Archive'), 'stack.batch');
      await exited();
      await undo(1);
      assert.deepEqual((await rows()).filter(row => row.notice).map(row => row.root_id), [second]);
      cell.undoAfterExit = true;

      const third = await post('The trail crew left a new map at the visitor center.');
      await openNotices();
      const clear = await receipt(group('Put away'), 'stack.batch');
      assert.equal(clear.args.act, 'stack.clear_new');
      assert.equal(clear.args.targets.length, 2);
      await exited(true);
      await openNotices();
      const all = await receipt(group('Archive'), 'stack.batch');
      assert.equal(all.args.targets.length, 2);
      await exited(true);
      await undo(2);
      await openNotices();
      cell.batches = true;

      for (const id of [third, second]) {
        const kept = await receipt(action(id, 'Dossier'), 'stack.aside');
        assert.equal(kept.target.message_id, id);
        assert.equal(kept.args.keep, true);
        assert.ok(Number.isInteger(kept.expected.aside_revision));
        if (id === third) {
          await count(1);
          await focused(second, 'dossier');
          if (!phone) {
            await keyboardUndo('stack.aside');
            await count(2);
            await receipt(action(third, 'Dossier'), 'stack.aside');
            await count(1);
            await focused(second, 'dossier');
          }
        } else await exited();
      }
      await openDock();
      for (const id of [third, second])
        await dock.locator('[data-open-dossier="' + id + '"][data-kept]').waitFor();
      await page.unrouteAll({ behavior: 'wait' });
      // Verify persistence on a fresh page without interrupting the first
      // page's live reads during navigation in WebKit.
      dock = await visit();
      await openDock();
      for (const id of [third, second]) {
        const row = (await rows()).find(item => item.root_id === id);
        assert.ok(row.kept && !row.notice);
        await dock.locator('[data-open-dossier="' + id + '"]').waitFor();
      }
      assert.equal(await notices().count(), 0);
      cell.kept = true;
    }
    assert.deepEqual(cell.faults, []);
    await context.close();
    console.log('PASS', key);
  }
} catch (error) {
  console.error(error);
  if (page && !page.isClosed()) {
    console.error(await page.evaluate(() => [document.activeElement.outerHTML.slice(0, 180), document.querySelector('#app-status')?.innerText]));
    await page.screenshot({ path: join(out, 'failure.png') });
  }
  throw error;
} finally {
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, results }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
