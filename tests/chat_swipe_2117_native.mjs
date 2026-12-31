// Run from the checkout being tested with OUT chromium|webkit [--before].
// Only the isolated fixture receives writes. Design replays Overnight summary separately.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { DONE_GAP } from '../web/message-fold-swipe.mjs';

const [out, engine, flag] = process.argv.slice(2);
const before = flag === '--before';
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['stack-feed.mjs', 'message-fold-swipe.mjs', 'stack-look.css', 'dossier-chat.mjs', 'message-menu.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function singleDossier({ origin, actor, instance_id, token }) {
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const { steady_dossier_order: order } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
  const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { authority: { authority_id, authority_epoch }, order_revision: order.revision },
  }) })).json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
}

async function seed({ actor, agent, origin }, topic_id, ownStar) {
  const peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Morning report', participants: [agent, peer] },
  ] });
  const commit = async fields => {
    const r = await control({ operation_id: crypto.randomUUID(), ...fields });
    assert.equal(r.status, 'committed', JSON.stringify(r.error));
    return r.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id,
    sender, body, read: true, whole_topic: true, post_args });
  const root = await post(agent, 'What changed overnight?', { divergence_reason: 'Check the morning report.' });
  const reply = (sender, words) => post(sender, words, { reply_to: root });
  const starred = await reply(ownStar ? actor : peer, 'Two checks remain.\nBoth need review.');
  const own = await reply(actor, 'I can check the release this morning.\nI will report back after the review.');
  const next = await reply(actor, 'I will also check the notes.\nThey arrived yesterday.');
  const other = await reply(peer, 'The morning report is ready.\nPlease check the last entry.');
  await commit({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: starred, args: { starred: true } });
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  await control({ method: 'mark', operation_id: topic_id + '-new', message_ids: [starred, own, next, other], marked: true });
  return { root, own, next, other, starred, url: origin + '/?topic=' + topic_id };
}

