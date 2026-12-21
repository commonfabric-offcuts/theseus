// Run in the checkout under test with OUT chromium|webkit [--before] [WIDTH-LOOK].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['outcome-title.mjs', 'outcome-menu-items.mjs', 'team-page.css', 'aim.css']);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function check(width, look) {
  const phone = width === 390, label = [engine, width, look].join('-');
  const row = { label, before, version: browser.version(), writes: [], errors: [] };
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => row.errors.push(error.message));
  const snap = name => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
  const press = target => phone ? target.tap() : target.click();
  const slot = target => target.evaluate(button => {
    const box = button.getBoundingClientRect(), line = button.parentElement.getBoundingClientRect();
    return { x: box.x, top: box.top - line.top, width: box.width, height: box.height, glyph: button.textContent };
  });
  try {
    const { origin, token, instance_id, agent } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const target = { workspace_id: 'w1' };
    const workspace = async () => (await api.view('workspace', target)).workspace;
    const { conversation: { topic_id } } = await api.view('conversation', target);
    committed(await control({ method: 'agent_message', operation_id: crypto.randomUUID(), topic_id, sender: 'person',
      source: 'topic', body: 'Where should we meet for the coastal walk?' }));
    // A different outcome has unread mail. New can hide the current row
    // even though its Conversation is still the page being read.
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'other-walk', title: 'Other walks', team: [agent] }] });
    await control({ method: 'navigation_topics', topics: [{ id: 'garden', title: 'Garden gate', workspace_id: 'other-walk' }] });
    committed(await control({ method: 'agent_message', whole_topic: true, topic_id: 'garden', join: true,
      operation_id: 'other-place', body: 'The gate opens at nine.', post_args: { divergence_reason: 'Separate gate hours' } }));
    await context.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    }, look);
    page.on('request', request => {
      if (request.url() !== origin + '/api/command') return;
      const { kind, args, expected } = request.postDataJSON();
      row.writes.push({ kind, title: args.title, state: args.state, version: expected.workspace_revision });
    });
    const visit = async (tab, path) => {
      await tab.goto(origin + path);
      await tab.locator('body[data-ready=true]').waitFor();
      await tab.locator('.ol-outcome[data-workspace-id="w1"][data-dimmed]').waitFor({ state: 'attached' });
    };
    const button = page.locator('.title-row > #outcome-menu');
    const topicButton = page.locator('.title-row > #topic-menu');
    const pencil = page.locator('#topic-title-rename');
    const title = page.locator('#topic-title'), input = page.locator('#outcome-title-input');
    const menu = page.getByRole('menu', { name: 'This outcome', exact: true });
    const option = key => menu.locator('[data-menu-key="' + key + '"]');
    const open = async () => { await press(button); await menu.waitFor(); };
    const choose = async key => { await open(); await press(option(key)); };
    const command = async (kind, act) => {
      const response = page.waitForResponse(r => r.url() === origin + '/api/command' && r.request().postDataJSON().kind === kind);
      await act();
      return (await response).json();
    };
    const hidden = async () => {
      assert.equal(await topicButton.isHidden(), true);
      assert.equal(await pencil.getAttribute('hidden'), '');
      assert.equal(await title.getAttribute('tabindex'), '-1');
    };
    // Separate tabs keep WebKit from cancelling the first page's background
    // reads during a full document replacement.
    const ordinary = await context.newPage();
    await visit(ordinary, '/?topic=t1');
    assert.ok(await ordinary.locator('#outcome-menu').isHidden());
    row.topic = await slot(ordinary.locator('.title-row > #topic-menu'));
    await ordinary.close();
    await visit(page, '/?conversation=w1');
    await page.locator('body[data-outcome-conversation]').waitFor();
    row.assets = await verifyPencilBuild(page, build);
    await hidden();
    await snap('header');
    row.conversation = await slot(button);
    if (before) {
      assert.equal(await button.isHidden(), true);
      assert.deepEqual(row.errors, []);
      console.log(label, 'control has no header action');
      return;
    }
    assert.deepEqual(row.conversation, row.topic);
    if (phone) assert.deepEqual([row.conversation.width, row.conversation.height], [44, 44]);
    assert.equal(await button.getAttribute('aria-label'), 'More for this outcome');
    await open();
    row.choices = await menu.getByRole('menuitem').evaluateAll(items => items.map(item => item.dataset.menuKey));
    assert.deepEqual(row.choices.slice(0, 8), ['new-topic', 'new-folder', 'rename', 'dim', 'unfollow', 'copy', 'completed', 'archived']);
    assert.equal(row.choices[8], 'onboarding');
    assert.ok(!row.choices.includes('up') && !row.choices.includes('down'));
    assert.doesNotMatch(await menu.innerText(), /Move up|Move down|⌘/);
    await snap('menu');
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.press('Meta+ArrowUp');
    assert.ok(await menu.isVisible());
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await choose('copy');
    await page.waitForFunction(() => window.copied);
    row.link = await page.evaluate(() => window.copied);
    assert.equal(new URL(row.link).searchParams.get('workspace'), 'w1');
    const rail = page.locator('.ol-outcome[data-workspace-id="w1"]');
    for (const dim of [true, false]) {
      await open();
      assert.equal(await option('dim').innerText(), dim ? 'Dim' : 'Undim');
      await press(option('dim'));
      await page.locator('.ol-outcome[data-workspace-id="w1"][data-dimmed=' + dim + ']').waitFor({ state: 'attached' });
    }
    for (const key of ['new-topic', 'new-folder']) {
      if (phone) await press(page.locator('#rail-open'));
      await press(page.locator('#outline-only-new'));
      await rail.waitFor({ state: 'hidden' });
      if (phone) {
        await page.keyboard.press('Escape');
        await page.locator('#rail.open').waitFor({ state: 'hidden' });
      }
      if (key === 'new-folder') committed(await command('folder.create', () => choose(key)));
      else await choose(key);
      if (phone) await page.locator('#rail.open').waitFor();
      const editor = rail.getByRole('textbox', { name: key === 'new-topic' ? /^Title of the new topic/ : 'Folder name' });
      await editor.waitFor();
      assert.equal(await editor.evaluate(node => node === document.activeElement), true);
      assert.equal(await page.locator('#outline-only-new').getAttribute('aria-pressed'), 'false');
      await snap(key);
      await editor.press('Escape');
      await editor.waitFor({ state: 'hidden' });
      if (phone) {
        await page.keyboard.press('Escape');
        await page.locator('#rail.open').waitFor({ state: 'hidden' });
      }
    }
    // The folder Undo offer stays available after dismissal, but a tap
    // anywhere in the open phone menu must reach that menu.
    const checkSheet = async () => {
      const blocked = await menu.evaluate(root => [...root.querySelectorAll('[role=menuitem]')].filter(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }).map(button => button.dataset.menuKey));
      assert.deepEqual(blocked, []);
    };
    if (phone) {
      const undo = page.locator('.toast-tray .release-toast').filter({ hasText: 'Made a folder' });
      await undo.waitFor();
      await open();
      assert.ok(await undo.isVisible());
      await checkSheet();
      await snap('over-undo');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.ok(await undo.isVisible());
    }
    const sheet = page.locator('dialog.question-handover[open]');
    await choose('unfollow');
    committed(await command('outcome.unfollow_set', () => press(sheet.locator('.primary'))));
    await rail.locator('.ol-unfollowed:not([hidden])').waitFor({ state: 'attached' });
    await choose('stand-in');
    await press(sheet.getByRole('button', { name: 'Cancel' }));
    committed(await command('outcome.unfollow_set', () => choose('follow')));
    await rail.locator('.ol-unfollowed[hidden]').waitFor({ state: 'attached' });

    const sameTitle = async (value, stage) => {
      await title.filter({ hasText: value }).waitFor();
      const name = rail.locator('.ol-name .ol-title');
      await name.filter({ hasText: value }).waitFor({ state: 'attached' });
      assert.equal(await name.textContent(), value, stage);
      assert.equal(await title.textContent(), value, stage);
      (row.railTitles ??= []).push([stage, value]);
    };
    for (const value of ['Coastal walk', 'Coastal walking group']) {
      const initial = await workspace();
      await choose('rename');
      await input.waitFor();
      assert.equal(await input.inputValue(), initial.title);
      await hidden();
      await input.fill(value);
      await snap('rename');
      committed(await command('workspace.update', () => input.press('Enter')));
      await input.waitFor({ state: 'hidden' });
      await sameTitle(value, 'committed');
      assert.equal((await workspace()).title, value);
      assert.equal(row.writes.filter(item => item.kind === 'workspace.update').at(-1).version, initial.version);
      await hidden();
    }
    await choose('rename');
    await input.fill('Keep my typing');
    const other = 'Coastal walk planning';
    committed(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'workspace.update', target,
      expected: { workspace_revision: (await workspace()).version, authority: { authority_id, authority_epoch } }, args: { title: other } }));
    const refused = await command('workspace.update', () => input.press('Enter'));
    assert.equal(refused.error.code, 'REVISION_CONFLICT');
    await page.locator('#topic-title-edit .notice').filter({ hasText: 'changed while you were editing' }).waitFor();
    assert.equal(await input.inputValue(), 'Keep my typing');
    await snap('stale');
    await input.press('Escape');
    await sameTitle(other, 'after Escape');
    await snap('after-escape');
    await hidden();
    assert.equal((await workspace()).title, other);
    assert.equal(row.writes.some(item => item.kind === 'topic.update'), false);
    for (const state of ['completed', 'archived']) {
      committed(await command('outcome.end_set', () => choose(state)));
      await page.locator('#outcome-kept').filter({ hasText: state }).waitFor();
      assert.equal((await workspace()).end.state, state);
      await sameTitle(other, state);
      await open();
      if (phone) await checkSheet();
      assert.equal(await option('new-topic').count(), 0);
      await snap(state);
      committed(await command('outcome.end_set', () => press(option('open'))));
      await page.locator('#outcome-kept').waitFor({ state: 'hidden' });
      assert.ok(!(await workspace()).end);
      await sameTitle(other, 'brought back from ' + state);
      await snap('back-' + state);
    }
    await choose('onboarding');
    await page.locator('#onboarding-sheet[open]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('workspace'), 'w1');
    await snap('onboarding');
    assert.deepEqual(row.errors, []);
    console.log(label, 'passed', JSON.stringify(row.conversation));
  } catch (error) {
    row.failure = error.stack;
    await snap('failure').catch(() => {});
    console.error(label, row.errors, row.writes, row.topic, row.conversation, row.choices);
    throw error;
  } finally {
    await writeFile(join(out, label + '.json'), JSON.stringify(row, null, 2));
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    if (!only || only === width + '-' + look) await check(width, look);
  }
} finally {
  await browser.close();
}
