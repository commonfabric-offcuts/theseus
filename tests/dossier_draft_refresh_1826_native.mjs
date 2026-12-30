// Run this file from the checkout being measured. Pass OUTPUT, chromium|webkit,
// and optionally --control to record the old behavior using the same inputs.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['sidebar-refresh.mjs', 'recorded-refresh.mjs', 'freshness.mjs', 'app-session.mjs']);
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];
const broad = ['workspaces', 'workspace_counts', 'workspace_topics', 'outline_star_pages',
  'people', 'conversation', 'topic_unread', 'wakes', 'topic_open_dossiers', 'pipeline_row', 'unfollowed_outcomes'];
const counts = reads => Object.fromEntries([...new Set(reads.map(r => r.name))].sort()
  .map(name => [name, reads.filter(r => r.name === name).length]));
const field = '#inline-writing-body';
try {
  for (const size of [5, 10]) {
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
    const { control, exit } = fixtureControl(fixture);
    const record = { size, errors: [], saves: [], reads: [] };
    results.push(record);
    const commit = async data => {
      const receipt = await control({ operation_id: crypto.randomUUID(), ...data });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      return receipt.result;
    };
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    try {
      const { origin, actor, agent, instance_id: instance } = await control({ method: 'ready' });
      const topics = Array.from({ length: size }, (_, i) => ({ id: 'notes-' + i, title: 'Survey ' + i, participants: [agent] }));
      const topic = 'planning';
      for (const receipt of await control({ method: 'navigation_topics',
        topics: [...topics, { id: topic, title: 'Planning', participants: [agent] }] })) {
        assert.equal(receipt.status, 'committed');
      }
      const expanded = {};
      for (const { id, title } of topics) {
        const { folder } = await commit({ method: 'folder', kind: 'folder.create',
          target: { workspace_id: 'w1' }, args: { name: title + ' folder', topic_ids: [id] } });
        expanded[folder.id] = true;
      }
      await context.addInitScript(({ actor, instance, expanded }) => {
        sessionStorage.setItem('aim-next.folder-open.' + JSON.stringify([instance, actor]), JSON.stringify(expanded));
        sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
        localStorage.setItem('theseus-look', 'paper');
      }, { actor, instance, expanded });
      const open = async tab => {
        tab.setDefaultTimeout(10000);
        tab.on('pageerror', error => record.errors.push(error.message));
        await tab.goto(origin + '/?topic=' + topic);
        await tab.locator('body[data-ready=true]').waitFor();
        await tab.locator('#outline .ol-folder-list a[data-topic-id^="notes-"]').nth(size - 1).waitFor();
        if (!await tab.locator(field).isVisible()) await tab.locator('#new-message').click();
        await tab.locator(field).waitFor();
        await tab.waitForLoadState('networkidle');
        await tab.locator('html:not([data-rails-reading])').waitFor();
      };
      await open(page);
      record.assets = await verifyPencilBuild(page, build);
      const editor = page.locator(field);
      await editor.click();
      // The folder and its topic link can stay mounted while the star lists beside the link are replaced.
      await page.evaluate(() => {
        const changes = window.folderChanges = { added: 0, removed: 0, childLists: 0, inFolders: 0, targets: {} };
        new MutationObserver(entries => {
          for (const entry of entries) {
            changes.childLists++;
            if (entry.target.closest?.('.ol-folder')) changes.inFolders++;
            changes.added += entry.addedNodes.length;
            changes.removed += entry.removedNodes.length;
            for (const node of [...entry.addedNodes, ...entry.removedNodes]) {
              const key = entry.target.className + ' > ' + (node.className || node.nodeName);
              changes.targets[key] = (changes.targets[key] ?? 0) + 1;
            }
          }
        }).observe(document.querySelector('#outline'), { childList: true, subtree: true });
      });
      // Attribute each Chromium bootstrap to its asynchronous caller without
      // wrapping production fetch, changing the application or logging bodies.
      const cdp = engine === 'chromium' ? await context.newCDPSession(page) : null;
      const stacks = [];
      if (cdp) {
        await cdp.send('Network.enable');
        await cdp.send('Debugger.enable');
        await cdp.send('Debugger.setAsyncCallStackDepth', { maxDepth: 32 });
        cdp.on('Network.requestWillBeSent', ({ request, initiator }) => {
          if (new URL(request.url).pathname !== '/api/bootstrap') return;
          const frames = [];
          for (let stack = initiator.stack; stack; stack = stack.parent) {
            for (const frame of stack.callFrames) frames.push(frame.functionName);
          }
          stacks.push(frames);
        });
      }
      let start = Date.now();
      const observe = request => {
        const path = new URL(request.url()).pathname, at = Date.now() - start;
        if (path === '/api/bootstrap') record.reads.push({ at, name: 'bootstrap' });
        if (path === '/api/view') record.reads.push({ at, name: request.postDataJSON().name });
        if (path === '/api/command' && request.postDataJSON().kind === 'draft.save') {
          const { body, source_ref } = request.postDataJSON().args;
          record.saves.push({ at, length: body.length, source_ref });
        }
      };
      page.on('request', observe);
      await page.waitForTimeout(12000);
      assert.equal(record.saves.length, 0);
      record.idle = { ms: Date.now() - start, reads: record.reads, totals: counts(record.reads),
        mutations: await page.evaluate(() => {
          const idle = { ...window.folderChanges };
          for (const key in window.folderChanges) window.folderChanges[key] = key === 'targets' ? {} : 0;
          return idle;
        }) };
      record.reads = [];
      start = Date.now();
      let text = '';
      while (Date.now() - start < 12000) {
        const letter = 'field notes '[text.length % 12];
        await page.keyboard.type(letter);
        text += letter;
        await page.waitForTimeout(100);
      }
      record.typingMs = Date.now() - start;
      await page.waitForTimeout(2100);
      await page.waitForLoadState('networkidle');
      record.observedMs = Date.now() - start;
      page.off('request', observe);
      if (cdp) {
        await cdp.detach();
        const boot = [...record.idle.reads, ...record.reads].filter(r => r.name === 'bootstrap');
        assert.equal(boot.length, stacks.length);
        for (const [i, frames] of stacks.entries()) {
          const read = boot[i];
          read.stack = frames.slice(frames.indexOf('bootstrap'), frames.indexOf('bootstrap') + 18);
          if (frames.includes('refreshSharedReply')) read.caller = 'editor';
          else if (frames.includes('confirm') && frames.includes('retireOwn')) read.caller = 'journal';
          else read.caller = 'other';
        }
      }
      record.mutations = await page.evaluate(() => window.folderChanges);
      record.totals = counts(record.reads);
      for (const [i, save] of record.saves.entries()) {
        const window = record.reads.filter(r => r.at >= save.at && r.at < (record.saves[i + 1]?.at ?? Infinity));
        save.reads = counts(window);
        if (cdp) save.bootstrapCallers = counts(window.filter(r => r.caller).map(r => ({ name: r.caller })));
      }
      console.log(size, 'folders', record.saves.length, 'saves', record.mutations, record.totals);
      await page.screenshot({ path: join(out, size + '-saved.png') });
      assert.ok(record.saves.length >= 5);
      assert.equal(await editor.inputValue(), text);
      const scope = { source_ref: { kind: 'topic', id: topic }, topic_id: topic };
      assert.deepEqual(record.saves.at(-1).source_ref, scope.source_ref);
      const state = await control({ method: 'agent_view', actor, name: 'editor_state', args: scope });
      assert.equal(state.draft.body, text);
      record.indicator = await page.locator('#inline-save-state').getAttribute('data-save');
      assert.equal(record.indicator, 'saved');
      assert.ok(record.totals.changes, 'live changes were observed');
      if (mode === '--control') {
        assert.ok(record.totals.workspace_topics && record.mutations.inFolders && record.mutations.removed && record.mutations.added);
      } else {
        assert.equal(record.mutations.childLists, 0, JSON.stringify(record.mutations));
        for (const name of broad) assert.equal(record.totals[name] ?? 0, 0, name);
        if (cdp) assert.deepEqual(record.reads.filter(r => r.caller === 'other'), []);
      }
      // Outside the private-only window a real change must still paint between saves.
      const pip = page.locator('#outline .ol-folder-list a[data-topic-id="notes-0"] .rail-pip[data-lands=unread]');
      assert.equal(await pip.count(), 0);
      const sent = Date.now();
      await commit({ method: 'agent_message', topic_id: 'notes-0', sender: agent, whole_topic: true,
        body: 'New survey report', post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'Field update.' } });
      await pip.waitFor({ state: 'attached', timeout: 3000 });
      record.messageToUnreadMs = Date.now() - sent;
      assert.equal(await editor.inputValue(), text);
      // An independent tab must recover the saved draft and see the next live edit.
      const peer = await context.newPage();
      await open(peer);
      assert.equal(await peer.locator(field).inputValue(), text);
      await page.bringToFront();
      const update = text + 'updated';
      await editor.fill(update);
      await peer.waitForFunction(({ field, update }) => document.querySelector(field)?.value === update, { field, update });
      record.peerUpdated = true;
      assert.deepEqual(record.errors, []);
    } catch (error) {
      record.error = error.stack;
      await page.screenshot({ path: join(out, size + '-error.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      fixture.stdin.end();
      await exit;
      await writeFile(join(out, 'results.json'), JSON.stringify({ head, tree, build, engine, results }, null, 2));
    }
  }
} finally {
  await browser.close();
}
