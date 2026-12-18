import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', ...only] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [], errors = [];
let browser, page;
try {
  const { origin, actor, agent, instance_id, token } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  // Enable before navigation. Rendering all dossiers first can read the
  // grouped notices before this test has a chance to advance to them.
  const { steady_dossier_order: preference } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
  const enabled = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set', target: {},
    expected: { authority: { authority_id, authority_epoch }, order_revision: preference.revision }, args: { enabled: true },
  }) })).json();
  assert.equal(enabled.status, 'committed', JSON.stringify(enabled));
  const prepare = async (message_id, kind, args) => {
    const expected = { authority: { authority_id, authority_epoch },
      [kind === 'stack.aside' ? 'aside_revision' : 'star_revision']: 0 };
    const saved = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: randomUUID(), target: { message_id }, kind, expected, args,
    }) })).json();
    assert.equal(saved.status, 'committed', JSON.stringify(saved));
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const label = 'Open the trail · Mark done';
  const center = id => page.locator(`#messages [data-center-dossier][data-dossier="${id}"]:visible`);
  const caught = () => page.getByRole('heading', { name: 'You’re all caught up', exact: true });
  const notice = () => page.locator('.kept-dossier-toast:visible').filter({ hasText: /Marked done|Moved .* to Trash|Archived/ });
  const response = kind => page.waitForResponse(r => r.url().endsWith('/api/command') &&
    r.request().postDataJSON()?.kind === kind).then(r => r.json());
  const actions = ['done', 'done-key', 'choice', 'archive', 'trash', 'trash-key'];
  for (const width of [1440, 390]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 890 }, reducedMotion: 'reduce',
      hasTouch: phone, isMobile: phone, colorScheme: phone ? 'light' : 'dark' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
    page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    for (const action of actions) for (const scenario of ['next', 'last', 'switch', 'refused', 'kept', 'starred', 'notices',
      'dock', 'off-center', 'delayed', 'folded']) {
      if (phone && (action.endsWith('-key') || !['next', 'last', 'folded'].includes(scenario))) continue;
      const offCenter = scenario === 'off-center', fromDock = scenario === 'dock' || offCenter;
      if ((fromDock || scenario === 'delayed') && action !== 'trash') continue;
      if (scenario === 'kept' && !['done', 'choice'].includes(action)) continue;
      if (scenario === 'starred' && action !== 'archive' || scenario === 'notices' && action !== 'done') continue;
      const key = [action, scenario, width].join('-');
      if (only.length && !only.includes(key)) continue;
      const row = { key, phase: 'fixture', writes: [] };
      results.push(row);
      const topic = 'dismiss-' + key;
      const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail plans' }] });
      if (scenario === 'last') {
        const { message_id, seq } = seed.result;
        await prepare(message_id, 'stack.aside', { through: seq, clear_new: true });
      }
      const post = async (body, question, read) => {
        const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
          sender: agent, whole_topic: true, join: true, body, read, post_args: {
            divergence_reason: 'Separate trail in this fixture.',
            ...(question && { intent: 'ask', addressees: [actor], ask_wait: { root_id: null, cover_revision: 0,
              questions: [{ actor_id: actor, text: body, options: [label, 'Keep closed'], default: 'Keep closed',
                reason: null, closes: 0 }] } }),
          } });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result;
      };
      const other = scenario === 'switch' && (await post('South trail report', false, true)).message_id;
      const next = !['last', 'notices'].includes(scenario) && (await post('Is the west trail ready?', true, true)).message_id;
      const { message_id: root, seq } = await post('Is the north trail ready?', true, true);
      const folded = scenario === 'folded';
      const reply = async reply_to => {
        const sent = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
          sender: agent, source: 'topic', addressees: [actor], body: 'Trail update', intent: 'tell',
          reply_to, reply_without_quote: 'A trail update in the isolated fold fixture.' });
        assert.equal(sent.status, 'committed', JSON.stringify(sent));
        return sent.result.message_id;
      };
      const nextReply = folded && await reply(next);
      const rootReply = folded && await reply(root);
      const kept = scenario === 'kept' || fromDock;
      if (kept) await prepare(root, 'stack.aside', { through: seq, keep: true });
      if (scenario === 'starred') await prepare(root, 'message.star', { starred: true });
      if (scenario === 'notices') {
        for (const body of ['Trail notice', 'Bridge notice']) {
          const sent = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
            sender: agent, source: 'topic', addressees: [actor], body, divergence_reason: 'Independent notice.' });
          assert.equal(sent.status, 'committed', JSON.stringify(sent));
        }
      }
      row.phase = 'open';
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator('#messages[data-single-dossier-view]').waitFor();
      const stack = center(root);
      const dockRow = page.locator(`button[data-open-dossier="${root}"]:visible`).first();
      if (scenario === 'delayed') await dockRow.waitFor();
      if (kept && !offCenter) await press(dockRow);
      await (offCenter ? center(next) : stack).waitFor();
      const trash = action.startsWith('trash');
      const kind = trash ? 'stack.trash' : action === 'choice' ? 'message.choose' : 'stack.aside';
      const intercept = async route => {
        const command = route.request().postDataJSON();
        if (!['stack.aside', 'stack.trash', 'message.choose', 'stack.clear_new', 'stack.level'].includes(command.kind))
          return route.continue();
        row.writes.push(command.kind);
        if (row.writes.length === 1 && scenario === 'delayed') {
          const saved = await route.fetch();
          row.refreshed = await dockRow.waitFor({ state: 'hidden' }).then(() => true, () => false);
          row.earlyAdvance = await caught().isVisible() || await center(next).isVisible();
          await route.fulfill({ response: saved });
          return;
        }
        if (row.writes.length === 1 && scenario === 'switch') {
          const target = page.locator(`button[data-open-dossier="${other}"]:visible`).first();
          await press(target);
          await center(other).waitFor();
        }
        if (scenario === 'refused') {
          const field = trash ? 'trash_revision' : action === 'choice' ? 'message_revision' : 'aside_revision';
          assert.ok(Number.isInteger(command.expected[field]));
          command.expected[field]++;
          return route.continue({ postData: JSON.stringify(command) });
        }
        await route.continue();
      };
      const act = async () => {
        if (fromDock) {
          await dockRow.click({ button: 'right' });
          return press(page.getByRole('menuitem', { name: /^Move to Trash/ }));
        }
        if (action === 'choice') return press(stack.getByRole('button', { name: /^Open the trail/ }).first());
        if (action.endsWith('-key')) {
          await stack.locator('.message-card:visible').first().focus();
          return page.keyboard.press(trash ? 'Meta+Backspace' : 'Shift+Meta+ArrowRight');
        }
        const trigger = stack.locator('.stack-tools [data-tool=menu]').first();
        if (phone) {
          await trigger.scrollIntoViewIfNeeded();
          await trigger.focus();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        } else await stack.hover();
        await press(trigger);
        row.phase = 'choose menu item';
        const name = trash ? 'Move to Trash' : action === 'done' ? 'Mark done' : 'Archive';
        await press(page.getByRole('menu', { name: 'This dossier', exact: true })
          .getByRole('menuitem', { name, exact: true }));
      };
      await page.route('**/api/command', intercept);
      const toggle = stack.locator(':scope > .stack-toggle');
      const card = (id, message) => center(id).locator(`.message-card[data-id="${message}"]:visible`);
      if (folded) {
        row.phase = 'fold';
        await card(root, rootReply).waitFor();
        await press(toggle);
        await card(root, rootReply).waitFor({ state: 'hidden' });
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      }
      row.phase = 'dismiss';
      const [answer] = await Promise.all([response(kind), act()]);
      if (scenario === 'refused') {
        assert.equal(answer.status, 'rejected', JSON.stringify(answer));
        await stack.waitFor();
        assert.equal(await notice().count(), 0);
        assert.deepEqual(row.writes, [kind]);
      } else {
        assert.equal(answer.status, 'committed', JSON.stringify(answer));
        if (scenario === 'delayed') {
          assert.equal(row.refreshed, true);
          assert.equal(row.earlyAdvance, false);
        }
        assert.equal((answer.result.archived?.root_id ?? answer.result.message_id), root);
        if (action.startsWith('done')) assert.ok(answer.result.done);
        row.phase = 'advance';
        const destination = other || next;
        if (scenario === 'notices') await page.locator('#messages .notices-page-heading').waitFor();
        else await (destination ? center(destination) : caught()).waitFor();
        await notice().waitFor();
        assert.equal(await notice().count(), 1);
        assert.equal(await stack.count(), 0);
        if (folded) await card(next, nextReply).waitFor();
        if (scenario === 'last') {
          assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
          // An empty Dock now omits the count. Any remaining row adds a second sentence.
          assert.equal(await page.locator('.one-dossier-caught-up p').innerText(), 'Nothing new in Trail plans.');
        }
        if (['next', 'last'].includes(scenario)) await page.screenshot({ path: join(out, key + '.png') });
        row.phase = 'undo';
        const reversal = trash ? 'stack.trash' : 'stack.aside';
        const [undo] = await Promise.all([response(reversal), press(notice().getByRole('button', { name: /Undo/ }))]);
        assert.equal(undo.status, 'committed', JSON.stringify(undo));
        assert.equal(undo.result.message_id, root);
        assert.equal(trash ? undo.result.trashed : undo.result.through, trash ? false : kept ? seq : null);
        if (kept && !trash) assert.equal(undo.result.keep, true);
        if (fromDock) await dockRow.waitFor();
        await center(offCenter ? next : other || root).waitFor();
        if (folded) {
          assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          assert.equal(await card(root, rootReply).count(), 0);
          await page.screenshot({ path: join(out, key + '-undo.png') });
          await press(toggle);
          // Undo restores the dossier, but the Ask answer remains its newest
          // reply. Opening can group the older update behind the reply count.
          await card(root, action === 'choice' ? answer.result.choice.reply_id : rootReply).waitFor();
          assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        }
        assert.deepEqual(row.writes, [kind, reversal]);
      }
      await page.unroute('**/api/command', intercept);
      assert.deepEqual(errors, []);
      row.phase = 'passed';
      console.log(key, row.phase);
    }
    await context.close();
  }
  assert.ok(results.length);
} catch (error) {
  console.error(results.at(-1), errors);
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results, errors }, null, 2));
}
