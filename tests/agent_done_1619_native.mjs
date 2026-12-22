// Run from the checkout being served: node tests/agent_done_1619_native.mjs OUT chromium|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['archive-shelf.mjs', 'archive-shelf.css', 'stack-feed.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    const id = [engine, width, look].join('-'), phone = width === 390;
    const topic = 'harbor-' + id;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor cleanup' }] });
    let serial = 0;
    const commit = async args => {
      const receipt = await control({ operation_id: topic + '-' + ++serial, topic_id: topic, sender: agent, ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      return receipt.result;
    };
    const post = async (body, options) => (await commit({ method: 'agent_message', source: 'topic', body,
      divergence_reason: 'Separate harbor record', ...options })).message_id;
    const done = await post('Dock repairs complete', { join: true });
    const archive = await post('Old harbor map');
    const request = await post('Mark the repairs done and archive the old map.', {
      sender: 'person', whole_topic: true, post_args: { addressees: [agent], intent: 'tell' },
    });
    for (const root of [done, archive]) {
      const action = await commit({ method: 'archive_for', request_id: request, root, ...(root === done && { done: true }) });
      assert.equal(action.archived_by, agent);
      assert.equal(action.reader_id, actor);
    }

    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const row = { id, errors: [], restored: [] };
    results.push(row);
    let reloading = false;
    row.reloadReadCancellations = [];
    page.on('pageerror', error => {
      const line = (error.stack ?? error.message).split('\n')[0];
      // WebKit reports in-flight reads cancelled by document replacement.
      if (engine === 'webkit' && reloading &&
          line === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.') {
        row.reloadReadCancellations.push(line);
      } else row.errors.push(line);
    });
    page.setDefaultTimeout(8000);
    const press = el => phone ? el.tap() : el.click();
    const shot = label => page.screenshot({ path: join(out, id + '-' + label + '.png') });
    const shelf = page.locator('#archive-shelf');
    const tile = root => shelf.locator('.shelf-dossier[data-id="' + root + '"]');
    const show = async label => {
      const rail = page.locator('#things-open');
      if (phone && await rail.getAttribute('aria-expanded') !== 'true') await press(rail);
      const toggle = shelf.locator('.archive-shelf-head [aria-label="' + label + '"]');
      await toggle.waitFor();
      if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
    };
    try {
      await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      row.assets = await verifyPencilBuild(page, build);
      for (const root of [done, archive]) {
        const label = root === done ? 'Done' : 'Archived';
        await show(label);
        const replica = tile(root), by = replica.locator('.shelf-attribution');
        await by.waitFor();
        await by.scrollIntoViewIfNeeded();
        const attribution = label + ' by ' + agent;
        assert.equal(await by.textContent(), attribution);
        const name = await replica.getAttribute('aria-label');
        assert.ok(name.endsWith(attribution), name);
        assert.equal(name.startsWith('Done, '), root === done);
        row[label] = name;
        await shot(label);
        if (phone) await press(replica.locator('..').locator('.shelf-menu'));
        else await replica.press('Shift+F10');
        const restore = page.getByRole('menuitem', { name: 'Bring back', exact: true });
        await restore.waitFor();
        await shot(label + '-menu');
        const answer = page.waitForResponse(response => {
          if (!response.url().endsWith('/api/command')) return false;
          const command = response.request().postDataJSON();
          return command.kind === 'stack.aside' && command.target.message_id === root && command.args.through === null;
        });
        answer.catch(() => {}); // The press can fail before the response wait ends.
        await press(restore);
        const receipt = await (await answer).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
        await replica.waitFor({ state: 'detached' });
        // The row leaves before refreshed totals remove the empty fold and move its neighbour.
        await shelf.locator('.archive-shelf-head [aria-label="' + label + '"]:not([hidden])')
          .waitFor({ state: 'detached' });
        // The rail can group both unaddressed messages into a single Notices row.
        await page.locator('#messages .message-card[data-id="' + root + '"]').waitFor();
        const open = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers', args: { topic_id: topic } });
        assert.ok(open.items.some(item => item.root_id === root));
        row.restored.push(root);
        await shot(label + '-restored');
      }

      // A personal Mark done supersedes agent credit, but Undo restores it.
      const map = await post('Second edition of the map');
      const fileMap = await post('Archive the second edition.', {
        sender: 'person', whole_topic: true, post_args: { addressees: [agent], intent: 'tell' },
      });
      await commit({ method: 'archive_for', request_id: fileMap, root: map });
      const reload = async () => {
        reloading = true;
        try { await page.reload({ waitUntil: 'commit' }); }
        finally { reloading = false; }
        await page.locator('body[data-ready=true]').waitFor();
      };
      const replica = tile(map), by = replica.locator('.shelf-attribution');
      const act = async (button, check) => {
        const [response] = await Promise.all([page.waitForResponse(response => {
          if (!response.url().endsWith('/api/command')) return false;
          const command = response.request().postDataJSON();
          return command.kind === 'stack.aside' && command.target.message_id === map && check(command.args);
        }), press(button)]);
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
        return receipt.result;
      };
      const personal = async label => {
        await show('Done');
        await replica.and(page.locator('[aria-label^="Done, "]')).waitFor();
        assert.equal(await by.isHidden(), true);
        assert.equal(await by.textContent(), '');
        row[label] = await replica.getAttribute('aria-label');
        assert.doesNotMatch(row[label], / by /);
        await shot(label);
      };
      const delegated = async label => {
        await show('Archived');
        await by.waitFor();
        assert.equal(await by.textContent(), 'Archived by ' + agent);
        row[label] = await replica.getAttribute('aria-label');
        assert.ok(row[label].endsWith('Archived by ' + agent));
        assert.ok(!row[label].startsWith('Done, '));
        await shot(label);
      };
      await reload();
      await delegated('before-reader');
      for (const phase of ['first', 'second']) {
        if (phone) await press(replica.locator('..').locator('.shelf-menu'));
        else await replica.press('Shift+F10');
        const mark = page.getByRole('menuitem', { name: /^Mark done/ });
        const result = await act(mark, args => args.done === true);
        await personal('reader-' + phase);
        if (phase === 'first') {
          const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Marked done' }).getByRole('button', { name: /Undo/ });
          await act(undo, args => args.undo_done === result.done.operation_id);
          await delegated('undo');
        }
        await reload();
        if (phase === 'first') await delegated('undo-reload');
        else await personal('reader-reload');
      }
      assert.deepEqual(row.errors, []);
      console.log(id, row.Done, row.Archived, 'restored', row.restored.length);
    } catch (error) {
      row.controls = await shelf.locator('button').evaluateAll(buttons =>
        buttons.map(el => [el.className, el.getAttribute('aria-label'), el.hidden]));
      await shot('error').catch(() => {});
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'observations.json'), JSON.stringify(results, null, 2));
}
