import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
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
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) {
    const { steady_dossier_order: preference } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
    const enabled = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set', target: {},
      expected: { authority: { authority_id, authority_epoch }, order_revision: preference.revision }, args: { enabled: true },
    }) })).json();
    assert.equal(enabled.status, 'committed', JSON.stringify(enabled));
    const phone = width === 390, topic = 'close-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail plans' }] });
    const ask = async body => {
      const post = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
        sender: agent, whole_topic: true, join: true, body, read: true, post_args: {
          divergence_reason: 'Separate trail in this fixture.', intent: 'ask', addressees: [actor],
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body,
            options: ['Open', 'Stay closed'], default: 'Stay closed', reason: null }] },
        } });
      assert.equal(post.status, 'committed', JSON.stringify(post));
      return post.result.message_id;
    };
    const a = await ask('Is the north trail ready?'), b = await ask('Is the south trail ready?');
    const context = await browser.newContext({ viewport: { width, height: 890 }, reducedMotion: 'reduce',
      hasTouch: phone, isMobile: phone, colorScheme: phone ? 'light' : 'dark' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
    page = await context.newPage();
    page.setDefaultTimeout(6000);
    const result = { width, closes: [], phase: 'open' };
    results.push(result);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (!request.url().endsWith('/api/command')) return;
      const command = request.postDataJSON();
      if (command.kind === 'stack.clear_new') result.closes.push(command.target.message_id);
    });
    const press = node => phone ? node.tap() : node.click();
    const center = root => page.locator(`#messages [data-center-dossier][data-dossier="${root}"]:visible`);
    const row = root => page.locator(`button[data-open-dossier="${root}"]:visible`).first();
    const showDock = async () => {
      if (!await row(a).isVisible() && await page.locator('#things-open').isVisible()) await press(page.locator('#things-open'));
      await row(a).waitFor();
    };
    const choose = async root => {
      await showDock();
      await press(row(root));
    };
    const draft = 'Check the north entrance before opening.';
    const reply = page.locator('#inline-center-dossier-reply textarea:visible');
    const restored = async () => {
      await center(a).waitFor();
      await page.waitForFunction(text =>
        document.querySelector('#inline-center-dossier-reply textarea[id$="-writing-body"]')?.value === text, draft);
    };
    const close = async (phase, act) => {
      result.phase = phase;
      const before = result.closes.length;
      await act();
      const resting = page.locator('.one-dossier-caught-up');
      await resting.getByRole('heading', { name: 'Something new' }).waitFor();
      await resting.getByRole('button', { name: /south trail/i }).waitFor();
      assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
      assert.equal(await reply.isVisible(), false);
      assert.equal(await page.locator('#inline-kind-message').getAttribute('aria-selected'), 'true');
      assert.deepEqual(result.closes.slice(before), [a]);
      await page.screenshot({ path: join(out, width + '-' + phase + '.png'), animations: 'disabled' });
    };
    const undo = async () => {
      result.phase += ' undo';
      await page.keyboard.press('Meta+z');
      await restored();
    };
    await page.goto(origin + '/?topic=' + topic);
    await center(b).waitFor();
    await choose(a);
    await center(a).waitFor();
    await reply.fill(draft);
    await close('row', () => choose(a));
    await choose(a);
    await restored();
    await page.screenshot({ path: join(out, width + '-reopened.png'), animations: 'disabled' });
    await close('cross', () => press(center(a).locator('[data-center-put-away]')));
    await undo();
    await close('row-again', () => choose(a));
    await undo();
    if (!phone) {
      result.phase = 'badge';
      await press(page.locator(`button[data-open-dossier-unread="${a}"]:visible`).first());
      await restored();
      await close('key', async () => {
        await center(a).locator('.message-card:visible').first().focus();
        await page.keyboard.press('Meta+ArrowRight');
      });
      await undo();
      await close('dock-key', () => row(a).press('Meta+ArrowRight'));
      await undo();
      await close('menu', async () => {
        await center(a).hover();
        await press(center(a).locator('.stack-tools [data-tool=menu]').first());
        await press(page.getByRole('menuitem', { name: /^Put away/ }));
      });
      await undo();
    }
    result.phase = 'switch';
    await choose(b);
    await center(b).waitFor();
    await choose(a);
    await restored();
    result.phase = 'feed';
    await showDock();
    await press(page.getByRole('button', { name: 'Every dossier in the feed' }).first());
    await page.locator('#messages:not([data-single-dossier-view])').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('#messages .reply-stack')]
      .filter(node => node.getClientRects().length).length > 1);
    assert.equal(await page.locator('.one-dossier-caught-up').count(), 0);
    assert.equal(result.closes.length, phone ? 3 : 6);
    assert.deepEqual(errors, []);
    result.phase = 'passed';
    await context.close();
  }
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
