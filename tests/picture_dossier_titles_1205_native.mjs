import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(child);
const results = [];
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: agent, name: 'Tony Fixture' });
  await control({ method: 'actor_name', actor_id: 'aim-ux', name: 'Tony Other' });
  browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  for (const width of [1280, 390, 320]) {
    const phone = width < 761;
    const topic = 'picture-titles-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field pictures' }] });
    const commit = async (verb, label, args) => {
      const receipt = await control({ method: verb, operation_id: topic + '-' + label, ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const picture = name => ({ name, png: [48, 24] });
    const post = (label, body, attachments, choices = {}) => commit('agent_message', label, {
      topic_id: topic, sender: agent, source: 'topic', join: true, member: true, body, attachments,
      addressees: [actor], read: true, divergence_reason: 'A separate fixture dossier.', ...choices,
    });
    await post('other', 'Other sender', [], { sender: 'aim-ux' });
    const single = await post('single', '', [picture('one.png')]);
    const multi = await post('multi', '', [picture('first.png'), picture('second.png'), picture('third.png')]);
    const written = await post('written', 'Map notes', [picture('annotated.png')]);
    const given = await post('given', '', [picture('named.png')]);
    const file = await post('file', '', [{ name: 'notes.txt', text: 'Field notes' }]);
    const mixed = await post('mixed', '', [picture('overview.png'), { name: 'legend.txt', text: 'Legend' }]);
    const stackAct = (label, kind, message, args) => commit('stack_act', label,
      { sender: actor, message_id: message.message_id, kind, args });
    await stackAct('name', 'stack.name', given, { name: 'Named map' });
    for (const [index, message] of [single, multi].entries()) {
      await stackAct('fold-' + index, 'message.fold', message, { folded: true });
    }
    const states = await control({ method: 'agent_view', actor,
      name: 'topic_messages', args: { topic_id: topic, message_ids: [single.message_id, multi.message_id] } });
    const items = new Map(states.items.map(item => [item.id, item]));
    const context = await browser.newContext({ viewport: { width, height: 840 }, hasTouch: phone,
      isMobile: phone, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' });
    try {
      let page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const press = control => phone ? control.tap() : control.click();
      const open = async () => {
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        const close = page.getByRole('button', { name: 'Close For you', exact: true });
        if (await close.isVisible()) await press(close);
      };
      const renderedTitle = async (id, prior = false) => {
        const ms = items.get(id).sent_ms;
        return page.evaluate(({ ms, prior }) => {
          const when = new Date(ms);
          const date = when.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
          const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
          return 'Tony Fixture, ' + (prior ? date + ', ' : '') + time;
        }, { ms, prior });
      };
      await page.clock.setFixedTime(new Date(items.get(multi.message_id).sent_ms + 1000));
      await open();
      for (const [message, label] of [[single, 'Picture'], [multi, '3 pictures']]) {
        const folded = page.locator(`[data-id="${message.message_id}"] .message-folded`);
        const words = folded.getByText(label, { exact: true });
        await words.waitFor({ state: 'attached' });
        await folded.scrollIntoViewIfNeeded();
        const thumbnail = folded.locator('.fold-picture img');
        await thumbnail.waitFor();
        assert.equal(await thumbnail.getAttribute('tabindex'), null);
        assert.equal(await thumbnail.getAttribute('alt'), '');
        assert.ok(await words.evaluate(node => node.scrollWidth <= node.clientWidth + 1),
          `the picture count fits at ${width}px`);
      }
      await page.screenshot({ path: join(output, engine + '-' + width + '-folded.png') });
      const showDock = async () => {
        if (phone) {
          const popup = page.locator('#open-dossiers-popup');
          if (await popup.getAttribute('open') === null) await press(page.locator('#open-dossiers-count'));
          return popup;
        }
        const rail = page.locator('#things [data-key="dossiers"]');
        if (await rail.getAttribute('open') === null) await press(rail.locator('summary'));
        return rail;
      };
      const checkTitle = async (surface, id, expected) => {
        const row = surface.locator(`button[data-open-dossier="${id}"]`);
        await row.getByText(expected, { exact: true }).waitFor();
      };
      const dock = await showDock();
      await checkTitle(dock, single.message_id, await renderedTitle(single.message_id));
      await checkTitle(dock, multi.message_id, await renderedTitle(multi.message_id));
      await checkTitle(dock, file.message_id, 'notes.txt');
      await checkTitle(dock, mixed.message_id, 'legend.txt');
      await checkTitle(dock, given.message_id, 'Named map');
      await checkTitle(dock, written.message_id, 'Map notes');
      await page.screenshot({ path: join(output, engine + '-' + width + '-today.png') });
      assert.deepEqual(errors, []);

      const singleton = await context.newPage();
      try {
        singleton.on('pageerror', error => errors.push(error.message));
        await singleton.clock.setFixedTime(new Date(items.get(single.message_id).sent_ms + 1000));
        const position = singleton.waitForResponse(response => {
          if (new URL(response.url()).pathname !== '/api/view') return false;
          const request = response.request().postDataJSON();
          return request?.name === 'stack_positions' && request.args.message_ids?.[0] === single.message_id;
        }, { timeout: 10000 });
        await Promise.all([position, singleton.goto(origin + '/?topic=' + topic + '&message=' + single.message_id)]);
        const heading = singleton.locator('#reader[open] #reader-title');
        await heading.waitFor();
        await singleton.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await heading.textContent(), await renderedTitle(single.message_id));
        await singleton.screenshot({ path: join(output, engine + '-' + width + '-reader.png') });
      } finally {
        await singleton.close();
      }
      assert.deepEqual(errors, []);

      await page.close();
      page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      await page.clock.setFixedTime(new Date(items.get(multi.message_id).sent_ms + 30 * 60 * 60 * 1000));
      await open();
      await checkTitle(await showDock(), multi.message_id, await renderedTitle(multi.message_id, true));
      assert.deepEqual(errors, []);
      results.push({ engine, width, titles: ['same day', 'past day', 'given name', 'message words', 'file name'],
        foldedPictureCounts: [1, 3], sameFirstName: true, standaloneReader: true,
        screenshot: engine + '-' + width + '-today.png' });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
