// node tests/update_cover_1650_native.mjs OUT chromium|webkit [--before] [--withdrawn] [WIDTH-LOOK]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-palette.mjs', 'cover-refresh.mjs', 'message-menu.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const withdrawn = flags.includes('--withdrawn');
const report = { engine, before, withdrawn, cases: [] };
let browser, serial = 0;

async function check({ origin, actor, agent }, width, look, kept) {
  const phone = width === 390, label = [engine, width, look, kept ? 'kept' : 'open'].join('-');
  const topic_id = 'marsh-' + label;
  const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Coastal survey', participants: [agent] }] });
  assert.equal(created.status, 'committed');
  const commit = async request => {
    const reply = await control({ operation_id: 'marsh-' + ++serial, topic_id, ...request });
    assert.equal(reply.status, 'committed', JSON.stringify(reply));
    return reply.result;
  };
  const post = () => {
    const body = 'Which bridge should we use?', divergence_reason = 'A separate site survey.';
    if (withdrawn) return commit({ method: 'agent_message', sender: agent, body, whole_topic: true, read: true,
      post_args: { intent: 'ask', addressees: [actor], divergence_reason, ask_wait: {
        root_id: null, cover_revision: 0, questions: [
          { actor_id: actor, text: body, options: ['East', 'West'], default: 'East', reason: null },
        ] } } });
    return commit({ method: 'agent_message', source: 'topic', sender: agent, body: 'Creek crossing', read: true,
      intent: 'tell', addressees: [actor], divergence_reason });
  };
  let resultRevision;
  const seed = async covered => {
    const { message_id } = covered ? await post() :
      await commit({ method: 'agent_message', source: 'topic', sender: 'person', body: 'Coastal trail' });
    const { seq } = await commit({ method: 'agent_message', source: 'topic', sender: 'person',
      reply_to: message_id, body: 'I’ll check the route.' });
    const act = (kind, args, sender = actor) => commit({ method: 'stack_act', message_id, sender, kind, args });
    if (covered) {
      const written = await act('stack.cover', { nature: 'Tracking', stands: 'The new bridge is open.', waiting: [] }, agent);
      resultRevision = written.cover_revision;
      if (withdrawn) {
        // Another reader still has a dossier with a reply and an independent cover.
        const removed = await act('message.withdraw', {}, agent);
        assert.equal(removed.changed, true);
        assert.equal(removed.withdrawal.by, agent);
      }
    }
    if (kept) {
      // Cover both ways a closed dossier can stay in the rail.
      if (engine === 'chromium') await act('message.star', { starred: true });
      await act('stack.aside', { through: seq, clear_new: true, ...(engine === 'webkit' ? { keep: true } : {}) });
    }
    return message_id;
  };
  const bare = await seed(false), root = await seed(true);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  await context.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
  const page = await context.newPage(), result = { label, resultRevision, writes: [], errors: [], navigationCancellations: [] };
  report.cases.push(result);
  page.setDefaultTimeout(9000);
  // WebKit reports canceled reads on document replacement (also seen in the 1278 fixture).
  let navigating = false;
  const view = origin + '/api/view due to access control checks.';
  page.on('pageerror', error => {
    const message = error.message.replace(/^Fetch API cannot load /, '');
    if (engine === 'webkit' && navigating && (message === view || message === view.slice('http:/'.length)))
      result.navigationCancellations.push(error.message);
    else result.errors.push(error.message);
  });
  const menu = page.getByRole('menu', { name: kept ? 'Kept dossier' : 'This dossier', exact: true });
  const press = locator => phone ? locator.tap() : locator.click();
  const shot = phase => page.screenshot({ path: join(out, label + '-' + phase + '.png'), animations: 'disabled' });
  const open = async (id, reopening = false) => {
    const selector = 'button[data-open-dossier="' + id + '"]';
    if (!phone) {
      await page.locator('#things').locator(selector).click({ button: 'right' });
    } else if (kept || reopening) {
      const popup = page.locator('#open-dossiers-popup');
      if (!await popup.isVisible()) await press(page.locator('#open-dossiers-count'));
      await popup.locator(selector).press('Shift+F10');
    } else {
      const frame = page.locator('#messages > .reply-stack[data-dossier="' + id + '"]:visible').first();
      await frame.locator('.dossier-cover:visible, .message-card:visible').first().focus();
      await press(frame.locator(':scope > .stack-tools [data-tool=menu]'));
    }
    await menu.waitFor();
  };
  const dismiss = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }); };
  const refresh = menu.locator('[data-menu-key=cover-refresh]');
  const isUpdate = request => new URL(request.url()).pathname === '/api/command' &&
    request.postDataJSON()?.kind === 'stack.cover_refresh';
  const load = async id => {
    navigating = true;
    await page.goto(origin + '/?topic=' + topic_id + (id ? '&message=' + id + '&land=dossier' : ''));
    navigating = false;
    await page.locator('body[data-ready=true]').waitFor();
    if (id) await page.locator('#messages > .reply-stack[data-dossier="' + id + '"]:visible').first().waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  let resume;
  try {
    await load(kept ? null : bare);
    report.served ??= await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await open(bare);
    assert.equal(await menu.getByRole('menuitem', { name: 'Update cover', exact: true }).count(), 0);
    if (!kept) assert.equal(await refresh.getAttribute('aria-label'), 'Ask for a cover');
    await dismiss();
    if (!kept) await load(root);
    await open(root);
    if (before) {
      assert.equal(await refresh.count(), kept ? 0 : 1);
      if (!kept) assert.equal(await menu.locator('.palette-marks [data-menu-key=cover-refresh]').count(), 1);
      await shot('ready');
    } else {
      assert.equal(await refresh.count(), 1);
      assert.equal(await menu.locator('.palette-marks [data-menu-key=cover-refresh]').count(), 0);
      assert.equal((await refresh.innerText()).trim(), 'Update cover');
      assert.equal(await refresh.locator('svg[data-glyph=refresh]').count(), 1);
      assert.equal(await menu.getByRole('menuitem', { name: /^Tags…/, includeHidden: true }).count(), 0);
      const next = menu.locator('[data-menu-key=cover-refresh] + *');
      assert.ok(await next.isVisible());
      // A withdrawn opening can't be filed or pinned. The open dossier groups
      // its two quote destinations, while the kept menu goes straight to Copy link.
      if (withdrawn && !kept) {
        assert.equal(await next.getAttribute('role'), 'group');
        assert.equal(await next.getAttribute('aria-label'), 'Quote in');
        result.afterUpdate = await next.getByRole('menuitem').evaluateAll(buttons =>
          buttons.map(button => [button.dataset.menuKey, button.textContent]));
        assert.deepEqual(result.afterUpdate, [
          ['Start a new dossier', 'This topic'], ['Start a topic from this', 'New topic'],
        ]);
      } else {
        assert.equal(await next.getAttribute('role'), 'menuitem');
        result.afterUpdate = await next.textContent();
        assert.match(result.afterUpdate, withdrawn ? /^Copy link$/ : /^File to wiki…/);
      }
      await shot('ready');
      const held = new Promise(resolve => { resume = resolve; });
      await page.route('**/api/command', async route => {
        if (isUpdate(route.request())) { result.writes.push(route.request().postDataJSON().target.message_id); await held; }
        await route.continue();
      });
      await Promise.all([page.waitForRequest(isUpdate), press(refresh)]);
      await menu.waitFor({ state: 'hidden' });
      await open(root, true);
      assert.equal((await refresh.innerText()).trim(), 'Requesting an update');
      assert.equal(await refresh.getAttribute('aria-disabled'), 'true');
      await shot('busy');
      await dismiss();
      const received = page.waitForResponse(response => isUpdate(response.request()));
      resume();
      const response = await received, receipt = await response.json();
      assert.equal(receipt.status, 'committed');
      result.requestedRevision = response.request().postDataJSON().expected.cover_revision;
      assert.equal(result.requestedRevision, resultRevision);
      assert.equal(receipt.result.refresh.state, 'pending');
      await open(root, true);
      assert.match(await refresh.innerText(), /^Awaiting .+’s new cover/);
      assert.equal(await refresh.getAttribute('aria-disabled'), 'true');
      assert.equal(await refresh.evaluate(button => getComputedStyle(button).opacity), '1');
      assert.ok(await refresh.evaluate(button => button.scrollWidth <= button.clientWidth));
      await refresh.click({ force: true });
      assert.deepEqual(result.writes, [root]);
      await shot('pending');
      await dismiss();

      // After the writer updates the cover, the next request must use the new revision.
      await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
        args: { stands: 'The east approach is clear too.' } });
      await load(kept ? null : root);
      await open(root);
      assert.equal((await refresh.innerText()).trim(), 'Update cover');
      const [again] = await Promise.all([page.waitForResponse(response => isUpdate(response.request())), press(refresh)]);
      assert.equal((await again.json()).status, 'committed');
      const second = again.request().postDataJSON();
      assert.equal(second.expected.cover_revision, resultRevision + 1);
      assert.notEqual(second.operation_id, response.request().postDataJSON().operation_id);
      assert.deepEqual(result.writes, [root, root]);
    }
    assert.deepEqual(result.errors, []);
    result.passed = true;
    console.log(label, 'passed');
  } catch (error) {
    await shot('failure');
    throw error;
  } finally { resume?.(); await context.close(); }
}

try {
  const ready = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: ready.agent, name: 'Alex Torres' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
    if (only && only !== width + '-' + look) continue;
    for (const kept of [false, true]) await check(ready, width, look, kept);
  }
  assert.ok(report.cases.length);
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
}
