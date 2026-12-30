import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const menuOrder = [
  'reply', 'star', 'Mark read', 'Mark unread', 'Ask for update', 'Edit', 'Copy Link', 'Copy text',
  'mark-done', 'aside', 'keep-dossier', 'Snooze', 'Withdraw question',
  'Start a new dossier', 'Start a topic from this', 'floating-window', 'open-tab', 'open-window', 'open-reader',
  'dossier-view-cards', 'dossier-view-chat', 'pin-dossier', 'pin-cover', 'pin-message', 'Tags…', 'File to wiki…',
  'Move dossier to a new topic', 'Move to topic…', 'cover-refresh',
];
async function checkMenuOrder(menu, required, destructive) {
  const keys = await menu.locator('button').evaluateAll(nodes => nodes.map(node => node.dataset.menuKey));
  assert.deepEqual(keys.filter(key => menuOrder.includes(key)), menuOrder.filter(key => keys.includes(key)));
  const lastOrdered = keys.findLastIndex(key => menuOrder.includes(key));
  assert.ok(keys.slice(0, lastOrdered + 1).every(key => menuOrder.includes(key)), keys.join(' | '));
  for (const key of required) assert.ok(keys.includes(key), key + ' is missing from ' + keys.join(' | '));
  assert.deepEqual(keys.slice(keys.length - destructive.length), destructive);
  assert.deepEqual(await menu.locator('.palette-danger').evaluateAll(nodes =>
    nodes.map(node => node.dataset.menuKey)), destructive);
  assert.equal(await menu.locator('.palette-icon.palette-danger').count(), 0);
  assert.equal(await menu.locator('.palette-danger svg[data-glyph=trash]').count(), destructive.length);
  if (destructive.length) {
    await menu.page().keyboard.press('End');
    const focused = menu.locator('button:focus');
    assert.equal(await focused.getAttribute('data-menu-key'), destructive.at(-1));
    assert.notEqual(await focused.evaluate(node => getComputedStyle(node).color),
      await menu.evaluate(node => getComputedStyle(node).color), 'a focused destructive action keeps its alert color');
    await menu.evaluate(node => { node.scrollTop = 0; });
  }
  return keys;
}
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  let operation = 0;
  const commit = async request => {
    const receipt = await control({ ...request, operation_id: 'menus-1278-' + ++operation });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  async function setOneDossier(enabled) {
    const { authority, steady_dossier_order } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
    if (steady_dossier_order.enabled === enabled) return;
    const { authority_id, authority_epoch } = authority;
    const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: 'menus-1278-' + ++operation, kind: 'dossier_order.set',
      target: {}, expected: { authority: { authority_id, authority_epoch }, order_revision: steady_dossier_order.revision },
      args: { enabled },
    }) })).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const single of [false, true]) {
    await setOneDossier(single);
    for (const width of [1440, 390]) {
      for (const look of ['black', 'paper']) {
        const phone = width === 390, key = [single ? 'one' : 'full', width, look].join('-');
        if (only && key !== only) continue;
        const topic = 'dossier-menu-' + key;
        const [created] = await control({ method: 'navigation_topics',
          topics: [{ id: topic, title: 'Field work', participants: [agent] }] });
        const singleton = created.result.message_id;
        const post = (sender, body, root) => commit({
          method: 'agent_message', topic_id: topic, sender, source: 'topic', body,
          ...(sender === agent ? { intent: 'tell', addressees: [actor] } : {}),
          ...(root ? { reply_to: root, reply_without_quote: 'A reply in the fixture.' } :
            { divergence_reason: 'A separate fixture dossier.' }),
        });
        const own = await post('person', 'My survey notes');
        const otherReply = await post(agent, 'A reply to my survey notes', own);
        const other = await post(agent, 'The field report');
        const ownReply = await post('person', 'A reply to the field report', other);
        await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: other,
          args: { nature: 'Tracking', stands: 'Field work under way', waiting: [] } });
        const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
          reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
        await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        const result = { key, checks: [], errors: [], navigationCancellations: [] };
        results.push(result);
        let navigating = false;
        const departingReads = new Set(['/api/view', '/api/command'].flatMap(path => {
          const url = origin + path;
          return [url, url.slice('http:/'.length)].map(address => address + ' due to access control checks.');
        }));
        page.on('pageerror', error => {
          if (engine === 'webkit' && navigating && (
            departingReads.has(error.message) ||
            departingReads.has(error.message.replace('Fetch API cannot load ', ''))
          )) result.navigationCancellations.push(error.message);
          else result.errors.push(error.message);
        });
        const activate = locator => phone ? locator.tap() : locator.click();
        const frame = id => page.locator('#messages > .reply-stack[data-dossier="' + id + '"]:visible').first();
        const bar = id => frame(id).locator(':scope > .stack-tools');
        const more = id => bar(id).locator('[data-tool=menu]');
        const menu = page.getByRole('menu', { name: 'This dossier', exact: true });
        const choice = name => menu.getByRole('menuitem', { name, exact: true });
        function command(kind, id) {
          return page.waitForResponse(response => {
            if (response.url() !== origin + '/api/command') return false;
            const request = response.request().postDataJSON();
            return request.kind === kind && request.target.message_id === id;
          });
        }
        async function load(id) {
          navigating = true;
          await page.goto(origin + '/?topic=' + topic + '&message=' + id + '&land=dossier');
          await page.locator('body[data-ready=true]').waitFor();
          await frame(id).waitFor();
          if (single && !phone)
            await page.locator('#inline-center-dossier-reply textarea:visible').first().waitFor();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          navigating = false;
          assert.equal(await page.locator('html').getAttribute('data-look'), look);
          assert.equal(await frame(id).evaluate(node => node.hasAttribute('data-center-dossier')), single);
        }
        async function open(id) {
          if (phone) {
            const card = frame(id).locator('.dossier-cover:visible, .message-card:visible').first();
            await card.focus();
          } else {
            if (!await more(id).isVisible()) await page.getByRole('heading', { name: 'Field work', exact: true }).click();
            await more(id).focus();
          }
          await activate(more(id));
          await menu.waitFor();
        }
        async function check(id, mine) {
          await load(id);
          await open(id);
          assert.deepEqual(await bar(id).locator('button:visible:not([data-tool=update])').evaluateAll(nodes =>
            nodes.map(node => [node.dataset.tool, node.getAttribute('aria-label'), node.hasAttribute('title')])), [
            ['reply', 'Reply', false], ['archive', 'Archive', false],
            ['menu', 'More for this dossier', false], ['keep', single ? 'Put away' : 'Close · stays in Dossiers', false],
          ]);
          assert.deepEqual(await menu.locator('.palette-marks button').evaluateAll(nodes => nodes.map(node => node.dataset.menuKey)),
            mine ? ['star', 'Edit', 'Copy Link', 'Copy text'] :
              ['star', 'Mark unread', 'Copy Link', 'Copy text']);
          const coverAction = mine ? 'Ask for a cover' : 'Update cover';
          assert.equal(await choice(coverAction).count(), 1);
          assert.equal(await choice(coverAction).locator('svg').getAttribute('data-glyph'), mine ? 'coverplus' : 'refresh');
          assert.equal(await choice('Retract').count() + await choice('Unsend').count(), Number(mine));
          assert.equal(await menu.locator('button[title]').count(), 0);
          const labels = await menu.locator('button').evaluateAll(nodes => nodes.map(node => node.dataset.menuLabel));
          assert.ok(!labels.includes('Split back out…'), 'replies alone do not make a joined dossier');
          await checkMenuOrder(menu, ['reply', 'mark-done', 'aside', 'keep-dossier', 'Start a new dossier',
            'Start a topic from this', 'open-tab', 'open-window', 'dossier-view-cards', 'dossier-view-chat', 'Tags…', 'File to wiki…',
            'Move dossier to a new topic', 'Move to topic…', 'cover-refresh'],
          mine ? ['trash', 'retract-opening'] : ['trash']);
          const keep = menu.locator('[data-menu-key=keep-dossier]');
          assert.equal(await keep.getAttribute('data-menu-label'), (single ? 'Put away' : 'Close') + ' · or swipe right');
          assert.equal(await keep.getAttribute('data-menu-keys'), '⌘→');
          const pinWraps = await menu.locator('.palette-pin-choices').evaluateAll(groups => groups.some(group => {
            const words = group.previousElementSibling.getBoundingClientRect();
            const choices = group.getBoundingClientRect();
            return words.bottom <= choices.top || choices.bottom <= words.top;
          }));
          assert.equal(pinWraps, false, 'the pin choices fit beside their label at this width');
          assert.equal(await menu.locator('.palette-keys').count(), Number(!single && !phone));
          assert.equal(await menu.locator('.palette-rows button[data-menu-key=moves]').count(), Number(!single && phone));
          assert.equal(await menu.locator('[data-menu-key=aside]').getAttribute('data-menu-keys'), '⌃⌘→');
          assert.equal(await menu.locator('[data-menu-key="File to wiki…"] svg[data-glyph=knowledge]').count(), 1);
          assert.equal(await choice('Open in Reader').count(), 0);
          assert.equal(await choice('Floating window').count(), Number(!phone));
          const geometry = await menu.evaluate(node => ({
            scroll: node.scrollHeight - node.clientHeight, top: node.getBoundingClientRect().top,
            bottom: node.getBoundingClientRect().bottom,
          }));
          assert.ok(geometry.top >= 0 && geometry.bottom <= 900.5, JSON.stringify(geometry));
          if (single) assert.ok(geometry.scroll <= 1, 'The one-dossier menu fits: ' + JSON.stringify(geometry));
          result.checks.push({ mine, geometry, labels });
          await page.screenshot({ path: join(out, key + (mine ? '-own' : '-other') + '.png') });
          if (!phone && mine) {
            await page.keyboard.press('Escape');
            await page.screenshot({ path: join(out, key + '-bar.png') });
            await open(id);
          }
        }
        async function checkCard(dossier, id, mine) {
          await load(dossier);
          const card = frame(dossier).locator('.message-card[data-id="' + id + '"]');
          const more = page.locator('.message-bar:visible [data-act=more]');
          if (phone) {
            if (!await card.evaluate(node => node.classList.contains('lit')) || !await more.isVisible()) {
              await card.tap({ position: { x: 8, y: 8 } });
            }
          } else await card.locator('.message-preview').hover();
          await activate(more);
          const cardMenu = page.getByRole('menu', { name: 'This message', exact: true });
          await cardMenu.waitFor();
          const keys = await checkMenuOrder(cardMenu, ['reply', 'star', 'mark-done', 'keep-dossier',
            'Start a new dossier', 'Start a topic from this', 'open-reader', 'pin-message', 'File to wiki…'], mine ? ['retract-message'] : []);
          const keep = cardMenu.locator('[data-menu-key=keep-dossier]');
          assert.equal(await keep.getAttribute('data-menu-label'), (single ? 'Put away' : 'Close') + ' · or swipe right');
          assert.equal(await keep.getAttribute('data-menu-keys'), '⌘→');
          assert.equal(await cardMenu.locator('[data-menu-key=mark-done]').getAttribute('data-menu-keys'), '⇧⌘→');
          result.checks.push({ card: mine ? 'own message' : 'another message', keys });
          await page.screenshot({ path: join(out, key + (mine ? '-own-card' : '-other-card') + '.png') });
          await page.keyboard.press('Escape');
        }
        async function expectReadOnly(id) {
          await bar(id).locator('[data-tool=reply]').waitFor({ state: 'hidden' });
          await open(id);
          assert.equal(await choice('Reply').count(), 0);
          assert.equal(await choice('File to wiki…').count(), 0);
          assert.ok(await menu.locator('[role=separator]').count() >= 2);
        }
        try {
          await checkCard(other, ownReply, true);
          await checkCard(own, otherReply, false);
          await check(own, true);
          await page.keyboard.press('Escape');
          await check(other, false);
          if (!phone && look === 'black') {
            const wiki = page.getByRole('dialog', { name: 'File to wiki', exact: true });
            await page.keyboard.press('Alt+KeyK');
            await wiki.waitFor();
            await page.keyboard.press('Escape');
            await open(other);
            await page.keyboard.press('Escape');
            await more(other).focus();
            await page.keyboard.press('Alt+KeyK');
            await wiki.waitFor();
            await page.keyboard.press('Escape');
            result.checks.push('File to wiki shortcut from the menu and focused dossier');
            const row = page.locator('#things button[data-open-dossier="' + other + '"]:visible').first();
            await row.click({ button: 'right' });
            await menu.waitFor();
            assert.equal(await choice('Window').count(), 1);
            assert.equal(await menu.locator('[data-menu-key=aside]').getAttribute('data-menu-keys'), '⌃⌘→');
            assert.equal(await menu.locator('[data-menu-key=move-up]').count(), 1);
            assert.equal(await choice('Floating window').isEnabled(), true);
            await activate(choice('Floating window'));
            const fromDock = page.locator('#message-windows [data-window-cover="' + other + '"]:visible').first();
            await fromDock.waitFor();
            await activate(fromDock.locator('.message-window-close'));
            await fromDock.waitFor({ state: 'hidden' });
            await open(other);
            result.checks.push('Dock menu retains Dock moves and opens the covered dossier in a floating window');
            for (const name of ['Tab', 'Window']) {
              const [opened] = await Promise.all([context.waitForEvent('page'), activate(choice(name))]);
              await opened.waitForURL(origin + '/?topic=' + topic + '&message=' + other + '&land=dossier');
              result.checks.push({ [name]: opened.url() });
              await opened.close();
              await open(other);
            }
            await activate(choice('Floating window'));
            const floating = page.locator('#message-windows .message-window:visible');
            await floating.waitFor();
            await activate(floating.locator('.message-window-close'));
            await floating.waitFor({ state: 'hidden' });
            result.checks.push('Floating window');
            await load(other);
            await open(other);
            const [refresh] = await Promise.all([command('stack.cover_refresh', other),
              activate(choice('Update cover'))]);
            assert.equal((await refresh.json()).status, 'committed');
            const next = single && await post(agent, 'Unread survey awaits');
            if (next) await page.locator('#things button[data-open-dossier="' + next + '"]').waitFor();
            await open(other);
            const [archived] = await Promise.all([command('stack.aside', other), page.keyboard.press('Control+Meta+ArrowRight')]);
            assert.equal((await archived.json()).status, 'committed');
            assert.equal(Boolean(archived.request().postDataJSON().args.keep), false);
            if (single) {
              await frame(other).waitFor({ state: 'hidden' });
              await frame(next).waitFor();
              await frame(next).locator('.stack-head:focus').waitFor();
              const [nextArchived] = await Promise.all([command('stack.aside', next),
                page.keyboard.press('Control+Meta+ArrowRight')]);
              assert.equal((await nextArchived.json()).status, 'committed');
              await frame(next).waitFor({ state: 'hidden' });
            }
            result.checks.push('Cover refresh and Archive shortcut');
            await load(own);
            if (single) {
              await bar(own).locator('[data-tool=keep]').focus();
              await activate(bar(own).locator('[data-tool=keep]'));
              await frame(own).waitFor({ state: 'hidden' });
              await load(own);
              const archive = bar(own).locator('[data-tool=archive]');
              await archive.focus();
              const [archivedByBar] = await Promise.all([command('stack.aside', own), activate(archive)]);
              assert.equal((await archivedByBar.json()).status, 'committed');
              await frame(own).waitFor({ state: 'hidden' });
              await load(singleton);
              await page.evaluate(() => document.activeElement.blur());
              const [archivedFromPage] = await Promise.all([command('stack.aside', singleton),
                page.keyboard.press('Control+Meta+ArrowRight')]);
              assert.equal((await archivedFromPage.json()).status, 'committed');
              await page.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
              result.checks.push('Archive advances from the bar, menu, focused title and page keyboard');
            } else {
              await open(own);
              const [kept] = await Promise.all([command('stack.aside', own),
                activate(choice('Close · or swipe right'))]);
              assert.equal((await kept.json()).status, 'committed');
              assert.equal(kept.request().postDataJSON().args.keep, true);
              await load(singleton);
              await open(singleton);
              assert.equal(await choice('Rename').count(), 1);
              await activate(choice('Rename'));
              await frame(singleton).locator('.stack-rename-input').waitFor();
              await page.keyboard.press('Escape');
              const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
              const archivedTopic = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
                v: 1, instance_id, operation_id: 'menus-1278-' + ++operation, kind: 'topic.update',
                target: { topic_id: topic }, expected: { authority: { authority_id, authority_epoch }, topic_fields: { archived: false } },
                args: { archived: true },
              }) })).json();
              assert.equal(archivedTopic.status, 'committed');
              await load(singleton);
              await expectReadOnly(singleton);
              result.checks.push('Unframed opening renames and archived topic removes Reply');
            }
            result.checks.push(single ? 'Put away advances the center' : 'Close saves a kept dossier');
          }
          assert.deepEqual(result.errors, []);
        } catch (error) {
          result.failure = String(error);
          await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
          throw error;
        } finally {
          await context.close();
        }
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, results }, null, 2) + '\n');
}
