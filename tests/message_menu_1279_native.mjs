import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
async function waitForClipboard(page, text) {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    if ((await page.evaluate(() => navigator.clipboard.readText())).includes(text)) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail('Clipboard did not contain ' + text);
}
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
    const receipt = await control({ ...request, operation_id: 'menus-1279-' + ++operation });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  async function setOneDossier(enabled) {
    const { authority, steady_dossier_order } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
    if (steady_dossier_order.enabled === enabled) return;
    const { authority_id, authority_epoch } = authority;
    const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: 'menus-1279-' + ++operation, kind: 'dossier_order.set',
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
        const topic = 'card-menu-' + key;
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes', participants: [agent] }] });
        const post = (sender, body, root) => commit({
          method: 'agent_message', topic_id: topic, sender, source: 'topic', body,
          ...(sender === agent ? { intent: 'tell', addressees: [actor] } : {}),
          ...(root ? { reply_to: root, reply_without_quote: 'A reply in the fixture.' } :
            { divergence_reason: 'A separate fixture dossier.' }),
        });
        const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
        const wikiReceipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
          v: 1, instance_id, operation_id: 'menus-1279-' + ++operation, kind: 'wiki.create',
          target: { topic_id: topic }, expected: { authority: { authority_id, authority_epoch } },
          args: { name: 'Field notebook ' + key, purpose: 'keeps' },
        }) })).json();
        assert.equal(wikiReceipt.status, 'committed', JSON.stringify(wikiReceipt));
        const trail = await post(agent, 'Trail map');
        const joined = await post(agent, 'Park opening');
        await post('person', 'Please confirm the opening time.', joined);
        await commit({ method: 'stack_act', kind: 'stack.join', sender: agent, message_id: trail, args: { into: joined } });
        await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: joined,
          args: { nature: 'Tracking', stands: 'Field work under way', waiting: [] } });
        const root = await post('person', 'My survey notes');
        await commit({ method: 'stack_act', kind: 'stack.name', sender: actor, message_id: root, args: { name: 'North ridge survey' } });
        const reply = await post(agent, 'The gate opens at nine.', root);
        const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
          hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
        await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        if (engine === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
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
        const press = locator => phone ? locator.tap() : locator.click();
        const capture = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
        const frame = id => page.locator('#messages > .reply-stack[data-dossier="' + id + '"]:visible').first();
        const card = id => page.locator('#messages .message-card[data-id="' + id + '"]:visible').first();
        const bar = page.locator('.message-bar:visible');
        const menu = page.locator('.message-menu-list:visible');
        const choice = id => menu.locator('[data-menu-key="' + id + '"]');
        const keys = () => menu.locator('button').evaluateAll(nodes => nodes.map(n => n.dataset.menuKey));
        const dismiss = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }); };
        const load = async (id, dossier = false) => {
          navigating = true;
          await page.goto(origin + '/?topic=' + topic + '&message=' + id + (dossier ? '&land=dossier' : '&land=only'));
          await page.locator('body[data-ready=true]').waitFor();
          const target = dossier ? frame(id) : card(id);
          await target.waitFor();
          await target.evaluate(node => new Promise(resolve => {
            node.scrollIntoView({ block: 'center', behavior: 'instant' });
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }));
          navigating = false;
          assert.equal(await page.locator('html').getAttribute('data-look'), look);
          assert.equal(await page.locator('#messages > [data-center-dossier]:visible').count(), Number(single));
        };
        const geometry = async () => {
          const size = await menu.evaluate(node => {
            const r = node.getBoundingClientRect();
            return { left: r.x, top: r.y, right: innerWidth - r.right, bottom: innerHeight - r.bottom,
              scroll: node.scrollHeight - node.clientHeight, overflow: node.scrollWidth - node.clientWidth };
          });
          assert.ok(Math.min(size.top, size.left, size.right, size.bottom) >= -1 && size.overflow <= 1, JSON.stringify(size));
          if (single) assert.ok(size.scroll <= 1, JSON.stringify(size));
          assert.equal(await menu.locator('button[title],button:not([aria-label])').count(), 0);
          return size;
        };
        const cardMenu = async (id, mine = false, split = false) => {
          const preview = card(id).locator('.message-preview');
          if (phone) {
            if (!await card(id).evaluate(el => el.classList.contains('lit')) || !await bar.count()) await preview.tap();
          } else await preview.hover();
          await bar.waitFor();
          const putAway = await card(id).evaluate(node => Boolean(node.closest('[data-center-dossier]')));
          const keepTool = bar.locator('[data-act=keep]');
          if (await keepTool.isVisible()) {
            assert.equal(await keepTool.getAttribute('aria-label'), putAway ? 'Put away' : 'Close · stays in Dossiers');
          }
          assert.equal(await bar.locator('button[title]').count(), 0);
          await press(bar.locator('[data-act=more]'));
          await menu.waitFor();
          const order = await keys();
          assert.deepEqual(order, ['reply', 'star',
            ...(mine ? ['Edit'] : ['Mark unread', 'Ask for update']), 'Copy Link', 'Copy text',
            ...(order.includes('keep-dossier') ? ['mark-done', 'keep-dossier'] : []),
            'Start a new dossier', 'Start a topic from this', 'open-reader',
            ...(id === root ? ['pin-dossier', 'pin-cover'] : []), 'pin-message', 'File to wiki…',
            ...(split ? ['split'] : []), ...(mine ? ['retract-message'] : [])]);
          assert.equal(await menu.locator('.palette-danger svg[data-glyph=trash]').count(), Number(mine));
          assert.equal(await menu.locator('.palette-icon.palette-danger').count(), 0);
          if (order.includes('keep-dossier')) {
            assert.equal(await choice('keep-dossier').getAttribute('data-menu-label'),
              (putAway ? 'Put away' : 'Close') + ' · or swipe right');
          }
          assert.equal(await menu.locator('[aria-label="Open in"] button').innerText(), 'Reader');
          assert.equal(await choice('File to wiki…').getAttribute('aria-label'), mine ? 'File to wiki…' : 'File its dossier to wiki…');
          assert.equal(await choice('File to wiki…').getAttribute('data-menu-keys'), '⌥K');
          assert.equal(await choice('File to wiki…').locator('svg[data-glyph=knowledge]').count(), 1);
          result.checks.push({ order, size: await geometry() });
        };
        const command = (kind, id) => page.waitForResponse(response => {
          if (response.url() !== origin + '/api/command') return false;
          const request = response.request().postDataJSON();
          return request.kind === kind && request.target.message_id === id;
        });
        try {
          await load(reply);
          await cardMenu(reply);
          await capture('reply');
          const wiki = page.getByRole('dialog', { name: 'File to wiki', exact: true });
          if (phone) await press(choice('File to wiki…'));
          else await page.keyboard.press('Alt+KeyK');
          await wiki.waitFor();
          await wiki.getByText(/North ridge survey/i).waitFor();
          await page.keyboard.press('Escape');
          await wiki.waitFor({ state: 'hidden' });
          if (engine === 'chromium') {
            for (const [key, value] of [['Copy Link', origin + '/?topic=' + topic + '&message=' + reply], ['Copy text', 'The gate opens at nine.']]) {
              await cardMenu(reply);
              await press(choice(key));
              await waitForClipboard(page, value);
            }
          }
          await cardMenu(reply);
          await press(choice('open-reader'));
          await page.locator('#reader[open]').waitFor();
          assert.match(await page.locator('#reader').innerText(), /The gate opens at nine/);
          await page.keyboard.press('Escape');
          await page.locator('#reader[open]').waitFor({ state: 'hidden' });
          await cardMenu(reply);
          const [starred] = await Promise.all([command('message.star', reply), press(choice('star'))]);
          assert.equal((await starred.json()).status, 'committed');
          await load(root);
          await cardMenu(root, true);
          assert.equal(await choice('star').getAttribute('aria-checked'), 'false', 'the starred reply stays independent');
          await capture('mine');
          await dismiss();
          if (!phone) {
            await card(root).locator('.message-preview').click({ button: 'right' });
            assert.deepEqual(await keys(), result.checks.at(-1).order);
            await dismiss();
          }
          await cardMenu(reply);
          const [updated] = await Promise.all([command('message.refresh', reply), press(choice('Ask for update'))]);
          assert.equal((await updated.json()).status, 'committed');
          await load(trail);
          await cardMenu(trail, false, true);
          await capture('joined');
          await dismiss();
          if (!phone) for (const [id, action] of [[root, 'open-tab'], [joined, 'open-window']]) {
            await load(id, true);
            const more = frame(id).locator(':scope > .stack-tools [data-tool=menu]');
            await more.focus();
            await more.click();
            assert.equal(await choice('split-sources').count(), Number(id === joined));
            await choice('floating-window').click();
            const floating = page.locator('#message-windows .message-window:visible');
            const windowMore = floating.locator('.message-window-header .message-window-more');
            await windowMore.click();
            await menu.waitFor();
            assert.deepEqual(await menu.locator('[aria-label="Open in"] button').allTextContents(), ['Tab','Window']);
            assert.equal(await choice('split-sources').count(), Number(id === joined));
            result.checks.push({ action, order: await keys(), size: await geometry() });
            await capture(action);
            if (engine === 'chromium' && id === joined) {
              await choice('Copy text').click();
              await waitForClipboard(page, 'Field work under way');
              await windowMore.click();
            }
            const [opened] = await Promise.all([context.waitForEvent('page', { timeout: 6500 }), choice(action).click()]);
            await opened.waitForURL(origin + '/?topic=' + topic + '&message=' + id + '&land=dossier');
            assert.equal(await opened.evaluate(() => window.opener), null);
            await floating.waitFor({ state: 'hidden' });
            await opened.close();
          }
          await load(trail);
          await cardMenu(trail, false, true);
          const [split] = await Promise.all([command('stack.join', trail), press(choice('split'))]);
          assert.equal(split.request().postDataJSON().args.into, null);
          assert.equal((await split.json()).status, 'committed');
          assert.deepEqual(result.errors, []);
          console.log(key, 'passed');
        } catch (error) {
          result.failure = String(error);
          console.error(key, result.errors, await keys());
          await capture('failure').catch(() => {});
          throw error;
        } finally { await context.close(); }
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, results }, null, 2) + '\n');
}
