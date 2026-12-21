// Run from the checkout being served. Pass OUT chromium|webkit [--before] [--root].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const asRoot = process.argv.includes('--root');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-cover.mjs', 'stack-look.css', 'topic-pins.mjs', 'message-menu.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, version: browser.version(), before, asRoot, build, cases: [] };

async function seed(topic_id, actor, agent) {
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail planning', participants: [agent] }] });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id, source: 'topic', sender, body, read: true, ...extra });
  let root = null, cover_revision = 0;
  let reply = { divergence_reason: 'A separate trip.' };
  if (!asRoot) {
    ({ message_id: root } = await post(actor, 'Plan Saturday’s hike', reply));
    reply = { reply_to: root, reply_without_quote: 'Planning the hike.' };
    const { message_id: first } = await post(agent, 'The trail is open.', { ...reply, join: true });
    await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, message_id: root,
      args: { nature: 'Decision', reply_id: first, stands: 'The bridge is open. Both routes are clear.',
        done_when: 'Choose a route for Saturday.' } });
    ({ cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } }));
  }
  const text = 'Which trail should we take?';
  const { message_id: ask } = await post(agent, text, { join: true, whole_topic: true, post_args: {
    ...reply, intent: 'ask', addressees: [actor], ask_wait: { root_id: root, cover_revision,
      questions: [{ actor_id: actor, text, options: ['Creek path', 'Ridge trail'], default: 'Creek path', reason: null }] },
  } });
  return { root: root ?? ask, ask };
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const key = width + '-' + look, phone = width === 390, topic_id = 'trail-' + key;
    const { root, ask } = await seed(topic_id, actor, agent);
    const sample = { key, root, ask, changes: [], errors: [] };
    report.cases.push(sample);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    page.setDefaultTimeout(8500);
    page.on('pageerror', error => sample.errors.push(error.message));
    const press = target => phone ? target.tap() : target.click();
    const snap = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    const center = locator => locator.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const summary = page.waitForResponse(r => r.url().endsWith('/api/view') && r.request().postDataJSON().name === 'topic_pins');
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      await summary;
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      sample.assets = await verifyPencilBuild(page, build);
      const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
      const row = stack.locator('.dossier-cover .cover-wait[data-question-source="' + ask + '"]');
      const options = row.locator('button[data-option]:enabled');
      const more = row.getByRole('button', { name: 'More for this question' });
      const strip = page.locator('#topic-pins');
      const menu = page.getByRole('menu', { name: 'This question' });
      await row.waitFor();
      await page.waitForLoadState('networkidle');
      await center(row);
      assert.equal(await options.count(), 2);
      assert.equal(await more.count(), before ? 0 : 1);
      await snap('row');
      if (!before) {
        const box = await more.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width && (!phone || box.width >= 44 && box.height >= 44));
        assert.ok(await row.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        sample.button = box;
        if (!phone) {
          await more.press('Enter');
          await menu.waitFor();
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
          assert.ok(await more.evaluate(button => button === document.activeElement));
        }
        for (const pinned of [true, false, true, false]) {
          await center(row);
          await press(more);
          await menu.waitFor();
          assert.equal(await more.getAttribute('aria-expanded'), 'true');
          const choice = menu.locator('[data-menu-key=pin-message]');
          assert.equal(await choice.innerText(), pinned ? 'Pin' : 'Unpin');
          assert.equal(await menu.locator('[data-menu-key^="pin-"]').count(), 1);
          if (sample.changes.length < 2) await snap(pinned ? 'menu' : 'unpin');
          const [response] = await Promise.all([
            page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === 'topic_pin.set'),
            press(choice),
          ]);
          const { target, args } = response.request().postDataJSON();
          assert.deepEqual(target, { topic_id, message_id: ask });
          assert.deepEqual(args, { kind: 'message', pinned });
          assert.equal((await response.json()).status, 'committed');
          await strip.locator('.topic-pin-open').waitFor({ state: pinned ? 'visible' : 'detached' });
          const { pins } = await control({ method: 'agent_view', actor, name: 'topic_pins', args: { topic_id } });
          const ids = pins.map(pin => [pin.kind, pin.id, pin.root_id]);
          assert.deepEqual(ids, pinned ? [['message', ask, root]] : []);
          if (pinned && !sample.changes.length) {
            await strip.scrollIntoViewIfNeeded();
            await snap('strip');
          }
          sample.changes.push({ target, args, ids });
          assert.equal(await options.count(), 2);
        }
        assert.equal(await strip.isVisible(), false);
      }
      if (asRoot) {
        assert.deepEqual(sample.errors, []);
        console.log(key, 'root Ask', sample.changes.length, 'changes');
        continue;
      }
      const card = stack.locator('.message-card[data-id="' + ask + '"]');
      await center(card);
      await card.focus();
      await page.keyboard.press('x');
      const folded = card.locator('.message-folded .folded-words');
      await folded.waitFor();
      await center(card);
      const bar = page.locator('.message-bar:visible');
      if (!phone) await folded.hover();
      assert.equal(await bar.count(), 0);
      sample.folded = await folded.evaluate(el => ({ text: el.innerText, height: el.getBoundingClientRect().height,
        line: parseFloat(getComputedStyle(el).lineHeight) }));
      assert.ok(sample.folded.height <= sample.folded.line + 1);
      await snap('folded');
      await press(folded);
      const author = card.locator('.message-author');
      await author.waitFor();
      if (!phone) await author.hover();
      else if (!await bar.count()) await author.tap();
      await bar.locator('[data-act=pin]').waitFor();
      await snap('open');
      assert.deepEqual(sample.errors, []);
      console.log(key, sample.folded, sample.changes.length, 'changes');
    } catch (error) {
      await snap('failure');
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
