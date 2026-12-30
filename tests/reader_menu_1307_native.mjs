// Real Reader, isolated Core. Run with the same browser environment as the dossier menu check.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { routeHref } from '../web/topic-navigation.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'reader-field-work';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field work', participants: [agent] }] });
  const note = await control({ method: 'agent_page', topic_id: topic, operation_id: 'reader-notebook', item_id: 'field-notes',
    title: 'Field notes', body: 'An example Notebook page for the survey.' });
  assert.equal(note.status, 'committed', JSON.stringify(note));
  let op = 0;
  const post = async (sender, body, root) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'reader-menu-' + ++op,
      topic_id: topic, sender, source: 'topic', body,
      ...(sender === agent ? { intent: 'tell', addressees: [actor] } : {}),
      ...(root ? { reply_to: root, reply_without_quote: 'A reply in the fixture.' } :
        { divergence_reason: 'A separate fixture dossier.' }) });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, key = width + '-' + look;
    if (only && key !== only) continue;
    const root = await post('person', 'Field report for the west trail');
    const other = await post(agent, 'The west trail was open when we arrived.', root);
    const own = await post('person', 'I will check the northern entrance tomorrow.', root);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    let page, menu;
    const result = { key, checks: [], errors: [] };
    results.push(result);
    const visit = async url => {
      if (page) await page.close();
      page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => result.errors.push(String(error)));
      menu = page.locator('#reader .reader-palette');
      await page.goto(url);
    };
    const press = target => phone ? target.tap() : target.click();
    const choice = name => menu.locator('[data-menu-key="' + name + '"]');
    const show = async () => { await press(page.locator('#reader-menu')); await menu.waitFor(); };
    const read = async message => {
      await visit(origin + routeHref({ kind: 'topic', id: topic, message }));
      await page.locator('#reader[open] #source-body > span').first().waitFor();
      await page.locator('body[data-ready=true]').waitFor();
      await show();
    };
    try {
      for (const [name, message] of [['other', other], ['own', own], ['opening', root]]) {
        await read(message);
        const state = await menu.evaluate(el => ({
          keys: [...el.querySelectorAll('button')].map(button => button.dataset.menuKey),
          labels: [...el.querySelectorAll('button')].map(button => button.dataset.menuLabel),
          sheet: el.classList.contains('menu-sheet'), bounds: el.getBoundingClientRect().toJSON(),
          overflow: el.scrollWidth - el.clientWidth, theme: document.documentElement.dataset.look,
          focus: document.activeElement.dataset.menuKey,
        }));
        result[name] = state;
        console.log(key, name, state.keys.join(', '));
        await page.screenshot({ path: join(out, key + '-' + name + '.png') });
        assert.equal(state.theme, look);
        assert.equal(state.sheet, phone);
        assert.equal(state.focus, 'reply');
        assert.ok(state.bounds.left >= -1 && state.bounds.right <= width + 1 && state.overflow <= 1);
        assert.ok(!state.labels.some(label => ['Mark topic done', 'Archive topic'].includes(label)));
        assert.equal(await menu.getByRole('group', { name: 'Pin to top' }).count(), 1);
        assert.ok(await choice('pin-message').isEnabled());
        const expected = ['reply', ...(name === 'other' ? [] : ['retract-message']), 'star',
          ...(name === 'other' ? ['Mark unread', 'Ask for update'] : ['Edit']), 'Copy Link', 'Copy text',
          ...(phone ? [] : ['floating-window']), 'open-tab', 'open-window',
          'pin-message',
          'Start a new dossier', 'Start a topic from this', 'File to wiki…', ...(phone ? [] : ['layout-wide', 'layout-stacked']),
          'reader-above', 'reader-below', 'reader-close', ...(phone ? [] : ['reader-reply']), 'fold'];
        assert.deepEqual(state.keys, expected);
        assert.equal(await choice('File to wiki…').getAttribute('data-menu-keys'), '⌥K');
        assert.equal(await choice('File to wiki…').getAttribute('data-menu-label'),
          name === 'opening' ? 'File to wiki…' : 'File its dossier to wiki…');
        assert.deepEqual(await menu.locator('.palette-keys kbd').allTextContents(), phone ? [] : ['↑', '↓', 'esc', '⌘↵', 'x']);
        if (phone) {
          assert.equal(await menu.locator('.palette-keys, .menu-keys:not([aria-hidden=true])').count(), 0);
          assert.equal(await choice('reader-close').innerText(), 'Close Reader');
        }
        assert.equal(await menu.locator('[data-menu-key^="layout-"]').count(), phone ? 0 : 2);
        assert.equal(await choice('floating-window').count(), phone ? 0 : 1);
        if (name === 'other' && !phone) {
          const current = await page.locator('#reader').getAttribute('data-layout');
          assert.equal(await choice('layout-' + current).getAttribute('aria-pressed'), 'true');
          const otherShape = current === 'wide' ? 'stacked' : 'wide';
          await press(choice('layout-' + otherShape));
          await page.waitForSelector('#reader[data-layout=' + otherShape + ']');
          await show();
          await press(choice('layout-' + current));
          await page.waitForSelector('#reader[data-layout=' + current + ']');
          await show();
        }
        await press(choice('reader-close'));
        await page.locator('#reader[open]').waitFor({ state: 'detached' });
        result.checks.push(name);
      }
      const dossier = page.getByRole('menu', { name: 'This dossier', exact: true });
      const frame = page.locator(`#messages > .reply-stack[data-dossier="${root}"]:visible`).first();
      const more = frame.locator(':scope > .stack-tools [data-tool=menu]');
      await (phone ? frame.locator('.dossier-cover:visible, .message-card:visible').first() : more).focus();
      await press(more);
      await dossier.waitFor();
      const dossierKeys = await dossier.locator('[data-menu-key]').evaluateAll(nodes => nodes.map(node => node.dataset.menuKey));
      for (const action of ['mark-done', 'aside', 'trash', 'Tags…', 'pin-dossier', 'pin-cover',
        'Move dossier to a new topic', 'Move to topic…']) assert.ok(dossierKeys.includes(action), action);
      await page.keyboard.press('Escape');
      await dossier.waitFor({ state: 'hidden' });
      result.checks.push('dossier actions');
      if (!phone && look === 'black') {
        await press(page.locator('#topic-menu'));
        await page.getByText('Mark Done', { exact: true }).filter({ visible: true }).first().waitFor();
        await page.getByText('Archive', { exact: true }).filter({ visible: true }).first().waitFor();
        await page.keyboard.press('Escape');
        result.checks.push('topic header');
      }
      await visit(origin + '/?topic=' + topic + '&page=field-notes&revision=1');
      await page.locator('#reader[open] #reader-title').filter({ hasText: 'Field notes' }).waitFor();
      await press(page.locator('#reader-menu'));
      const notebook = page.getByRole('menu', { name: 'This page' });
      await notebook.waitFor();
      await page.screenshot({ path: join(out, key + '-notebook.png') });
      assert.equal(await menu.count(), 0);
      assert.equal(await notebook.getByRole('menuitem', { name: /Copy link to Revision 1/i }).count(), 1);
      result.checks.push('notebook');
      const command = async (kind, id, activate) => {
        const [receipt] = await Promise.all([page.waitForResponse(response => {
          if (response.url() !== origin + '/api/command') return false;
          const request = response.request().postDataJSON();
          return request.kind === kind && request.target.message_id === id;
        }), activate()]);
        const answer = await receipt.json();
        assert.equal(answer.status, 'committed', JSON.stringify(answer));
        return receipt.request().postDataJSON().args;
      };
      await read(other);
      for (const pinned of [true, false]) {
        const args = await command('topic_pin.set', other, () => press(choice('pin-message')));
        assert.deepEqual(args, { kind: 'message', pinned });
        await page.waitForFunction(count => document.querySelectorAll('#topic-pins .topic-pin-open').length === count, Number(pinned));
        await show();
      }
      result.checks.push('pin and unpin reply');
      const lifecycle = [];
      page.on('request', request => {
        if (request.url() === origin + '/api/command' && ['stack.aside', 'stack.trash'].includes(request.postDataJSON().kind))
          lifecycle.push(request.postDataJSON().kind);
      });
      const wiki = page.getByRole('dialog', { name: 'File to wiki', exact: true });
      for (const open of [true, false]) {
        if (!open) await page.locator('#reader-menu').focus();
        for (const key of ['Meta+ArrowRight', 'Shift+Meta+ArrowRight', 'Control+Meta+ArrowRight', 'Meta+Backspace', 'Alt+KeyT'])
          await page.keyboard.press(key);
        assert.equal(await page.locator('#reader[open]').count(), 1);
        assert.equal(await page.locator('#reader .dossier-tag-picker').count(), 0);
        assert.equal(await menu.count(), Number(open));
        const [filing] = await Promise.all([page.waitForRequest(request => request.url() === origin + '/api/view' &&
          request.postDataJSON().name === 'wiki_dossier_wikis'), page.keyboard.press('Alt+KeyK')]);
        assert.equal(filing.postDataJSON().args.message_id, root);
        await wiki.waitFor();
        await page.keyboard.press('Escape');
        await wiki.waitFor({ state: 'hidden' });
      }
      assert.deepEqual(lifecycle, []);
      await page.locator('#reader-menu').focus();
      const fold = () => command('message.fold', other, () => page.keyboard.press('x'));
      assert.equal((await fold()).folded, true);
      await show();
      assert.equal((await fold()).folded, false);
      await show();
      await page.keyboard.press('Meta+Enter');
      await page.locator('#writing-body:focus').waitFor();
      await page.locator('#reader-menu').focus();
      await page.keyboard.press('Escape');
      await page.locator('#reader[open]').waitFor({ state: 'detached' });
      result.checks.push('only message shortcuts, filing the public dossier, Escape closes Reader');
      if (!phone) {
        await read(other);
        await press(choice('floating-window'));
        const floating = page.locator('#message-windows [data-floating-entry][data-id="' + other + '"]');
        await floating.waitFor();
        assert.equal(await page.locator('#reader[open]').count(), 0);
        await press(page.locator('.message-window-close:visible').first());
        result.checks.push('floating reply');
        await read(own);
        await page.keyboard.press('Escape');
        const writing = page.locator('#writing-body');
        await writing.focus();
        await page.keyboard.press('Meta+ArrowRight');
        assert.equal(await page.locator('#reader[open]').count(), 1);
        // WebKit selects a word on right-click over text. With a selection
        // the browser owns that gesture, so use the blank message surface.
        await page.locator('#source-body').click({ button: 'right', position: { x: 8, y: 4 } });
        await menu.waitFor();
        await press(choice('Edit'));
        await page.locator('#message-edit-field').waitFor();
        result.checks.push('writing guard and context menu Edit');
      }
      assert.deepEqual(result.errors, []);
    } catch (error) {
      console.error(key, result.errors, (await page.locator('#reader').innerText()).slice(0, 260));
      await page.screenshot({ path: join(out, key + '-failure.png') });
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, results }, null, 2) + '\n');
}
