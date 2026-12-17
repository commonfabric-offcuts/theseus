import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const baseline = process.argv.includes('--baseline');
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];
try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) {
    const phone = width === 390, key = width + '-' + look;
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const capture = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    try {
      const { origin, actor, agent } = await control({ method: 'ready' });
      const topic = 'return-trip';
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
      let operation = 0;
      const commit = async command => {
        const receipt = await control({ ...command, operation_id: 'field-' + ++operation });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result;
      };
      const post = async (body, options = {}) => (await commit({ method: 'agent_message', topic_id: topic, sender: agent,
        source: 'topic', read: true, divergence_reason: 'Independent field notes.', body, ...options })).message_id;
      const source = await post('Trail map', { join: true });
      const root = await post('Park opening');
      await post('The gate opens at nine.', { reply_to: root, reply_without_quote: 'The opening time.' });
      const stack = id => page.locator('#messages .reply-stack[data-dossier="' + id + '"]:visible');
      const tools = id => stack(id).locator(':scope > .stack-tools');
      const press = locator => phone ? locator.tap() : locator.click();
      const menu = page.locator('.message-menu-list:visible');
      const choice = id => menu.locator('[data-menu-key="' + id + '"]');
      const dismiss = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }); };
      const reveal = async id => {
        await stack(id).evaluate(node => node.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
        if (!phone) await stack(id).hover();
        else if (await tools(id).locator('[data-tool=menu]').evaluate(el => getComputedStyle(el).opacity === '0'))
          await stack(id).locator('.message-card:visible .message-author').first().tap({ position: { x: 260, y: 10 } });
        // A moving anchor dismisses its menu. Let focus and the Dock settle first.
        await tools(id).evaluate(node => new Promise(resolve => {
          let last, stable = 0;
          const frame = () => {
            const top = node.getBoundingClientRect().top;
            stable = top === last ? stable + 1 : 0;
            last = top;
            if (stable >= 6) resolve(); else requestAnimationFrame(frame);
          };
          frame();
        }));
      };
      const inspect = async (name, joined, floating = false) => {
        await reveal(root);
        if (floating) {
          await press(tools(root).locator('[data-tool=menu]'));
          await press(choice('floating-window'));
        }
        const panel = page.locator('.message-window:visible');
        await press(floating ? panel.locator('.message-window-actions .message-window-more') : tools(root).locator('[data-tool=menu]'));
        await menu.waitFor();
        await choice('reply').waitFor();
        const picker = choice('split-sources');
        assert.equal(await picker.count(), Number(baseline || joined), key + ' ' + name);
        if (joined) {
          assert.equal(await menu.getByRole('menuitem', { name: 'Split back out…', exact: true }).count(), 1);
          if (!baseline) assert.equal(await picker.getAttribute('title'), null);
          await picker.scrollIntoViewIfNeeded();
        }
        await capture(name);
        if (floating || !joined) await dismiss();
        if (floating) await press(panel.locator('.message-window-close'));
      };
      const joinAndRefresh = async button => {
        // A card can move optimistically before the commit or its position redraw.
        const [receipt, positions] = await Promise.all([
          page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'stack.join'),
          page.waitForResponse(r => r.url().endsWith('/api/view') && r.request().postDataJSON()?.name === 'stack_positions'),
          press(button),
        ]);
        assert.equal((await receipt.json()).status, 'committed');
        await positions.finished();
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      };
      const split = async revision => {
        await press(choice('split-sources'));
        await joinAndRefresh(choice('split:' + source));
        if (revision === 2) await stack(source).waitFor();
        const { acts } = await control({ method: 'acts_as', topic_id: topic, reader: actor });
        const current = acts.items.find(row => row.message_id === source).acts;
        assert.equal(current.joined, null);
        assert.equal(current.join_revision, revision);
      };
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await inspect('ordinary', false);
      if (!phone) await inspect('floating-ordinary', false, true);
      await reveal(source);
      await press(tools(source).locator('[data-tool=menu]'));
      if (phone) await press(choice('join-up'));
      else await choice('join-up').press('Enter');
      await joinAndRefresh(choice('confirm-join'));
      await stack(source).waitFor({ state: 'hidden' });
      if (!phone) await inspect('floating-joined', true, true);
      await inspect('joined', true);
      await split(2);
      await inspect('split', false);
      if (!phone) await inspect('floating-split', false, true);
      await commit({ method: 'stack_act', sender: agent, kind: 'stack.join', message_id: source, args: { into: root } });
      await stack(source).waitFor({ state: 'hidden' });
      const single = page.getByRole('button', { name: 'One dossier at a time' });
      if (!await single.isVisible()) await press(page.locator('#things-open'));
      await press(single);
      const close = page.locator('#things-close:visible');
      if (await close.isVisible()) await press(close);
      await page.locator('#messages[data-single-dossier-view]').waitFor();
      const dockRow = page.locator('button[data-open-dossier="' + root + '"]:visible').first();
      if (!await dockRow.isVisible()) await press(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first());
      await press(dockRow);
      await inspect('joined-again', true);
      await split(4);
      await inspect('split-again', false);
      assert.deepEqual(errors, []);
      results.push({ key, joinedAndSplit: 2, floating: !phone, emptyPickerVisible: baseline });
      console.log('PASS', key);
    } catch (error) {
      await capture('failure');
      console.error(key, await page.locator(".message-menu-list").allTextContents(), errors);
      throw error;
    } finally {
      await context.close();
      fixture.stdin.end();
      await exit;
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version: browser.version(), results }, null, 2));
}
