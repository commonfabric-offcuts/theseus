// Serve the control and candidate in turn from their own working directories.
// Seed an older, unstarred message outside the two-reply dossier preview.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { watchWikiPageErrors } from './wiki_navigation_errors.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side] = process.argv.slice(2);
assert(['chromium', 'webkit', 'fixture'].includes(engine) && ['base', 'head'].includes(side));
await mkdir(out, { recursive: true });
const build = pencilBuild(['reply-stacks.mjs', 'stack-order.mjs', 'topic-pins.mjs']);
const pw = engine === 'fixture' ? null : createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
const report = { engine, side, cases: [] };
let browser;

async function inspect(node, id) {
  const src = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
  const { stackState, drawn } = await import(new URL('reply-stacks.mjs', src).href);
  const list = document.getElementById('messages'), state = stackState(list), root = node.dataset.stack;
  const shown = [...node.querySelectorAll('.message-card[data-id]')].filter(el => el.getClientRects().length);
  const cards = shown.filter(el => el.dataset.id === id);
  const card = cards[0], rect = card?.getBoundingClientRect();
  return { level: node.dataset.fold, bound: state.sections.get(root) === node, count: cards.length,
    shown: shown.map(el => el.dataset.id), drawn: drawn(list, id), folded: card?.dataset.folded === 'true',
    body: card?.innerText, height: rect?.height, starred: state.starred.has(id) ||
      !!state.starredMembers?.get(root)?.ids.includes(id), pinned: state.messagePins?.get(id) === root,
    earlier: [...node.querySelectorAll('.stack-earlier,.stack-record-toggle')].filter(el => el.getClientRects().length)
      .map(el => el.innerText) };
}

