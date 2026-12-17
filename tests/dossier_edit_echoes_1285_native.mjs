import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const verified = [];
let browser, failure;

async function committed(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const label = `${width}-${look}`, topic = `dossier-edit-history-${label}`;
    if (selected && selected !== label) continue;
    const phone = width === 390;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
    let serial = 0;
    const operation = () => `${topic}-${++serial}`;
    const post = async (sender, body, parent) => (await committed({
      method: 'agent_message', sender, topic_id: topic, operation_id: operation(), body,
      read: true, whole_topic: true, join: !parent && sender === agent, post_args: parent
        ? { reply_to: parent, reply_without_quote: 'Continue the workshop plans.',
          ...(sender === agent ? { intent: 'tell', addressees: [actor] } : {}) }
        : { divergence_reason: 'Workshop plans in a separate dossier.',
          ...(sender === agent ? { intent: 'tell', addressees: [actor] } : {}) },
    })).message_id;
    const edit = (id, sender, revision, body) => committed({
      method: 'agent_edit', message_id: id, sender, revision, body, operation_id: operation(),
    });
    const root = await post(agent, 'Meet in Maple.');
    const own = await post(actor, 'The signs arrive by car.', root);
    for (let i = 0; i < 16; i++) await post(agent, `Workshop note ${i}. The equipment stays in the hall.`, root);
    await committed({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      operation_id: operation(), args: { nature: 'Tracking', stands: 'Workshop plans and notices.' } });

    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    try {
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const page = await context.newPage();
      page.setDefaultTimeout(11000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const press = element => phone ? element.tap() : element.click();
      const stack = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const badge = stack.locator('.stack-head .stack-new-action');
      const toggle = stack.locator(':scope > .stack-toggle');
      const record = stack.locator(':scope > .stack-record-toggle');
      const rootCard = stack.locator(`.message-card[data-id="${root}"]`);
      const echo = stack.locator(`#dossier-changes-${root}`);
      const changes = rootCard.locator('.message-author').getByRole('button', { name: /Show changes to message/ });
      const recordJump = stack.getByRole('button', { name: /^.+ revised #\d+ · / });
      await page.goto(`${origin}/?topic=${topic}`);
      await page.locator('body[data-ready=true]').waitFor();
      await stack.waitFor();
      if (!await record.isVisible()) await press(toggle);
      await record.waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);

      assert.equal((await edit(own, actor, 1, 'The signs arrive by courier.')).unread_again, 0);
      assert.equal(await badge.isVisible(), false);
      assert.equal((await edit(root, agent, 1, 'Meet in Birch.')).unread_again, 1);
      await badge.waitFor();
      await press(badge);
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, root);
      await rootCard.getByText('Meet in Birch.', { exact: true }).filter({ visible: true }).first().waitFor();
      await changes.waitFor();
      assert.equal(await rootCard.locator('.message-author .message-edited time').count(), 1);
      assert.equal(await rootCard.locator('.message-author .message-edited time[title]').count(), 0);
      assert.equal(await echo.isVisible(), false, 'the byline is the only visible revision control before opening Changes');
      await press(changes);
      await echo.waitFor();
      assert.equal(await echo.evaluate(node => node.previousElementSibling.dataset.id), root);
      assert.equal(await echo.evaluate(node => node.previousElementSibling.dataset.stackCovered), 'false',
        'the first reply cannot overlap across the opening message’s diff');
      await echo.locator('ins').getByText('Birch', { exact: false }).waitFor();
      assert.equal(await echo.locator('del').textContent(), 'Maple');

      assert.equal((await edit(root, agent, 2, 'Meet in Cedar.')).revision, 3);
      await rootCard.getByRole('button', { name: /Show changes.*revision 3/ }).waitFor();
      assert.equal(await echo.isVisible(), false, 'a new revision closes the stale diff');
      await press(changes);
      await echo.locator('ins').getByText('Cedar', { exact: false }).waitFor();
      await press(echo.getByRole('button', { name: 'Earlier revisions', exact: true }));
      await press(echo.getByRole('button', { name: /Show changes.*revision 2/ }));
      await echo.locator('ins').getByText('Birch', { exact: false }).waitFor();
      assert.equal(await echo.locator('[title]').count(), 0);
      if (output) {
        await mkdir(output, { recursive: true });
        await page.screenshot({ path: join(output, `${label}-changes.png`) });
      }
      await press(changes);
      await echo.waitFor({ state: 'hidden' });

      if (!await record.isVisible()) await press(toggle);
      if (await record.getAttribute('aria-expanded') !== 'true') {
        if (phone) await record.tap({ position: { x: 18, y: 18 } });
        else await record.click();
      }
      const jumps = stack.locator(':scope > .stack-record-edits');
      await jumps.waitFor();
      const ownJump = jumps.getByRole('button', { name: /You revised #/ });
      await ownJump.waitFor();
      const ownEcho = stack.locator(`#dossier-changes-${own}`);
      assert.equal(await ownEcho.count(), 0, 'a folded Record row has only its revision jump');
      if (output) await page.screenshot({ path: join(output, `${label}-record.png`) });
      if (phone) await press(ownJump);
      else await ownJump.press('Enter');
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, own);
      const ownChanges = stack.locator(`.message-card[data-id="${own}"]`).getByRole('button', { name: /Show changes to message/ });
      await ownChanges.waitFor();
      await press(ownChanges);
      await ownEcho.locator('ins').getByText('courier', { exact: false }).waitFor();
      await press(ownChanges);
      await ownEcho.waitFor({ state: 'hidden' });
      const rootJump = recordJump.filter({ hasNotText: /^You / });
      await press(rootJump);
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, root);
      assert.ok(await rootCard.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.height > 0 && box.top < innerHeight && box.bottom > 0;
      }), 'Record lands on the exact card in view');
      assert.equal(await stack.locator('.stack-replies > .edit-echo:not(.dossier-edit-echo)').count(), 0);
      assert.ok(await stack.locator('.dossier-edit-echo').evaluateAll(panels => panels.every(panel =>
        panel.id === 'dossier-changes-' + panel.previousElementSibling?.dataset.id &&
        (!panel.hidden || panel.getClientRects().length === 0)
      )), 'each diff panel follows its message and takes no space while closed');
      if (phone) {
        const unframed = await post(actor, 'The chairs arrive in the morning.');
        await edit(unframed, actor, 1, 'The chairs arrive in the afternoon.');
        const single = page.locator(`#messages .reply-stack[data-stack="${unframed}"][data-unframed=true]`);
        await press(single.getByRole('button', { name: /^Show changes to message/ }));
        await single.locator('.dossier-edit-echo').waitFor();
        const offsets = await single.evaluate(section => {
          const card = section.querySelector(':scope > [data-id]'), history = section.querySelector('.dossier-edit-echo');
          const positions = [card, history].map(node => node.getBoundingClientRect().left);
          section.setAttribute('data-feed-dossier-swipe', '');
          section.style.setProperty('--feed-swipe-x', '32px');
          const offsets = [card, history].map((node, index) => node.getBoundingClientRect().left - positions[index]);
          section.removeAttribute('data-feed-dossier-swipe');
          section.style.removeProperty('--feed-swipe-x');
          return offsets;
        });
        assert.deepEqual(offsets, [32, 32], 'the unframed card and its open diff share the swipe translation');
      }
      assert.deepEqual(errors, []);
      verified.push(label);
    } catch (error) {
      if (output) {
        await mkdir(output, { recursive: true });
        await context.pages()[0]?.screenshot({ path: join(output, `${label}-failure.png`) }).catch(() => {});
      }
      throw error;
    } finally {
      await context.close();
    }
  }
} catch (error) {
  failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'results.json'), JSON.stringify({ engine, verified, failure, fixtureExit: ended }, null, 2) + '\n');
  }
}
