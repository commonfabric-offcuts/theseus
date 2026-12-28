// Run from the checkout to test, passing an evidence directory and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'dossier-tag-picker.mjs', 'toast-tray.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, refusals: [], errors: [] };
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 320]) for (const look of ['paper', 'black']) {
    const key = width + '-' + look, topic = 'tags-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field work', participants: [agent] }] });
    const post = await control({ method: 'agent_message', operation_id: key, sender: 'person', source: 'topic',
      topic_id: topic, body: 'Planning the observation walk', divergence_reason: 'Field notes.' });
    assert.equal(post.status, 'committed');
    const root = post.result.message_id;
    const reply = await control({ method: 'agent_message', operation_id: key + '-reply', sender: agent, source: 'topic',
      topic_id: topic, body: 'The west trail is open.', reply_to: root, reply_without_quote: 'Fixture answer.',
      intent: 'tell', addressees: [actor] });
    assert.equal(reply.status, 'committed');
    const stored = async () => {
      const view = await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id: topic, message_ids: [root] } });
      return (view.items[0].acts.tags ?? []).map(tag => tag.name);
    };
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true,
      reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    page.on('pageerror', error => report.errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=' + topic + '&message=' + root + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served ??= await verifyPencilBuild(page, build);
    const frame = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]:visible').first();
    const open = async () => {
      await frame.locator('.dossier-cover:visible, .message-card:visible').first().focus();
      await frame.locator(':scope > .stack-tools [data-tool=menu]').tap();
      await page.getByRole('menuitem', { name: 'Tags…', exact: true }).tap();
    };
    await open();
    const picker = page.getByRole('dialog', { name: 'Tags', exact: true });
    const field = picker.getByRole('textbox');
    const submit = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === origin + '/api/command' && r.request().postDataJSON().kind === 'stack.tag'),
        picker.locator('.dossier-tag-done').tap(),
      ]);
      return response.json();
    };
    // U+017F passes the client check. Core folds it to the reserved place Star.
    await field.fill('ſtar');
    await picker.getByRole('button', { name: 'Add “ſtar”' }).waitFor();
    // A fast refresh clears the toast. Keep the actual refusal on screen until
    // both attempts have painted, as on a slow connection.
    let resume;
    const refresh = new Promise(resolve => { resume = resolve; });
    await page.route('**/api/view', async route => {
      if (route.request().postDataJSON().name === 'message_acts') await refresh;
      await route.continue();
    });
    try {
      for (const attempt of [1, 2]) {
        assert.equal((await submit()).error.code, 'TAG_IS_A_PLACE');
        await page.waitForFunction(() => document.querySelector('.dossier-tag-status')?.textContent.startsWith('Use Star,'));
        const notice = page.locator('.page-toast').filter({ hasText: 'was not saved' });
        await notice.waitFor();
        const result = await notice.evaluate(async node => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const sheet = document.querySelector('.dossier-tag-picker.menu-sheet');
          const input = sheet.querySelector('input'), box = node.getBoundingClientRect();
          const hit = el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
              el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
          };
          const rect = input.getBoundingClientRect();
          const explanation = sheet.querySelector('.dossier-tag-status');
          return { text: node.textContent, explanation: explanation.textContent,
            value: input.value, focused: document.activeElement === input,
            gap: sheet.getBoundingClientRect().top - box.bottom,
            overlap: Math.max(0, Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top)),
            visible: box.top >= 0 && box.bottom <= innerHeight && [input, sheet.querySelector('.dossier-tag-add'), explanation,
              sheet.querySelector('.dossier-tag-done'), node.querySelector('button')].every(hit) };
        });
        report.refusals.push({ key, attempt, ...result });
        await page.screenshot({ path: out + '/' + key + '-' + attempt + '.png' });
        assert.match(result.text, /Adding “ſtar” .* was not saved/);
        assert.match(result.explanation, /^Use Star, .* or Move to Trash for those places\.$/);
        assert.equal(result.value, 'ſtar');
        assert.ok(result.focused);
        assert.deepEqual(await stored(), []);
      }
      if (key === '320-black') {
        // Exercise a scrollable notice and the return to normal placement
        // with the same page notice alive after the sheet closes.
        await page.setViewportSize({ width, height: 430 });
        const tray = page.locator('.toast-tray');
        await page.waitForFunction(() => {
          const tray = document.querySelector('.toast-tray');
          return tray.scrollHeight > tray.clientHeight && tray.getBoundingClientRect().top >= 0;
        });
        await tray.locator('.page-toast > span').dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
        await tray.evaluate(node => { node.scrollTop = node.scrollHeight; });
        report.scrolled = await tray.evaluate(node => node.scrollTop);
        assert.ok(report.scrolled > 0);
        assert.equal(await field.inputValue(), 'ſtar');
        assert.ok(await field.evaluate(node => document.activeElement === node));
        await page.setViewportSize({ width, height: 844 });
        await page.waitForFunction(() => {
          const tray = document.querySelector('.toast-tray');
          return tray.scrollHeight <= tray.clientHeight &&
            tray.getBoundingClientRect().bottom <= document.querySelector('.dossier-tag-picker').getBoundingClientRect().top;
        });
        const raised = await tray.evaluate(node => node.getBoundingClientRect().bottom);
        await field.press('Escape');
        await picker.waitFor({ state: 'hidden' });
        await page.waitForFunction(y => document.querySelector('.toast-tray').getBoundingClientRect().bottom > y, raised);
        report.closed = { raised, restored: await tray.evaluate(node => node.getBoundingClientRect().bottom) };
        await open();
      }
    } finally { resume(); }
    const corrected = 'Trail ' + key;
    await field.fill(corrected);
    await picker.getByRole('button', { name: 'Add “' + corrected + '”' }).waitFor();
    assert.equal((await submit()).status, 'committed');
    await picker.waitFor({ state: 'hidden' });
    assert.deepEqual(await stored(), [corrected]);
    await page.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.exit = await exit;
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.exit, { code: 0, signal: null }, errors());
}
assert.deepEqual(report.errors, []);
assert.deepEqual(report.refusals.filter(r => !r.visible || r.overlap || r.gap < 0), []);
