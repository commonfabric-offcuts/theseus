// node tests/withdrawn_dossier_titles_2091_native.mjs OUT webkit [--before | --live-reply]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { watchWikiPageErrors } from './wiki_navigation_errors.mjs';

const [out, engine = 'webkit', ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), live = flags.includes('--live-reply');
const build = pencilBuild(['app.mjs', 'message-preview.mjs', 'open-dossiers.mjs', 'reply-stacks.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  if (live) await check(1280, 'black');
  else for (const width of [390, 1280]) for (const look of ['black', 'paper']) await check(width, look);
} finally { await browser.close(); }

async function check(width, look) {
  const key = engine + '-' + width + '-' + look, phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const report = { key, before, errors: [], cancelledReads: [], labels: {} };
  const topic_id = 'track', words = 'Is the track open?', name = 'Track schedule';
  let page, leaving = false;
  const shot = phase => page.screenshot({ path: join(out, key + '-' + phase + '.png'), animations: 'disabled' });
  const close = async () => {
    if (!page) return;
    leaving = true;
    await page.close();
    page = null;
  };
  const open = async (origin, message) => {
    await close();
    leaving = false;
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      reducedMotion: 'reduce', hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
    page.setDefaultTimeout(12000);
    await watchWikiPageErrors(page, { engine, origin, leaving: () => leaving, errors: report.errors,
      cancelledReads: report.cancelledReads });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const args = new URLSearchParams({ topic: topic_id, ...(message ? { message, land: 'dossier' } : {}) });
    await page.goto(origin + '/?' + args);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await page.evaluate(() => document.fonts.ready);
    report.served ??= await verifyPencilBuild(page, build);
  };
  try {
    const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin), { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } = await api.bootstrap();
    const commit = receipt => {
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const command = async (kind, target, args, expected = {}) => commit(await api.command({
      v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } } }));
    if (order.enabled !== live) await command('dossier_order.set', {}, { enabled: live }, { order_revision: order.revision });
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Running club', participants: [agent] }] });
    const other = await control({ method: 'emoji_reactor', topic_id, register: true });
    const peer = await control({ method: 'second_reader', actor_id: other, workspace_id: 'w1' });
    const post = async (sender, body, post_args) => commit(await control({ method: 'agent_message', sender,
      operation_id: crypto.randomUUID(), topic_id, read: true, whole_topic: true, body, post_args })).message_id;
    const root = await post('person', words, { intent: 'ask', addressees: [agent], go_ahead: false });
    await post(other, 'I can check the gates.', { reply_to: root, intent: 'tell', addressees: [actor] });
    const reply = await post(agent, 'Shall I call the groundskeeper?', { reply_to: root, intent: 'ask',
      addressees: [actor], go_ahead: false, reply_without_quote: 'A call can confirm the opening time.',
      ask_wait: { root_id: root, cover_revision: 0, questions: [{ actor_id: actor, text: 'Call now?',
        options: ['Yes', 'No'], default: 'Yes', reason: null }] } });
    report.root = root;
    if (live) {
      await open(origin, root);
      const box = page.locator('#inline-center-dossier-reply');
      const field = box.locator('textarea:visible');
      await field.waitFor();
      assert.equal(await field.getAttribute('aria-label'), 'Reply in ' + words);
      await field.fill('My unsent reply');
      await field.press('Shift+ArrowLeft');
      const original = await field.elementHandle();
      const snapshot = async () => ({
        ...await original.evaluate(node => ({ draft: node.value, start: node.selectionStart,
          end: node.selectionEnd, focused: node === document.activeElement })),
        recipients: await box.locator('.who-chip').allTextContents(),
      });
      const initial = await snapshot();
      assert.ok(initial.focused && initial.start < initial.end);
      const verify = async (phase, title) => {
        await box.locator(`textarea[aria-label="Reply in ${title}"]:visible`).waitFor();
        assert.deepEqual(await snapshot(), initial);
        report.labels[phase] = await field.getAttribute('aria-label');
        await shot(phase);
      };
      await command('message.withdraw', { message_id: root }, {});
      await verify('withdrawn', 'Dossier');
      await command('stack.name', { message_id: root }, { name }, { name_revision: 0 });
      await verify('named', name);
      await command('stack.name', { message_id: root }, { name: '' }, { name_revision: 1 });
      await verify('cleared', 'Dossier');
      assert.deepEqual(report.errors, []);
      console.log(key, JSON.stringify(report.labels));
      return;
    }
    await command('message.withdraw', { message_id: root }, {});
    const section = () => page.locator('#messages .reply-stack[data-dossier="' + root + '"]:visible').first();
    const title = async locator => {
      await locator.waitFor();
      return (await locator.textContent()).trim();
    };
    const rail = async (phase, sleeping) => {
      const pane = page.locator('#things .things-sec[data-key=dossiers]');
      if (phone && !await pane.isVisible()) await page.locator('#things-open').tap();
      const toggle = pane.locator('.things-disclosure');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      const attr = sleeping ? 'data-snoozed-dossier' : 'data-open-dossier';
      const text = await title(pane.locator('[' + attr + '="' + root + '"] .open-dossier-title').first());
      await shot(phase + '-rail');
      return text;
    };
    const inspect = async (phase, expected) => {
      await open(origin, root);
      const row = report.labels[phase] = {};
      row.feed = await title(section().locator('.stack-head .stack-name').first());
      assert.equal(await section().locator('.message-card[data-id="' + root + '"]:visible').count(), 0);
      await shot(phase + '-feed');
      const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
      const trigger = phone ? page.locator('#phone-for-you') : panel.locator('.floating-window-title');
      const label = panel.locator('.for-you-list-row[data-dossier="' + root + '"] .for-you-dossier-name');
      if (!await label.isVisible()) await trigger.click();
      row.forYou = await title(label);
      await shot(phase + '-for-you');
      await (phone ? panel.locator('.for-you-sheet-close') : trigger).click();
      await label.waitFor({ state: 'hidden' });
      assert.equal(await page.getByText('Name the canonical root of a dossier in this topic').count(), 0);
      const button = page.locator('#open-dossiers-count:visible, .pinned-dock-button:visible').first();
      if (await button.isVisible()) {
        await button.click();
        const popup = page.locator('#open-dossiers-popup[open]');
        row.dock = await title(popup.locator('[data-open-dossier="' + root + '"] .open-dossier-title').first());
        await shot(phase + '-dock');
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
      } else assert.equal(phone, false, 'phone Dock must be available');
      row.rail = await rail(phase, false);
      assert.equal(row.feed, phase === 'unnamed' ? 'Dossier' : name);
      for (const field of ['rail', 'forYou', ...('dock' in row ? ['dock'] : [])]) assert.equal(row[field], expected, field);
      await close();
    };
    await inspect('unnamed', before ? words : 'Dossier');
    await open(peer.origin, root);
    report.labels.peer = await title(section().locator('.stack-head .stack-name').first());
    assert.equal(report.labels.peer, words);
    const mark = section().locator('.message-card[data-id="' + root + '"] .question-withdrawn').first();
    if (!await mark.isVisible()) await section().locator('.stack-toggle').first().click();
    assert.match(await title(mark), /Question withdrawn/);
    await shot('second-reader');
    await close();
    await command('ask.snooze', { message_id: reply }, { until_ms: Date.now() + 3600000 });
    await open(origin);
    report.labels.sleeping = await rail('snoozed', true);
    assert.equal(report.labels.sleeping, before ? words : 'Dossier');
    await close();
    await command('stack.name', { message_id: root }, { name }, { name_revision: 0 });
    await open(origin);
    report.labels.namedSleeping = await rail('named-snoozed', true);
    assert.equal(report.labels.namedSleeping, name);
    await close();
    await command('ask.unsnooze', { message_id: reply }, {});
    await inspect('named', name);
    assert.deepEqual(report.errors, []);
    console.log(key, JSON.stringify(report.labels));
  } catch (error) {
    report.failure = String(error.stack);
    if (page) await shot('failed').catch(() => {});
    throw error;
  } finally {
    await close();
    fixture.stdin.end();
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    assert.equal((await exit).code, 0, errors());
  }
}
