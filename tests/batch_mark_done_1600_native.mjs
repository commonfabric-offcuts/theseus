import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { readingSeed } from './topic_reading_native.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = [];
let browser;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['bookends', 'paper', 'black']) {
    const phone = width === 390;
    const cell = `${engine}-${width}-${look}`;
    const topic_id = 'trails-' + cell;
    const dossier = body => ({ sender: agent, body, join: true, addressees: [actor], read: true,
      divergence_reason: 'An independent trail report.' });
    const { ridge, creek, map } = await readingSeed(control)(topic_id, [
      ['map', dossier('Update the trail map')], ['ridge', dossier('Ridge survey')], ['creek', dossier('Creek crossing')],
    ]);
    // Give each dossier a reply so the rail does not group lone posts into Notices.
    for (const root of [map, ridge, creek]) {
      const reply = await control({ method: 'agent_message', topic_id, sender: agent, reply_to: root,
        read: true, reply_without_quote: 'Field update.', body: 'Survey complete.', operation_id: root + '-reply' });
      assert.equal(reply.status, 'committed');
    }
    const star = await control({ method: 'stack_act', sender: actor, kind: 'message.star',
      message_id: ridge, args: { starred: true }, operation_id: topic_id + '-star' });
    assert.equal(star.status, 'committed');
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
    if (look !== 'bookends') await context.addInitScript(name => localStorage.setItem('theseus-look', name), look);
    const page = await context.newPage(), errors = [], writes = [];
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.message));
    const command = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON();
    page.on('request', request => {
      const body = command(request);
      if (body?.kind?.startsWith('stack.batch')) writes.push(body);
    });
    const after = async (kind, action) => {
      const [answer] = await Promise.all([page.waitForResponse(res => command(res.request())?.kind === kind), action()]);
      const receipt = await answer.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt;
    };
    const positions = async () => {
      const response = await control({ method: 'agent_view', actor, name: 'stack_positions',
        args: { topic_id, message_ids: [ridge, creek, map] } });
      return new Map(response.items.map(row => [row.message_id, row.stack_position]));
    };
    try {
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look === 'bookends' ? null : look);
      const rail = page.locator('#things');
      const row = id => rail.locator(`button[data-open-dossier="${id}"]`);
      const menu = page.getByRole('menu', { name: '2 dossiers selected', exact: true });
      const notice = page.locator('.toast-tray > .dossier-set-notice');
      const press = node => phone ? node.tap() : node.click();
      if (phone) await page.locator('#things-open').tap();
      for (let round = 0; round < 2; round++) {
        await row(creek).waitFor();
        if (await rail.locator('[aria-selected=true]').count()) await row(ridge).press('Escape');
        await row(ridge).click({ modifiers: ['Meta', 'Shift'] });
        await row(creek).press('Space');
        assert.equal(await rail.locator('[aria-selected=true]').count(), 2);
        await row(creek).press('Shift+F10');
        await menu.waitFor();
        const first = menu.getByRole('menuitem').first();
        if (!round) await page.screenshot({ path: join(out, cell + '-menu.png') });
        assert.equal((await first.innerText()).trim(), 'Mark done');
        await first.locator('svg[data-glyph=seat-done]').waitFor();
        const marked = await after('stack.batch', () => press(first));
        const request = writes.at(-1);
        assert.equal(request.args.act, 'stack.aside');
        assert.equal(request.args.done, true);
        assert.equal(request.args.clear_new, true);
        assert.deepEqual(new Set(request.args.targets.map(t => t.message_id)), new Set([ridge, creek]));
        await notice.getByText('Marked 2 dossiers done', { exact: true }).waitFor();
        await row(creek).waitFor({ state: 'detached' });
        await row(ridge).waitFor();
        const saved = await positions();
        for (const root of [creek, ridge])
          assert.deepEqual(saved.get(root).aside_done, { manual: true, operation_id: marked.operation_id });
        assert.equal(saved.get(map).aside_done, undefined);
        if (!round) await page.screenshot({ path: join(out, cell + '-undo.png') });
        const undo = notice.getByRole('button', { name: 'Undo', exact: true });
        assert.equal(await undo.count(), 1);
        const restored = await after('stack.batch_undo', () => round ? row(map).press('Meta+z') : press(undo));
        assert.equal(restored.result.undo_of, marked.operation_id);
        await row(creek).waitFor();
        await notice.waitFor({ state: 'hidden' });
        const back = await positions();
        for (const root of [ridge, creek, map]) assert.equal(back.get(root).aside_done, undefined);
        assert.equal(back.get(ridge).starred.length, 1);
        report.push({ cell, round, request, marked, restored });
      }
      assert.deepEqual(writes.map(write => write.kind), ['stack.batch', 'stack.batch_undo', 'stack.batch', 'stack.batch_undo']);
      assert.deepEqual(errors, []);
      console.log(cell, 'two batches restored by button and keyboard');
    } catch (error) {
      await page.screenshot({ path: join(out, cell + '-failure.png') });
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2));
}
