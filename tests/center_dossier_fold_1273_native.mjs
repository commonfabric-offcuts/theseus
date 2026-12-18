import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', widthArgument] = process.argv.slice(2);
const widths = widthArgument ? [Number(widthArgument)] : [1440, 390];
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const topic = 'center-chevron-1273';
  let serial = 0;
  async function commit(request) {
    const receipt = await control({ ...request, operation_id: `center-chevron-${++serial}` });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  }
  const [created] = await control({ method: 'navigation_topics',
    topics: [{ id: topic, title: 'Survey discussions', participants: [agent] }] });
  const singleton = created.result.message_id;
  const post = (body, root) => commit({ method: 'agent_message', topic_id: topic, sender: agent,
    body, source: 'topic', addressees: [actor], intent: 'tell',
    ...(root ? { reply_to: root, reply_without_quote: 'A reply in the isolated survey.' }
      : { divergence_reason: 'A separate survey dossier.' }) });
  const covered = await post('Covered survey opening');
  const plain = await commit({ method: 'agent_message', topic_id: topic, sender: 'person',
    source: 'topic', body: 'Plain survey opening' });
  const coveredReply = await post('Covered survey reply', covered);
  const plainReply = await post('Plain survey reply', plain);
  await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: covered,
    args: { nature: 'Tracking', stands: 'Survey in progress', waiting: [] } });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers,
    body: JSON.stringify({ v: 1, instance_id, operation_id: 'enable-center-chevron', kind: 'dossier_order.set',
      target: {}, expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
      args: { enabled: true } }) })).json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of widths) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const result = { width, toggles: [], errors: [] };
    results.push(result);
    page.on('pageerror', error => result.errors.push(error.message));
    const activate = locator => phone ? locator.tap() : locator.click();
    const section = root => page.locator(`#messages > .reply-stack[data-center-dossier][data-dossier="${root}"]:visible`);
    const toggle = root => section(root).locator(':scope > .stack-toggle');
    const card = (root, message) => section(root).locator(`.message-card[data-id="${message}"]:visible`);
    const reply = root => page.locator(`#inline-center-dossier-reply [id="reply-${root}-writing-body"]:visible`);
    async function select(root) {
      const dock = page.locator(phone ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
      if (phone) await activate(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first());
      else if (!await dock.locator('button[data-open-dossier]:visible').count()) await activate(dock.locator('.things-disclosure'));
      await activate(dock.locator(`button[data-open-dossier="${root}"]:visible`));
      await section(root).waitFor();
      await reply(root).waitFor();
    }
    const dockState = () => page.evaluate(() =>
      [...document.querySelectorAll('[data-open-dossier]')].map(row => [row.dataset.openDossier, row.getAttribute('aria-current')]));
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    async function checkToggle(root, message, hasCover, opening, key = null) {
      const control = toggle(root);
      const title = section(root).locator('.stack-frame-head > .stack-head');
      await control.waitFor();
      await control.scrollIntoViewIfNeeded();
      await frames();
      const geometry = await title.evaluate(node => {
        const button = node.closest('.reply-stack').querySelector(':scope > .stack-toggle');
        const hit = button.getBoundingClientRect(), name = node.querySelector('.stack-name').getBoundingClientRect();
        return { y: node.getBoundingClientRect().y, gap: name.left - hit.right };
      });
      assert.ok(geometry.gap >= 0, 'The chevron is before the name without overlapping it.');
      const field = await reply(root).elementHandle();
      const beforeDock = await dockState();
      if (key) await control.press(key);
      else await activate(control);
      await page.waitForFunction(({ root, expanded }) =>
        document.querySelector(`#messages > [data-dossier="${root}"] > .stack-toggle`)
          ?.getAttribute('aria-expanded') === expanded, { root, expanded: String(opening) });
      await frames();
      const afterY = await title.evaluate(node => node.getBoundingClientRect().y);
      assert.ok(Math.abs(afterY - geometry.y) <= 0.5, `The title moved from ${geometry.y} to ${afterY}.`);
      await card(root, root).waitFor();
      await card(root, message).waitFor({ state: opening ? 'visible' : 'hidden' });
      assert.equal(await section(root).locator(':scope > .dossier-cover:visible').count(), Number(hasCover));
      assert.ok(await field.evaluate(node => node === document.getElementById(node.id)), 'The same Reply field stays mounted.');
      assert.equal(await reply(root).inputValue(), 'My draft stays here');
      assert.deepEqual(await dockState(), beforeDock);
      result.toggles.push({ hasCover, opening, beforeY: geometry.y, afterY });
      await page.screenshot({ path: join(output, `${width}-${hasCover ? 'cover' : 'plain'}-${opening ? 'open' : 'folded'}.png`) });
    }
    try {
      await page.goto(`${origin}/?topic=${topic}&message=${covered}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      await card(covered, coveredReply).waitFor();
      await toggle(covered).waitFor();
      await reply(covered).fill('My draft stays here');
      await checkToggle(covered, coveredReply, true, false);
      await select(plain);
      await reply(plain).fill('My draft stays here');
      await checkToggle(plain, plainReply, false, false);
      await checkToggle(plain, plainReply, false, true, 'Space');
      await select(covered);
      assert.equal(await toggle(covered).getAttribute('aria-expanded'), 'false', 'Switching back keeps the fold in this visit.');
      await checkToggle(covered, coveredReply, true, true);
      await select(singleton);
      assert.equal(await toggle(singleton).count(), 0, 'A singleton has no chevron.');
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = String(error);
      await page.screenshot({ path: join(output, `${width}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, results }, null, 2) + '\n');
}
