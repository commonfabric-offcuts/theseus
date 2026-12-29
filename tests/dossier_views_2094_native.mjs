// Run against each served build. --before reproduces the missing glyph on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2), before = mode === '--before';
assert.ok(out && ['chromium', 'webkit'].includes(engine) && (!mode || before));
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-settings.mjs', 'message-menu.mjs', 'glyphs.mjs', 'topic-menu-items.mjs']);
const keys = ['new-cards', 'new-chat', 'recent-5', 'recent-7', 'recent-15', 'recent-30'];
const icons = ['stack', 'conversation', 'latest', 'latest', 'latest', 'latest'];
const report = { engine, before, build, cases: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, agent, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const post = async (topic_id, body) => {
    const receipt = await control({ method: 'agent_message', operation_id: randomUUID(),
      topic_id, body, sender: 'person', whole_topic: true });
    assert.equal(receipt.status, 'committed');
    return receipt.result.message_id;
  };
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const surface of ['topic', 'conversation']) {
    const key = [surface, width, look].join('-'), phone = width === 390;
    let topic, earlier;
    if (surface === 'conversation') {
      const receipt = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind: 'workspace.create',
        target: {}, args: { id: key, title: 'Field notes', team: [agent], coordinator: agent },
        expected: { authority: { authority_id, authority_epoch } } });
      assert.equal(receipt.status, 'committed');
      topic = receipt.result.conversation_id;
      earlier = await post(topic, 'Earlier field notes');
    } else {
      topic = key;
      const [created] = await control({ method: 'navigation_topics',
        topics: [{ id: topic, title: 'Field notes', participants: [agent] }] });
      assert.equal(created.status, 'committed');
      earlier = created.result.message_id;
    }
    const sample = { key, topic, errors: [], navigationCancellations: [], writes: [], menus: [] };
    report.cases.push(sample);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    // WebKit can cancel reads on document replacement. Keep those errors in the report.
    let navigating = false;
    const reload = async () => {
      navigating = true;
      try { await page.reload(); } finally { navigating = false; }
    };
    const viewError = origin + '/api/view due to access control checks.';
    page.on('pageerror', error => {
      const message = error.message.replace(/^Fetch API cannot load /, '');
      if (engine === 'webkit' && navigating && (message === viewError || message === viewError.slice('http:/'.length)))
        sample.navigationCancellations.push(error.message);
      else sample.errors.push(error.message);
    });
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/command') return;
      const body = request.postDataJSON();
      if (body.kind === 'dossier_defaults.set') sample.writes.push(body.operation_id);
    });
    const press = row => phone ? row.tap() : row.click();
    const capture = label => page.screenshot({ path: join(out, key + '-' + label + '.png'), animations: 'disabled' });
    const stack = id => page.locator('#messages .reply-stack[data-stack="' + id + '"]');
    const menu = page.getByRole('menu', { name: 'My dossier views in this topic', exact: true });
    const entry = page.locator('[role=menu] [data-menu-key=dossier-defaults]');
    const open = async (view, count) => {
      await press(page.locator(surface === 'topic' ? '#topic-menu' : '#outcome-menu'));
      assert.equal(await entry.textContent(), 'Dossier views…');
      if (before && surface === 'conversation') {
        await Promise.all([page.waitForEvent('pageerror'), press(entry)]);
      } else await press(entry);
      await entry.waitFor({ state: 'detached' });
      if (before) return;
      await menu.waitFor();
      assert.equal(await page.locator('[role=menu]:visible').count(), 1);
      const rows = await menu.getByRole('menuitemcheckbox').evaluateAll(items => items.map(item => ({
        key: item.dataset.menuKey, checked: item.getAttribute('aria-checked'),
        glyph: item.querySelector('[data-glyph]')?.dataset.glyph,
      })));
      const checked = ['new-' + view, 'recent-' + count];
      assert.deepEqual(rows, keys.map((key, i) => ({ key, checked: String(checked.includes(key)), glyph: icons[i] })));
      sample.menus.push(checked);
    };
    const save = async (choice, args, revision, count) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
          r.request().postDataJSON()?.kind === 'dossier_defaults.set'),
        press(menu.locator('[data-menu-key="' + choice + '"]')),
      ]);
      const request = response.request().postDataJSON(), receipt = await response.json();
      assert.equal(request.target.topic_id, topic);
      assert.deepEqual(request.args, args);
      assert.equal(request.expected.default_revision, revision - 1);
      assert.equal(receipt.operation_id, request.operation_id);
      assert.equal(receipt.recorded, true);
      assert.equal(receipt.status, 'committed');
      const { default_view, reply_count, default_revision } = receipt.result;
      assert.deepEqual([default_view, reply_count, default_revision], ['chat', count, revision]);
      await menu.waitFor({ state: 'detached' });
    };
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?' + surface + '=' + key);
      await page.locator('body[data-ready=true]').waitFor();
      if (!report.served) report.served = await verifyPencilBuild(page, build);
      await stack(earlier).waitFor();
      assert.equal(await stack(earlier).getAttribute('data-view'), 'cards');
      await open('cards', 7);
      if (before) {
        const problem = 'No glyph called undefined.';
        if (surface === 'topic') {
          // The outline catches this error. Its notice is offscreen on a phone.
          await page.getByText('The action could not be performed: ' + problem, { exact: true }).first().waitFor({ state: 'attached' });
        } else {
          assert.deepEqual(sample.errors, [problem]);
        }
        assert.ok(sample.errors.every(error => error === problem));
        assert.equal(await menu.count(), 0);
        assert.deepEqual(sample.writes, []);
        sample.reproduced = problem;
        await capture('before');
        continue;
      }
      await capture('initial');
      await save('new-chat', { view: 'chat' }, 1, 7);
      await open('chat', 7);
      await save('recent-15', { count: 15 }, 2, 15);
      await open('chat', 15);
      await reload();
      await page.locator('body[data-ready=true]').waitFor();
      await open('chat', 15);
      await capture('reloaded');
      if (phone) {
        const box = await menu.boundingBox();
        assert.ok(box.y > 20);
        await page.touchscreen.tap(width / 2, box.y - 12);
      } else await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      const later = await post(topic, 'New field notes');
      await reload();
      await stack(later).waitFor();
      assert.equal(await stack(later).getAttribute('data-view'), 'chat');
      assert.equal(await stack(earlier).getAttribute('data-view'), 'cards');
      assert.equal(sample.writes.length, 2);
      assert.equal(new Set(sample.writes).size, 2);
      assert.deepEqual(sample.errors, []);
      sample.newChat = later;
      await capture('new-chat');
    } catch (error) {
      sample.failure = String(error);
      await capture('failure');
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  report.cleanup = { closed: !browser?.isConnected(), fixtureExit: await exit, fixtureErrors: errors() };
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(report.cleanup, { closed: true, fixtureExit: { code: 0, signal: null }, fixtureErrors: '' });
}
console.log(engine, before ? 'reproduced' : 'passed', report.cases.length);
