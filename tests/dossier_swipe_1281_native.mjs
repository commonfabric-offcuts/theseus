import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { DONE_GAP } from '../web/message-fold-swipe.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const { [engine]: type } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
await mkdir(out, { recursive: true });
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  // Give the batch and Undo their own dossier so they cannot change the
  // opening's saved fold or the Dock history of the original swipe cases.
  for (const [width, through] of [[1440, true], [1440], [390]]) for (const look of ['black', 'paper']) {
    const key = `${width}-${look}${through ? '-through' : ''}`, phone = width === 390;
    if (only && !key.startsWith(only)) continue;
    const context = await browser.newContext({ viewport: { width, height: 870 }, colorScheme: 'light',
      reducedMotion: look === 'black' ? 'reduce' : 'no-preference', hasTouch: phone, isMobile: phone });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    const cdp = phone && engine === 'chromium' ? await context.newCDPSession(page) : null;
    page.setDefaultTimeout(6500);
    const errors = [], actions = [], offsets = [];
    const topic = 'swipes-' + key;
    const press = node => phone ? node.tap() : node.click();
    const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png'), animations: 'disabled' });
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const command = response => new URL(response.url()).pathname === '/api/command' && response.request().postDataJSON();
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      const cmd = command(response);
      if (['message.fold', 'message.fold_through', 'stack.trash', 'stack.aside', 'stack.clear_new'].includes(cmd?.kind))
        actions.push([cmd.kind, cmd.target.message_id, cmd.args.trashed ?? cmd.args.keep ?? cmd.args.folded ?? cmd.args.through]);
    });
    let step = 'setup';
    const act = async (kind, fire) => {
      step = kind;
      const [response] = await Promise.all([page.waitForResponse(r => command(r)?.kind === kind), fire()]);
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      await frames();
      return receipt.result;
    };
    try {
      const [created] = await control({ method: 'navigation_topics',
        topics: [{ id: topic, title: 'Workshop', participants: [agent] }] });
      assert.equal(created.status, 'committed');
      const root = created.result.message_id;
      const post = async (label, paragraphs) => {
        const body = Array.from({ length: paragraphs }, (_, i) => `${label} note ${i + 1}.`).join('\n\n');
        const receipt = await control({ method: 'agent_message', operation_id: topic + '-' + label,
          topic_id: topic, sender: agent, source: 'topic', body, join: true, read: true,
          reply_to: root, reply_without_quote: 'Another field observation.', addressees: [actor] });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const opening = await post('Orchard', 6);
      const feedCard = await post('North', 15);
      const first = await post('East', 14);
      const last = await post('South', 35);
      await control({ method: 'mark', operation_id: topic + '-new', message_ids: [opening, feedCard, first, last], marked: true });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]:visible`);
      const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
      const bar = section.locator('.stack-head').first();
      const pref = page.getByRole('group', { name: 'Fold on swipe', exact: true });
      const choice = name => pref.getByRole('button', { name, exact: true });
      const dock = async target => {
        if (!await target.isVisible() && await page.locator('#things-open').isVisible()) await press(page.locator('#things-open'));
        await press(target);
        if (await page.locator('#things-close:visible').isVisible()) await press(page.locator('#things-close'));
      };
      const mode = async single => {
        step = single ? 'one dossier' : 'full feed';
        if ((await page.locator('#messages[data-single-dossier-view]').count() > 0) !== single) {
          const name = single ? 'One dossier at a time' : 'Every dossier in the feed';
          await act('dossier_order.set', () => dock(page.getByRole('button', { name })));
        }
        // The fresh Option-swipe fixture still has new replies. Single
        // Dossier opens it automatically, so clicking its Dock row would close it.
        if (single && !through) {
          const row = page.locator(`button[data-open-dossier="${root}"]:visible`);
          if (!await section.isVisible()) await dock(row);
        }
        await section.waitFor();
        await frames();
      };
      const prefer = async (name, before) => {
        step = 'preference ' + name;
        if (phone) await press(page.locator('#rail-open'));
        await press(page.locator('#settings-open'));
        await press(page.locator('#settings-dialog [data-section=Gestures]'));
        await pref.scrollIntoViewIfNeeded();
        assert.equal(await choice(before).getAttribute('aria-pressed'), 'true');
        assert.equal(await pref.locator('[title]').count(), 0);
        await press(choice(name));
        assert.equal(await choice(name).getAttribute('aria-pressed'), 'true');
        assert.equal(await page.evaluate(() => localStorage.getItem('theseus-fold-on-swipe')), name === 'On' ? 'on' : null);
        const [a, b] = await Promise.all(['Off', 'On'].map(label => choice(label).boundingBox()));
        assert.equal(a.y, b.y);
        if (phone) assert.ok([a, b].every(box => box.height >= 44 && box.width >= 44));
        await shot('pref-' + name);
        await press(page.locator('#settings-dialog .settings-close:visible'));
        if (phone) await page.keyboard.press('Escape');
        await frames();
      };
      const swipe = async (node, action, atTop = false, preview = '') => {
        await page.waitForTimeout(DONE_GAP + 30);
        if (!atTop) await node.scrollIntoViewIfNeeded();
        const box = await node.boundingBox();
        const x = Math.round(box.x + Math.min(box.width / 2, 65)), y = Math.round(box.y + Math.min(box.height / 2, 12));
        const metaKey = action === 'Archive' || action === 'Trash', shiftKey = action === 'Trash';
        const band = page.locator('#messages :is(.one-dossier-swipe-band,.feed-dossier-swipe-band)');
        const checkBand = async () => {
          assert.equal(await band.textContent(), action === 'Dock' ? 'Close' : action);
          assert.equal(await band.locator('svg').count(), 1);
          if (preview) await shot(preview);
          if (await band.evaluate(node => node.classList.contains('feed-dossier-swipe-band'))) {
            assert.equal(await bar.evaluate(tab => {
              const tools = tab.closest('.reply-stack').querySelector(':scope > .stack-tools');
              return getComputedStyle(tools).translate === getComputedStyle(tab).translate &&
                document.documentElement.scrollWidth <= window.innerWidth;
            }), true, 'title controls follow the tab without widening the page');
            await shot('band-' + action + (starred ? '-starred' : ''));
          }
        };
        if (!phone) {
          await page.mouse.move(x, y);
          if (action === 'Fold through') await page.keyboard.down('Alt');
          if (metaKey) await page.keyboard.down('Meta');
          if (shiftKey) await page.keyboard.down('Shift');
          try {
            if (action === 'Fold' || action === 'Fold through') await page.mouse.wheel(-92, 0);
            else {
              await page.mouse.wheel(-74, 0);
              await checkBand();
              // A screenshot can outlast the wheel burst. Let the preview
              // spring back, then exercise a fresh full swipe.
              await band.waitFor({ state: 'detached' });
              await page.mouse.wheel(-94, 0);
            }
          } finally {
            if (action === 'Fold through') await page.keyboard.up('Alt');
            if (shiftKey) await page.keyboard.up('Shift');
            if (metaKey) await page.keyboard.up('Meta');
          }
          return;
        }
        // WebKit has no native drag API. Keep the initial hit target through
        // touchend, even as the band translates the section under the finger.
        const start = !cdp && await page.evaluateHandle(({ x, y }) => document.elementFromPoint(x, y), { x, y });
        const send = async (type, dx) => {
          if (cdp) await cdp.send('Input.dispatchTouchEvent', {
            type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }], modifiers: (metaKey ? 4 : 0) | (shiftKey ? 8 : 0),
          });
          else {
            await start.evaluate((target, { type, x, y, dx, metaKey, shiftKey }) => {
              const touch = { identifier: 1, target, clientX: x + dx, clientY: y };
              const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
              Object.assign(event, { touches: type === 'touchEnd' ? [] : [touch], changedTouches: [touch], metaKey, shiftKey });
              target.dispatchEvent(event);
            }, { type, x, y, dx, metaKey, shiftKey });
          }
        };
        await send('touchStart', 0);
        await send('touchMove', 50);
        await send('touchMove', 94);
        if (action !== 'Fold') await checkBand();
        await send('touchEnd', 94);
        if (start) await start.dispose();
      };
      const fold = async (id, label) => {
        step = 'position ' + label;
        const message = card(id), text = message.locator('.message-preview').first();
        await text.waitFor();
        await message.evaluate(el => scrollBy({ top: el.getBoundingClientRect().top - 180, behavior: 'instant' }));
        await frames();
        const top = () => message.evaluate(node => (node.hidden ? node.parentElement : node).getBoundingClientRect().top);
        const before = await top();
        assert.ok(before > 0 && before < 600, String(before));
        const result = await act('message.fold', () => swipe(text, 'Fold', true));
        assert.equal(result.message_id, id);
        await message.locator('.message-folded').waitFor();
        await page.waitForTimeout(400);
        const after = await top();
        offsets.push({ label, before, after });
        assert.ok(Math.abs(after - before) <= 1, JSON.stringify(offsets));
        await shot(label);
      };
      await mode(false);
      assert.equal(await page.locator('#messages .reply-stack:visible').count(), 1);
      if (through) {
        await prefer('On', 'Off');
        await mode(true);
        if (process.env.AIM_955_BASELINE === '1') {
          // The pre-2125 control needs an explicit Unfold before the swipe.
          await act('message.fold', () => press(card(root).locator('.message-folded')));
        }
        assert.notEqual(await card(root).getAttribute('data-folded'), 'true', 'my opening is open before Fold through');
        // Reading the first replies in Feed can put them behind the earlier
        // replies control when switching to Single Dossier.
        const earlier = section.locator('.stack-run[aria-expanded=false]:visible').filter({ hasText: /earlier replies/ });
        if (await earlier.isVisible()) await press(earlier);
        await card(opening).waitFor();
        const batch = [root, opening, feedCard];
        const folds = () => Promise.all([...batch, first, last].map(async id =>
          await card(id).getAttribute('data-folded') === 'true'));
        const open = [false, false, false, false, false];
        for (const round of [1, 2]) {
          assert.deepEqual(await folds(), open);
          await card(feedCard).focus();
          const before = actions.length;
          const result = await act('message.fold_through', () =>
            swipe(card(feedCard).locator('.message-preview').first(), 'Fold through'));
          assert.deepEqual(result.folds.map(fold => fold.message_id), batch);
          assert.deepEqual(await folds(), [true, true, true, false, false]);
          assert.equal(actions.length, before + 1);
          await shot('single-through-' + round);

          step = 'Undo Option-swipe';
          const restored = batch.map(id => page.waitForResponse(response => {
            const cmd = command(response);
            return cmd?.kind === 'message.fold' && cmd.target.message_id === id && cmd.args.folded === false;
          }));
          await page.keyboard.press('Meta+z');
          for (const response of await Promise.all(restored)) assert.equal((await response.json()).status, 'committed');
          await frames();
          assert.deepEqual(await folds(), open);
          await shot('single-undo-' + round);
        }
        await fold(feedCard, 'single-plain');
        assert.deepEqual(await folds(), [false, false, true, false, false]);
        const moved = await act('stack.clear_new', () => swipe(bar, 'Dock'));
        assert.equal(moved.message_id, root);
        await section.waitFor({ state: 'hidden' });
        await page.locator('#messages .wh-status.wh-clear:visible').filter({ hasText: 'All clear' }).waitFor();
        await mode(false);
        assert.deepEqual(errors, []);
        results.push({ key, actions, offsets, touch: 'wheel' });
        console.log(key, 'passed', JSON.stringify(offsets));
        continue;
      }
      const undo = text => page.locator('.kept-dossier-toast').filter({ hasText: text }).getByRole('button', { name: 'Undo' });
      // Feed closes into Dossiers via an explicit keep. Only Archive clears
      // New via stack.aside. Undo must restore the same dossier each time.
      await page.evaluate(root => {
        window.departures = [];
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes)
            if (node.dataset?.dossier === root && node.inert) window.departures.push(node.classList.contains('shelf-ghost'));
        }).observe(document.body, { childList: true });
      }, root);
      let starred = false;
      for (const [index, action] of ['Dock', 'Dock', 'Archive', 'Trash'].entries()) {
        if (index === 1 || index === 2) {
          starred = index === 1;
          const star = await control({ method: 'stack_act', sender: actor, topic_id: topic, message_id: root,
            kind: 'message.star', operation_id: topic + '-star-' + index, args: { starred } });
          assert.equal(star.status, 'committed');
          await bar.locator(`.stack-star[data-starred="${starred}"]`).waitFor({ state: 'attached' });
        }
        const kind = action === 'Trash' ? 'stack.trash' : 'stack.aside';
        const before = actions.length;
        const moved = await act(kind, () => swipe(bar, action));
        assert.equal(moved.message_id, root);
        if (action === 'Trash') assert.equal(moved.trashed, true);
        else {
          assert.equal(moved.keep === true, action === 'Dock');
          assert.ok(moved.through > 0);
        }
        await section.waitFor({ state: 'hidden' });
        const label = { Dock: 'Closed', Archive: 'Archived', Trash: 'to Trash' }[action];
        await undo(label).waitFor();
        if (action === 'Dock') {
          if (!phone) {
            await page.locator(`#things button[data-open-dossier="${root}"][data-kept]`).waitFor();
            const copies = await page.evaluate(() => window.departures.splice(0));
            assert.deepEqual(copies, look === 'black' ? [] : [true], 'one flight to the Dock, no second fading copy');
          }
          assert.equal(await page.locator(`#archive-shelf .shelf-dossier[data-id="${root}"]`).count(), 0);
        }
        assert.equal(actions.length, before + 1);
        await shot('feed-' + action + (starred ? '-starred' : ''));
        const back = await act(kind, () => press(undo(label)));
        assert.equal(back.message_id, root);
        if (action === 'Trash') assert.equal(back.trashed, false);
        else assert.equal(back.through, null);
        await section.waitFor();
        await frames();
      }
      await prefer('On', 'Off');
      const toggle = section.locator(':scope > .stack-toggle');
      if (await toggle.getAttribute('data-state') !== 'open') await press(toggle);
      if (await toggle.getAttribute('data-state') === 'folded') await press(toggle);
      await fold(feedCard, 'feed');
      await mode(true);
      await fold(first, 'single-first');
      await fold(last, 'single-last');
      const caught = page.locator('.one-dossier-caught-up:visible');
      const reopen = async () => {
        if (!await section.isVisible()) await dock(page.locator(`button[data-open-dossier="${root}"]:visible`));
        await section.waitFor();
        await frames();
      };
      for (const action of ['Trash', 'Archive', 'Dock']) {
        const kind = { Trash: 'stack.trash', Archive: 'stack.aside', Dock: 'stack.clear_new' }[action];
        const moved = await act(kind, () => swipe(bar, action));
        assert.equal(moved.message_id, root);
        await caught.waitFor();
        if (action !== 'Archive') assert.match(await caught.locator('h2').textContent(), /caught up/i);
        await shot(action);
        if (action !== 'Dock') {
          const receipt = await act(kind, () => press(undo(action === 'Trash' ? 'to Trash' : 'Archived')));
          assert.equal(receipt.message_id, root);
          if (action === 'Trash') assert.equal(receipt.trashed, false);
        }
        // Undo Archive already opens the dossier. Let it finish before
        // testing Dock or a second click can close it ahead of the swipe.
        if (action === 'Archive') await section.waitFor();
        else await reopen();
      }
      await prefer('Off', 'On');
      const moved = await act('stack.trash', () => swipe(card(opening).locator('.message-preview').first(), 'Trash'));
      assert.equal(moved.trashed, true);
      assert.equal(moved.message_id, root);
      await caught.waitFor();
      assert.match(await caught.locator('h2').textContent(), /caught up/i);
      await act('stack.trash', () => press(undo('to Trash')));
      await reopen();
      await act('stack.clear_new', () => swipe(card(opening).locator('.message-preview').first(), 'Dock'));
      await caught.waitFor();
      assert.match(await caught.locator('h2').textContent(), /caught up/i);

      // Restoring from the Dock can leave the cursor in Reply. A swipe on
      // the header still belongs to the dossier, and must preserve the draft.
      await reopen();
      const reply = page.locator('#inline-center-dossier-reply textarea:visible');
      const draft = 'Keep this with the restored dossier';
      await reply.fill(draft);
      assert.ok(await reply.evaluate(field => field === document.activeElement));
      const restored = await act('stack.clear_new', () => swipe(bar, 'Dock', false, 'restore-swipe'));
      assert.equal(restored.message_id, root);
      await caught.waitFor();
      await reopen();
      await page.waitForFunction(text =>
        document.querySelector('#inline-center-dossier-reply textarea[id$="-writing-body"]')?.value === text, draft);
      await shot('restore-draft');

      await press(page.locator('#inline-kind-message'));
      await page.locator('#inline-writing-body').fill('A new workshop dossier');
      const posted = await act('message.send', () => press(page.locator('#inline-send')));
      const fresh = page.locator(`#messages [data-center-dossier][data-dossier="${posted.message_id}"]`);
      await fresh.waitFor();
      // Also exercise the actual focus left by posting, without an extra tap.
      if (look === 'black') await reply.focus();
      const movedPost = await act('stack.clear_new', () =>
        swipe(fresh.locator('.message-preview').first(), 'Dock', false, 'post-swipe'));
      assert.equal(movedPost.message_id, posted.message_id);
      await caught.waitFor();
      await shot('post-docked');
      await mode(false);
      assert.deepEqual(errors, []);
      results.push({ key, actions, offsets, touch: phone ? cdp ? 'CDP' : 'dispatched touch' : 'wheel' });
      console.log(key, 'passed', JSON.stringify(offsets));
    } catch (error) {
      await shot('failure');
      console.error({ key, step, errors, actions, offsets });
      throw error;
    } finally { await context.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results }, null, 2));
}
