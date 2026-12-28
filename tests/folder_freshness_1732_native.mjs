// Run from either checkout with OUTPUT and chromium|webkit.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['outline-rail.mjs', 'outline-folders.mjs', 'sidebar-refresh.mjs']);
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];
try {
  for (const [width, look] of [[1280, 'paper'], [390, 'black'], [1280, 'black'], [390, 'paper']]) {
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
    const { control, exit } = fixtureControl(fixture);
    const commit = async args => {
      const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const phone = width === 390, label = width + '-' + look;
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    const page = await context.newPage();
    const errors = [], steps = [], commands = [];
    results.push({ label, errors, steps, commands });
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command')) {
        const { kind, target } = request.postDataJSON();
        commands.push({ kind, target });
      }
    });
    // Delay the real commit notifications across a navigation. The new
    // baseline already includes the change, so no later delta can repair it.
    let hold = false;
    const held = [];
    await page.routeWebSocket('**/api/live', socket => {
      socket.connectToServer().onMessage(frame => {
        if (hold) held.push(() => socket.send(frame));
        else socket.send(frame);
      });
    });
    page.setDefaultTimeout(10000);
    try {
      const { origin, actor, agent, instance_id: instance } = await control({ method: 'ready' });
      const topics = [['harbor', 'Harbor survey'], ['ridge', 'Ridge survey'], ['away', 'Trip planning']];
      await control({ method: 'navigation_topics', topics: topics.map(([id, title]) => ({ id, title, participants: [agent] })) });
      const { folder } = await commit({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
        args: { name: 'Field notes', topic_ids: ['harbor'] } });
      const post = (topic_id, body) => commit({ method: 'agent_message', topic_id, sender: agent, whole_topic: true,
        body, post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'An independent field report.' } });
      const view = (name, args) => control({ method: 'agent_view', actor, name, args });
      const archive = async (topic_id, { message_id }) => {
        const answer = await view('topic_messages', { topic_id, limit: 10 });
        const { seq } = answer.items.find(item => item.id === message_id);
        await commit({ method: 'stack_act', sender: actor, kind: 'stack.aside', message_id, args: { through: seq, clear_new: true } });
      };
      await context.addInitScript(({ instance, actor, folder, look }) => {
        localStorage.setItem('theseus-look', look);
        const key = JSON.stringify([instance, actor]);
        sessionStorage.setItem('aim-next.outline-open.' + key, JSON.stringify({ w1: true }));
        sessionStorage.setItem('aim-next.folder-open.' + key, JSON.stringify({ [folder.id]: true }));
      }, { instance, actor, folder, look });
      await page.goto(origin + '/?topic=away');
      await page.locator('body[data-ready=true]').waitFor();
      await verifyPencilBuild(page, build);
      assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.dataset.look]), [width, look]);
      const open = async () => {
        if (phone && await page.locator('#rail-open').isVisible()) await page.locator('#rail-open').tap();
      };
      const link = id => page.locator('#outline ' + (id === 'harbor' ? '.ol-folder[data-folder-id="' + folder.id + '"] ' : '') +
        'a.nav-item[data-topic-id="' + id + '"]');
      const navigate = async id => {
        if (phone) await link(id).tap(); else await link(id).click();
        await page.waitForURL(url => url.searchParams.get('topic') === id);
        await page.locator('body[data-ready=true]').waitFor();
      };
      await open();
      await link('harbor').waitFor();
      const initial = await link('harbor').elementHandle();
      const check = async (cycle, action, filed, root) => {
        for (const [id, expected] of [['harbor', filed], ['ridge', root]]) {
          const args = { workspace_id: 'w1', limit: 50, ...(id === 'harbor' ? { folder_id: folder.id } : { scope: 'root' }) };
          const { items } = await view('workspace_topics', args);
          const item = items.find(row => row.id === id);
          assert.equal(item.unread, expected, JSON.stringify(item));
          const row = link(id);
          await row.waitFor();
          await row.locator('.rail-pip[data-lands=unread]').waitFor({ state: expected ? 'attached' : 'detached' });
          await page.waitForFunction(({ row, n }) => Number(row.querySelector('.rail-need')?.textContent ?? 0) === n,
            { row: await row.elementHandle(), n: item.needs_you });
          steps.push({ cycle, action, id, unread: item.unread, badge: item.needs_you });
        }
        assert.ok(await link('harbor').evaluate((node, original) => node === original, initial));
        if (cycle === 1) await page.screenshot({ path: join(out, label + '-' + action + '.png') });
      };
      for (const cycle of [1, 2]) {
        const filed = await post('harbor', 'The pier is open. Report ' + cycle);
        await post('harbor', 'The boat is ready. Report ' + cycle);
        const root = await post('ridge', 'The trail is clear. Report ' + cycle);
        await check(cycle, 'arrival', 2, 1);
        await archive('harbor', filed);
        await archive('ridge', root);
        await check(cycle, 'archive', 1, 0);
        const [read] = await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'topic.read_through' &&
          response.request().postDataJSON()?.target?.topic_id === 'harbor'), navigate('harbor')]);
        assert.equal((await read.json()).status, 'committed');
        await open();
        await check(cycle, 'read', 0, 0);
        await navigate('away');
        await open();
        await check(cycle, 'away', 0, 0);
        await navigate('harbor');
        await open();
        await check(cycle, 'return', 0, 0);
        await navigate('away');
        await open();
        await page.waitForLoadState('networkidle');
        hold = true;
        const late = await post('harbor', 'Delayed field report ' + cycle);
        assert.equal(await link('harbor').locator('.rail-need').count(), 0);
        await navigate('ridge');
        await open();
        await check(cycle, 'baseline', 1, 0);
        await archive('harbor', late);
        await navigate('away');
        await open();
        await check(cycle, 'restored', 0, 0);
        assert.ok(held.length, 'live commit notifications were delayed');
        hold = false;
        for (const deliver of held.splice(0)) deliver();
      }
      assert.deepEqual(errors, []);
      console.log(label, steps.length, 'checks passed');
    } catch (error) {
      console.log(label, errors, commands, steps.at(-1), await page.locator('#outline').innerText({ timeout: 1500 }).catch(() => ''));
      await page.screenshot({ path: join(out, label + '-error.png') });
      throw error;
    } finally {
      await context.close();
      fixture.stdin.end();
      await exit;
    }
  }
} finally {
  await writeFile(join(out, 'results.json'), JSON.stringify({ head, tree, engine, version: browser.version(), build, results }, null, 2));
  await browser.close();
}