async function scene(facts, width, look, colorScheme, mode = 'single') {
  const phone = width === 390, feed = mode !== 'single', unstar = mode === 'unstar';
  const key = [engine, width, look, colorScheme].join('-') + (feed ? '-' + mode : '');
  if (process.env.CHAT_SWIPE_CASE && key !== process.env.CHAT_SWIPE_CASE) return;
  const data = await seed(facts, key, unstar);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme, reducedMotion: 'reduce' });
  const report = { key, writes: [], errors: [], folds: [], gestures: [] };
  reports.push(report);
  const { writes } = report;
  const section = page.locator('#messages .reply-stack[data-view=chat][data-stack="' + data.root + '"]');
  const card = id => section.locator('.message-card[data-id="' + id + '"][data-chat-bubble]');
  const words = id => card(id).locator(':scope > .message-preview');
  const line = id => card(id).locator('.message-folded > .folded-words');
  const press = node => phone ? node.tap() : node.click();
  const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png'), animations: 'disabled' });
  const request = response => response.url().endsWith('/api/command') && response.request().postDataJSON();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', r => {
    if (!r.url().endsWith('/api/command')) return;
    const cmd = r.postDataJSON();
    if (['message.fold', 'message.fold_through', 'message.star', 'stack.clear_new', 'stack.trash', 'stack.aside'].includes(cmd.kind))
      writes.push([cmd.kind, cmd.target.message_id]);
  });
  async function setting(name) {
    if (phone) await press(page.locator('#rail-open'));
    await press(page.locator('#settings-open'));
    await press(page.locator('#settings-dialog [data-section=Gestures]'));
    const group = page.getByRole('group', { name: 'Fold on swipe', exact: true });
    const choice = group.getByRole('button', { name, exact: true });
    await press(choice);
    assert.equal(await choice.getAttribute('aria-pressed'), 'true');
    await press(page.locator('#settings-dialog .settings-close:visible'));
    if (phone) await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.foldOnSwipe === 'on'), name === 'On');
  }
  async function receipt(kind, id, action) {
    const [response] = await Promise.all([page.waitForResponse(r => request(r)?.kind === kind), action()]);
    const r = await response.json();
    assert.equal(r.status, 'committed');
    assert.equal(r.result.message_id, id);
    return r.result;
  }

  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(data.url);
    await page.locator('body[data-ready=true]').waitFor();
    await section.waitFor();
    assert.equal(await page.locator('#messages[data-single-dossier-view]').count(), feed ? 0 : 1);
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    await setting('On');
    // WebKit needs the lifted finger in touchEnd. Chromium needs the remaining contacts.
    // Playwright exposes the in-process WebKit session through the connection.
    const protocol = phone && (engine === 'chromium' ? await page.context().newCDPSession(page)
      : page._connection.toImpl(page).delegate._pageProxySession);
    await page.evaluate(() => {
      window.swipes = [];
      for (const type of ['touchstart', 'touchend', 'touchcancel', 'wheel']) {
        document.addEventListener(type, event => {
          window.swipes.push([type, event.isTrusted, event.changedTouches?.[0]?.clientX ?? event.deltaX]);
        }, { capture: true, passive: true });
      }
    });
    async function swipe(target, distance = 80) {
      await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      // Each contact is independent of the previous gesture's momentum.
      await page.waitForTimeout(DONE_GAP + 50);
      const box = await target.boundingBox();
      const x = Math.round(box.x + 10), y = Math.round(box.y + 9);
      assert.ok(await target.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y }));
      assert.ok(x + distance < width);
      await page.evaluate(() => { window.swipes.length = 0; });
      if (phone) {
        for (const [type, dx] of [['touchStart', 0], ['touchMove', 32], ['touchMove', distance], ['touchEnd', distance]]) {
          await protocol.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' && engine === 'chromium' ? [] : [{ id: 1, x: x + dx, y }] });
        }
      } else {
        await page.mouse.move(x, y);
        await page.mouse.wheel(-distance, 0);
      }
      const events = await page.evaluate(async () => {
        for (let i = 0; i < 90 && !window.swipes.some(([type]) => type === 'wheel' || type === 'touchend'); i++)
          await new Promise(requestAnimationFrame);
        return window.swipes.splice(0);
      });
      report.gestures.push(events);
      assert.ok(events.every(([, trusted]) => trusted));
      assert.deepEqual(events.map(([type]) => type), phone ? ['touchstart', 'touchend'] : ['wheel']);
      assert.equal(phone ? events[1][2] - events[0][2] : -events[0][2], distance);
    }
    await swipe(words(data.own), 79);
    if (feed && before) {
      await receipt('stack.aside', data.root, () => swipe(words(data.starred)));
      assert.deepEqual(writes, [['stack.aside', data.root]]);
      report.passed = true;
      return;
    }
    const selected = () => card(data.starred).evaluate(el => el.classList.contains('lit'));
    if (phone && unstar) assert.equal(await selected(), false);
    await swipe(words(data.starred));
    await page.locator('#stack-said').filter({ hasText: 'Starred messages stay in view; unstar it to fold.' }).waitFor({ state: 'attached' });
    const feedback = card(data.starred).locator('.starred-fold-feedback');
    await feedback.waitFor();
    await shot('starred');
    report.star = await feedback.evaluate(row => {
      const box = row.getBoundingClientRect(), bubble = row.parentElement.querySelector('.chat-surface').getBoundingClientRect();
      const button = row.querySelector('button'), hit = button.getBoundingClientRect();
      return { width: box.width, scrollWidth: row.scrollWidth, left: box.left, right: box.right,
        below: box.top >= bubble.bottom,
        reachable: document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2) === button };
    });
    if (before) assert.ok(report.star.scrollWidth > report.star.width);
    else {
      assert.ok(report.star.scrollWidth <= Math.ceil(report.star.width));
      assert.ok(report.star.left >= 0 && report.star.right <= width + 1 && report.star.below && report.star.reachable);
    }
    assert.deepEqual(writes, []);
    assert.ok(await words(data.starred).isVisible());
    if (unstar) {
      // Selecting the card first would mask a capture listener stealing the tap.
      if (phone) assert.equal(await selected(), false);
      const button = feedback.getByRole('button', { name: 'Unstar' });
      const result = await receipt('message.star', data.starred, () => press(button));
      assert.equal(result.starred, false);
      await feedback.waitFor({ state: 'detached' });
    } else if (feed) {
      await setting('Off');
      await receipt('stack.aside', data.root, () => swipe(words(data.starred)));
      assert.deepEqual(writes, [['stack.aside', data.root]]);
      report.passed = true;
      return;
    }
    const own = unstar ? data.starred : data.own;
    for (const id of [own, data.other]) {
      const side = id === own ? 'own' : 'peer';
      assert.equal(await card(id).getAttribute('data-chat-bubble'), side);
      const result = await receipt('message.fold', id, () => swipe(words(id)));
      assert.equal(result.folded, true);
      await line(id).waitFor();
      assert.equal(await card(id).getAttribute('data-chat-bubble'), side);
      assert.equal(await words(id).isVisible(), false);
      const lines = await line(id).evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      assert.ok(Math.abs(lines - 1) < .08);
      report.folds.push({ side, lines });
    }
    await swipe(line(data.other));
    await shot('folded');
    if (unstar) {
      assert.deepEqual(writes, [['message.star', own], ['message.fold', own], ['message.fold', data.other]]);
      report.passed = true;
      return;
    }
    await setting('Off');
    await receipt('stack.clear_new', data.root, () => swipe(words(data.next)));
    await section.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, [['message.fold', data.own], ['message.fold', data.other], ['stack.clear_new', data.root]]);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    console.error(key, error.message.slice(0, 300));
    await shot('failure').catch(() => {});
  } finally {
    if (report.errors.length) report.passed = false;
    await page.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) {
    await scene(facts, width, 'paper', 'light', 'feed');
    if (!before) await scene(facts, width, 'paper', 'light', 'unstar');
  }
  await singleDossier(facts);
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await scene(facts, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (!reports.length || reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
