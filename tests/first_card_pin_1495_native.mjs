// Run from the checkout under test. Pass OUT, chromium|webkit,
// control (before) or combined (after), and optional WIDTH-LOOK.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, variant = 'combined', only] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
assert.ok(variant === 'combined' || variant === 'control');
const source = execFileSync('git', ['log', '-1', '--format=%H %T'], { encoding: 'utf8' }).trim();
const baseline = variant === 'control';
const results = [];
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = width + '-' + look, phone = width === 390;
    if (only && only !== label) continue;
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 930 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const sample = { label, errors: [], changes: [] };
    results.push(sample);
    page.on('pageerror', error => sample.errors.push(error.message));
    const press = target => phone ? target.tap() : target.click();
    const snap = suffix => page.screenshot({ path: join(out, label + '-' + suffix + '.png'), animations: 'disabled' });
    try {
      const { actor, agent, origin } = await control({ method: 'ready' });
      const topic_id = 'field-notes';
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes', participants: [agent] }] });
      let seq = 0;
      const op = () => 'opening-pins-' + ++seq;
      async function post(body, options = {}) {
        const result = await control({ method: 'agent_message', operation_id: op(), topic_id,
          sender: 'person', body, source: 'topic', read: true, ...options });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      }
      const body = ('Meet at the west gate at nine. Bring a water bottle and a light jacket. ' +
        'The route follows the lakeshore to the old lighthouse. We’ll stop for lunch at the grove, ' +
        'then take the footbridge back to the visitor center. The first bus leaves at eight. ' +
        'There’s room for two more people in the car if the bus is full.').slice(0, 300);
      assert.equal(body.length, 300);
      const root = await post(body);
      const name = 'Saturday hike';
      const named = await control({ method: 'stack_act', operation_id: op(), sender: actor,
        kind: 'stack.name', message_id: root, args: { name } });
      assert.equal(named.status, 'committed', JSON.stringify(named));
      await post('I can bring a map.', { reply_to: root });
      const child = await post('I’ll bring snacks.', { reply_to: root });
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);

      const card = id => page.locator('#messages .message-card[data-id="' + id + '"]:visible');
      const strip = page.locator('#topic-pins');
      const button = kind => strip.locator('.topic-pin-open').filter({ hasText: kind === 'message' ? 'Meet at the west gate' : name });
      const bar = page.locator('.message-bar:visible');
      const menu = page.locator('.message-menu-list:visible');
      const keys = menu.locator('[data-menu-key^=pin-]');
      const choice = kind => menu.locator('[data-menu-key=pin-' + kind + ']');
      const dismiss = async () => {
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
      };
      const show = async (action, id = root) => {
        const entry = card(id);
        const folded = entry.locator('.message-folded:visible');
        if (await folded.count()) await press(folded);
        const author = entry.locator('.message-author');
        await author.scrollIntoViewIfNeeded();
        if (phone) {
          if (!await entry.evaluate(el => el.classList.contains('lit')) || !await bar.count()) await author.tap();
        } else await author.hover();
        await press(bar.locator('[data-act=' + action + ']'));
        await menu.waitFor();
      };
      const checkMenu = async expected => {
        const offered = await keys.evaluateAll(buttons => buttons.map(button => ({
          name: button.getAttribute('aria-label') || button.textContent, text: button.textContent,
          key: button.dataset.menuKey, left: button.getBoundingClientRect().left,
          right: button.getBoundingClientRect().right, height: button.getBoundingClientRect().height,
        })));
        sample.menus ??= [];
        sample.menus.push(offered);
        assert.deepEqual(offered.map(choice => choice.name), expected);
        assert.ok(offered.every(choice => choice.left >= 0 && choice.right <= width && (!phone || choice.height >= 44)));
        assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      };
      const write = async (kind, pinned, action) => {
        const [response] = await Promise.all([
          page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === 'topic_pin.set'),
          action(),
        ]);
        const request = response.request().postDataJSON();
        const result = await response.json();
        assert.equal(result.status, 'committed', JSON.stringify(result));
        assert.equal(request.target.message_id, root);
        assert.deepEqual(request.args, { kind, pinned });
        await button(kind).waitFor({ state: pinned ? 'visible' : 'detached' });
        const summary = await control({ method: 'agent_view', actor, name: 'topic_pins', args: { topic_id } });
        const kinds = summary.pins.map(pin => pin.kind);
        assert.equal(kinds.includes(kind), pinned);
        assert.equal(await strip.locator('.topic-pin-open').count(), kinds.length);
        assert.ok(summary.pins.every(pin => pin.id === root && pin.root_id === root));
        sample.changes.push({ kind, pinned, kinds });
        return summary.pins;
      };
      const labels = ['Whole dossier', 'Cover card', 'This card'];
      await card(root).waitFor();
      await show('pin');
      await checkMenu(baseline ? labels.slice(0, 2) : labels);
      await snap('hover');
      await dismiss();
      await show('more');
      await checkMenu(baseline ? [] : labels);
      await snap('overflow');
      await dismiss();
      await show('more', child);
      await checkMenu(['Pin to top']);
      await dismiss();
      await show('more');
      await press(menu.locator('[data-menu-key=open-reader]'));
      await press(page.locator('#reader[open] #reader-menu'));
      await checkMenu(baseline ? [] : ['This message']);
      await snap('reader');
      if (!baseline) {
        for (const pinned of [true, false]) {
          await write('message', pinned, () => press(choice('message')));
          await press(page.locator('#reader[open] #reader-menu'));
          await menu.waitFor();
          await checkMenu(['This message']);
          assert.equal(await menu.locator('.palette-pair:has([data-menu-key=pin-message])').getAttribute('aria-label'),
            pinned ? 'Unpin' : 'Pin to top');
        }
      }
      await dismiss();
      await page.keyboard.press('Escape');
      await page.locator('#reader[open]').waitFor({ state: 'hidden' });

      if (!baseline) for (let round = 0; round < 2; round++) {
        await show('pin');
        await write('dossier', true, () => press(choice('dossier')));
        await show('more');
        await checkMenu(['Unpin whole dossier', 'Cover card', 'This card']);
        const [whole, single] = await write('message', true, () => press(choice('message')));
        assert.equal(whole.title, name);
        assert.equal(single.title, body.slice(0, 180));
        assert.equal(single.replies, 2);
        assert.equal(single.author_id, actor);
        const first = button('message');
        assert.equal(await first.getAttribute('aria-label'), 'You: ' + single.title + ', Message + 2 replies');
        const bounds = await first.locator('.topic-pin-title').evaluate(el => ({
          box: el.clientWidth, text: el.scrollWidth, right: el.getBoundingClientRect().right,
          overflow: getComputedStyle(el).overflow, height: el.clientHeight, fullHeight: el.scrollHeight,
        }));
        sample.bounds = bounds;
        assert.ok(bounds.right <= width && bounds.overflow === 'hidden' &&
          (bounds.text > bounds.box || bounds.fullHeight > bounds.height), JSON.stringify(bounds));
        await button('dossier').locator('[data-glyph=dossier-closed]').waitFor();
        await first.locator('[data-glyph=conversation]').waitFor();
        if (!round) {
          await strip.scrollIntoViewIfNeeded();
          await snap('both');
          for (const action of ['more', 'pin']) {
            await show(action);
            await checkMenu(['Unpin whole dossier', 'Cover card', 'Unpin this card']);
            await snap(action === 'pin' ? 'unpin-hover' : 'unpin');
            await dismiss();
          }
        }
        await press(first);
        const panel = strip.locator('.topic-pin-panel:visible');
        await panel.locator('[data-pin-message="' + root + '"]').waitFor();
        assert.equal(await panel.locator('[data-pin-message]').count(), 1);
        assert.ok((await panel.locator('[data-pin-message]').innerText()).includes(body));
        assert.equal(await panel.locator('.topic-pin-source').textContent(), '2 replies · Open in topic ›');
        if (!round) await snap('preview');
        await press(panel.locator('.topic-pin-fold'));
        await panel.waitFor({ state: 'hidden' });
        await press(button('dossier'));
        await panel.locator('[data-pin-message="' + child + '"]').waitFor();
        assert.equal(await panel.locator('[data-pin-message]').count(), 3);
        assert.equal(await first.getAttribute('aria-expanded'), 'false');
        await press(panel.locator('.topic-pin-fold'));
        await panel.waitFor({ state: 'hidden' });
        const order = round ? ['dossier', 'message'] : ['message', 'dossier'];
        for (const kind of order) {
          const remove = async () => {
            await show(kind === 'message' ? 'more' : 'pin');
            await write(kind, false, () => press(choice(kind)));
          };
          await remove();
          const undo = page.getByRole('button', { name: 'Undo', exact: true }).last();
          await undo.waitFor({ timeout: 2800 });
          if (!round && kind === 'message') await snap('undo');
          await write(kind, true, () => press(undo));
          await remove();
          if (kind === order[0]) assert.equal(await button(order[1]).count(), 1);
        }
      }
      assert.deepEqual(sample.errors, []);
      console.log(engine, variant, label, 'passed');
    } catch (error) {
      sample.failure = error.stack;
      console.error(label, error.message.slice(0, 650));
      await snap('error').catch(() => {});
    } finally {
      await context.close();
      fixture.stdin.end();
      sample.exit = await exit;
      sample.stderr = errors();
    }
  }
} finally {
  const version = browser.version();
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify({ source, engine, variant, version, results }, null, 2));
}
assert.ok(results.length && results.every(r => !r.failure && r.exit.code === 0 && !r.stderr), 'inspect report.json');
