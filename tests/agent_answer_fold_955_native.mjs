// Run from the chosen checkout with AIM_ENGINE, AIM_CHROME, AIM_PLAYWRIGHT_CORE (index.mjs).
// Set AIM_955_BASELINE=1 only on the pre-2125 control that still writes the automatic fold.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import net from 'node:net';
import { fixtureControl } from './fixture_control.mjs';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE), engine = process.env.AIM_ENGINE ?? 'chromium';
const evidence = process.argv[2], baseline = process.env.AIM_955_BASELINE === '1';
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const ps = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).trim().split('\n').map(line => {
  const [, pid, ppid, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/); return { pid: +pid, ppid: +ppid, command };
});
const results = [], cleanup = {}, owned = new Set(); let browser, profile, origin, failure;
function retainChildren() {
  const list = ps(); for (let changed = true; changed;) { changed = false;
    for (const p of list) if (owned.has(p.ppid) && !owned.has(p.pid)) { owned.add(p.pid); changed = true; }
  }
}
const snapshot = (page, id) => page.evaluate(id => {
  const card = document.querySelector(`.message-card[data-id="${id}"]`), entry = document.querySelector(`.message-fold[data-id="${id}"]`);
  const line = card?.querySelector(':scope > .message-folded') ?? entry?.querySelector(':scope > .fold-line'), shown = node => Boolean(node?.getBoundingClientRect().height);
  return { cardShown: shown(card), lineShown: shown(line), lineText: line?.textContent, lineExpanded: line?.getAttribute('aria-expanded'),
    folded: card?.dataset.folded === 'true', bodyShown: shown(card?.querySelector(':scope > .message-preview')),
    cardClass: card?.className, entryClass: entry?.className, text: card?.textContent };
}, id);
try {
  const facts = await control({ method: 'ready' }); origin = facts.origin;
  const committed = value => { assert.equal(value.status, 'committed', JSON.stringify(value.error)); return value.result; };
  const view = async (topic_id, id) => {
    const answer = await control({ method: 'agent_view', actor: facts.actor, name: 'topic_messages',
      args: { topic_id, message_ids: [id] } });
    assert.equal(answer.items[0].id, id);
    return answer.items[0].acts;
  };
  profile = await mkdtemp(`${evidence}/${engine}-profile-`);
  const persistent = await playwright[engine].launchPersistentContext(profile, { headless: true,
    ...(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {}) });
  browser = persistent.browser(); for (const p of ps()) if (p.command.includes(profile)) owned.add(p.pid); retainChildren(); assert.ok(owned.size);
  for (const layout of ['cards', 'chat']) for (const mode of ['plain', 'star', 'note'])
    for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
      const key = [engine, layout, mode, width, colorScheme].join('-'), topic_id = 'walk-' + key;
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Orchard walk', participants: [facts.agent] }] });
      const post = async (suffix, sender, body, post_args = {}) => committed(await control({
        method: 'agent_message', operation_id: key + '-' + suffix, topic_id, sender, whole_topic: true, body, post_args,
      })).message_id;
      const root = await post('root', 'person', 'Let’s plan a walk.');
      const parent = await post('parent', 'person', 'Can we take the path along the stream?', { reply_to: root });
      const reply = suffix => post(suffix, facts.agent, 'The path is clear. ' + suffix, {
        reply_to: parent, reply_without_quote: 'The answer concerns the whole route.', addressees: [facts.actor], intent: 'tell',
      });
      const act = async (kind, message_id, args) => committed(await control({ method: 'stack_act', operation_id: key + '-' + kind,
        sender: facts.actor, kind, message_id, args }));
      await act('stack.level', root, { level: 'open', view: layout });
      if (mode === 'star') await act('message.star', parent, { starred: true });
      if (mode === 'note') committed(await control({ method: 'private_writing', operation_id: key + '-note', kind: 'note',
        sender: 'person', topic_id, message_id: parent, body: 'I want to revisit this route.' }));
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
        isMobile: phone, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage(), pageErrors = [], cancelledReads = [], steps = [];
      page.setDefaultTimeout(8000);
      // WebKit can cancel a fixture read as the old document leaves. Record
      // only this origin's view error up to navigation commit, never a write.
      const viewError = origin + '/api/view due to access control checks.';
      let reloading = false;
      page.on('pageerror', error => {
        const message = error.message.replace(/^Fetch API cannot load /, '');
        if (engine === 'webkit' && reloading && (message === viewError || message === viewError.slice('http:/'.length)))
          cancelledReads.push(error.message);
        else pageErrors.push(error.message);
      });
      const stack = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const card = stack.locator(`.message-card[data-id="${parent}"]`);
      const words = card.locator(':scope > .message-preview'), line = card.locator(':scope > .message-folded');
      const check = async (step, folded, revision) => {
        const acts = await view(topic_id, parent);
        const state = { step, folded: acts.folded, revision: acts.fold_revision };
        steps.push(state);
        assert.deepEqual([state.folded, state.revision], [folded, revision], step);
        await (folded ? line : words).waitFor({ state: 'visible' });
        state.page = await snapshot(page, parent);
        assert.equal(await stack.getAttribute('data-view'), layout);
        assert.equal(await stack.getAttribute('data-fold'), 'open');
        assert.equal(state.page.folded, folded);
        assert.equal(state.page.bodyShown, !folded);
        if (!folded) {
          assert.match(await words.innerText(), /path along the stream/);
          if (layout === 'chat') assert.equal(await card.getAttribute('data-chat-bubble'), 'own');
        }
      };
      const manual = async folded => {
        const pending = page.waitForResponse(response => {
          if (!response.url().endsWith('/api/command')) return false;
          const command = response.request().postDataJSON();
          return command.kind === 'message.fold' && command.target.message_id === parent && command.args.folded === folded;
        });
        const press = async () => {
          if (folded) {
            // The message-only menu has no Fold entry. Use the card shortcut.
            await card.focus();
            await page.keyboard.press('x');
          } else if (phone) {
            await line.tap({ position: { x: 8, y: (await line.boundingBox()).height / 2 } });
          } else await line.click();
        };
        const [response] = await Promise.all([pending, press()]);
        assert.equal(committed(await response.json()).folded, folded);
      };
      let error;
      try {
        await page.goto(origin + '/?topic=' + topic_id);
        await page.locator('body[data-ready=true]').waitFor();
        await check('before', false, 0);
        const arrival = async suffix => {
          const answer = await reply(suffix);
          await stack.locator(`.message-card[data-id="${answer}"]`).waitFor({ state: 'visible' });
        };
        await arrival('answer');
        const automatic = baseline && mode === 'plain';
        await check('answered', automatic, automatic ? 1 : 0);
        if (mode === 'plain') {
          await page.screenshot({ path: `${evidence}/${key}.png` });
          if (automatic) {
            await manual(false);
            await check('control-unfold', false, 2);
          }
          const start = automatic ? 2 : 0;
          await manual(true);
          await check('manual-fold', true, start + 1);
          await arrival('again');
          await check('fold-preserved', true, start + 1);
          await manual(false);
          await check('manual-unfold', false, start + 2);
          await arrival('last');
          await check('unfold-preserved', false, start + 2);
        }
        reloading = true;
        try { await page.reload({ waitUntil: 'commit' }); } finally { reloading = false; }
        await page.locator('body[data-ready=true]').waitFor();
        await check('reload', false, mode === 'plain' ? (automatic ? 4 : 2) : 0);
        assert.deepEqual(pageErrors, []);
      } catch (caught) {
        error = caught.stack;
        console.error(key, error);
        await page.screenshot({ path: `${evidence}/${key}-error.png` }).catch(() => {});
        if (steps.length) steps.at(-1).failure = await snapshot(page, parent).catch(() => null);
        throw caught;
      } finally {
        results.push({ key, root, parent, steps, pageErrors, cancelledReads, error: error ?? null });
        await context.close();
        await writeFile(`${evidence}/observations.json`, JSON.stringify(results, null, 2));
      }
    }
} catch (caught) { failure = caught; }
finally {
  if (browser) { retainChildren(); await browser.close(); cleanup.browserClosed = !browser.isConnected(); }
  const after = ps(); cleanup.ownedPids = [...owned]; cleanup.remainingOwned = after.filter(p => owned.has(p.pid));
  cleanup.profileProcesses = profile ? after.filter(p => p.command.includes(profile)) : [];
  if (profile && cleanup.browserClosed && !cleanup.remainingOwned.length && !cleanup.profileProcesses.length) {
    await rm(profile, { recursive: true }); cleanup.profileRemoved = await access(profile).then(() => false, () => true);
  }
  fixture.stdin.end(); cleanup.fixtureExit = await exit; cleanup.fixtureErrors = errors(); cleanup.fixturePid = fixture.pid;
  cleanup.fixtureAbsent = !ps().some(p => p.pid === fixture.pid);
  if (origin) cleanup.portClosed = await new Promise(resolve => {
    const url = new URL(origin), socket = net.createConnection({ host: url.hostname, port: +url.port });
    socket.once('connect', () => { socket.destroy(); resolve(false); }); socket.once('error', () => resolve(true));
  });
  await writeFile(`${evidence}/results.json`, JSON.stringify({ results, cleanup, failure: failure?.stack ?? null }, null, 2));
}
assert.equal(cleanup.fixtureExit.code, 0); assert.equal(cleanup.fixtureAbsent, true); assert.equal(cleanup.portClosed, true);
if (failure) throw failure;
assert.equal(cleanup.browserClosed, true); assert.deepEqual(cleanup.remainingOwned, []); assert.deepEqual(cleanup.profileProcesses, []);
assert.equal(results.length, 24);
assert.ok(results.every(result => !result.error), 'agent replies and protected/manual controls pass in Chat and Cards');
console.log(JSON.stringify({ passed: results.length, cleanup }));