async function scene({ origin, actor, agent, token, instance_id }, width) {
  const phone = width === 390, topic_id = 'topic-pin-' + width;
  const row = { width, steps: {}, writes: [], reads: [], errors: [] };
  report.cases.push(row);
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Orchard walk' }] });
  const post = async (label, body, fields) => committed(await control({ method: 'agent_message', topic_id,
    operation_id: topic_id + '-' + label, whole_topic: true, body, ...fields })).message_id;
  const root = await post('root', 'Plan the orchard walk.', { sender: 'person' });
  const reply = (n, body) => post(n, body, { sender: agent,
    post_args: { reply_to: root, reply_without_quote: 'This reply concerns the entire walk.' },
    ...(n === 1 ? { join: true } : {}), ...(n >= 19 ? { read: true } : {}) });
  const words = 'Meet at the north gate. Bring an extra chair for the guide.';
  for (let n = 1; n <= 19; n++) {
    const id = await reply(n, n === 4 ? words : 'Settled note ' + n + '.');
    if (n === 4) row.target = id;
  }
  const message_id = row.target;
  committed(await control({ method: 'stack_act', operation_id: topic_id + '-fold', sender: actor,
    kind: 'stack.level', message_id: root, args: { level: 'folded' } }));
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  committed(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'topic_pin.set', target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
    expected: { authority: { authority_id, authority_epoch } } }));
  const summary = async on => {
    const answer = await control({ method: 'agent_view', actor, name: 'topic_pins', args: { topic_id } });
    assert.deepEqual(answer.pins.map(pin => [pin.kind, pin.id, pin.root_id]), on ? [['message', message_id, root]] : []);
  };
  await summary(true);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, colorScheme: 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  const dossier = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const pin = page.locator('#topic-pins .topic-pin[data-kind=message]');
  const card = dossier.locator('.message-card[data-id="' + message_id + '"]');
  const press = async target => {
    if (!phone) return target.click();
    await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(350);
    await target.tap();
  };
  const write = async (on, target) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON()?.kind === 'topic_pin.set'),
      press(target),
    ]);
    const request = response.request().postDataJSON();
    assert.equal(committed(await response.json()).changed, true);
    assert.equal(request.target.message_id, message_id);
    assert.deepEqual(request.args, { kind: 'message', pinned: on });
    await pin.waitFor({ state: on ? 'visible' : 'detached' });
    await summary(on);
    row.writes.push(on);
  };
  async function step(name, open, pinned = true) {
    row.phase = name;
    if (side === 'head') await card.waitFor({ state: pinned ? 'visible' : 'hidden' });
    await page.waitForTimeout(450);
    const status = row.steps[name] = await dossier.evaluate(inspect, message_id);
    assert.equal(status.bound, true);
    assert.equal(status.level === 'open', open);
    assert.equal(status.starred, false);
    if (side === 'head') {
      assert.equal(status.pinned, pinned);
      assert.equal(status.drawn, pinned);
      assert.equal(status.count, Number(pinned));
      if (pinned) {
        assert.equal(status.folded, false);
        assert.ok(status.height > 0 && status.body.replace(/\s+/g, ' ').includes(words), status.body);
      }
    }
    if (!name.startsWith('unpin')) await page.screenshot({ fullPage: true, path: join(out, width + '-' + name + '.png') });
  }
  try {
    // Only the stack-labelled pagehide performance upload may be cancelled.
    // Route cancelled reads to the same failures as other page errors.
    let navigating = false;
    await watchWikiPageErrors(page, { engine, origin, leaving: () => navigating,
      errors: row.errors, cancelledReads: row.errors });
    const main = request => request.isNavigationRequest() && request.frame() === page.mainFrame();
    page.on('requestfailed', request => { if (main(request)) navigating = false; });
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigating = false; });
    page.on('request', request => {
      if (main(request)) navigating = true;
      if (new URL(request.url()).pathname !== '/api/view') return;
      const { name, args } = request.postDataJSON();
      if (name === 'topic_messages' && args.message_ids?.includes(message_id)) row.reads.push(args);
    });
    await page.goto(origin + '/?topic=' + topic_id);
    await pin.waitFor();
    await dossier.waitFor();
    report.served ??= await verifyPencilBuild(page, build);
    await step('initial', false);
    for (const pass of [1, 2]) {
      for (const open of [true, false]) {
        const label = (open ? 'open-' : 'closed-') + pass;
        await press(dossier.locator('.stack-toggle').first());
        await page.waitForFunction(({ root, open }) =>
          (document.querySelector('#messages [data-stack="' + root + '"]')?.dataset.fold === 'open') === open,
        { root, open });
        await step(label, open);
        if (!phone) await pin.hover();
        await write(false, pin.locator('.topic-pin-remove'));
        await step('unpin-' + label, open, false);
        const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Unpinned.' });
        await write(true, notice.getByRole('button', { name: 'Undo', exact: true }));
        await step('undo-' + label, open);
      }
      await page.reload();
      await pin.waitFor();
      await dossier.waitFor();
      await step('reload-' + pass, false);
    }
    const latest = await reply(20, 'The orchard is open tomorrow.');
    await dossier.locator('.message-card[data-id="' + latest + '"]').waitFor();
    await step('arrival', false);
    assert.deepEqual(row.writes, [false, true, false, true, false, true, false, true]);
    assert.ok(row.reads.every(args => args.topic_id === topic_id && args.message_ids.length <= 100));
    assert.deepEqual(row.errors, []);
  } catch (error) {
    await page.screenshot({ fullPage: true, path: join(out, width + '-failure.png') }).catch(() => {});
    throw error;
  } finally { await page.close(); }
  assert.deepEqual(row.errors, [], 'No late page faults during close');
}

try {
  const setup = await control({ method: 'ready' });
  assert.equal(new URL(setup.origin).hostname, '127.0.0.1');
  if (pw) {
    browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    report.version = browser.version();
  }
  for (const width of browser ? [390, 1280] : [390]) {
    try { await scene(setup, width); }
    catch (error) {
      const row = report.cases.at(-1);
      row.failure = String(error.stack);
      console.error(width, row.phase, row.failure);
      process.exitCode = 1;
    }
  }
} finally {
  try { await browser?.close(); }
  finally {
    report.closed = !browser?.isConnected();
    fixture.stdin.end();
    report.exit = await exit;
    report.stderr = errors();
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
    assert.deepEqual(report.exit, { code: 0, signal: null }, report.stderr);
  }
}
