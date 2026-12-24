import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
const before = mode === '--before';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-exchange-rows.mjs', 'reply-stacks.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  // Keep the dossier open across live arrivals. The ordinary feed can fold
  // its earlier messages into the Record when a new message arrives.
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const setting = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: '1703-enable', kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME_FOR_TESTING } : {});
  const report = { before, engine, version: browser.version(), cases: [] };
  for (const scene of ['open', 'folded', 'new', 'follow-up']) {
    const folded = scene === 'folded', fresh = scene === 'new';
    const topic = 'workshop-' + scene;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Community workshop' }] });
    let serial = 0;
    async function post(body, parent, exchange, person = false) {
      const receipt = await control({ method: 'agent_message', operation_id: scene + '-' + ++serial,
        topic_id: topic, whole_topic: true, sender: person ? 'person' : agent, join: serial === 2, body,
        post_args: { ...(parent && { reply_to: parent, reply_without_quote: 'This concerns the entire message.' }),
          ...(exchange && { exchange }) } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    }
    const root = await post('Plan the workshop.', null, null, true);
    const access = await post('The studio opens at nine.', root, 'Access');
    await post('The brushes are ready.', root, 'Supplies');
    if (!folded) await post('I will meet the first group.', access, null, true);
    const other = await post('The last session ends at noon.', root, 'Schedule');
    await post('I can stay to clean up.', other, null, true);
    const level = await control({ method: 'stack_act', sender: actor, operation_id: scene + '-open',
      kind: 'stack.level', message_id: root, args: { level: 'open' } });
    assert.equal(level.status, 'committed', JSON.stringify(level));
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const failures = [];
    page.on('pageerror', e => failures.push(e.message));
    const dossier = page.locator('#messages > [data-center-dossier][data-stack="' + root + '"]');
    const card = id => dossier.locator('.message-card[data-id="' + id + '"]');
    const toggle = label => dossier.locator('.stack-exchange-toggle').filter({ hasText: label });
    const entry = id => dossier.locator('.stack-replies > [data-id="' + id + '"]');
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const shot = suffix => page.screenshot({ path: join(out, engine + '-' + scene + '-' + suffix + '.png') });
    try {
      // The shell can paint a provisional exchange before the dossier read
      // finishes. Post only after the initial visit has its own snapshot.
      const [initial] = await Promise.all([
        page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view')) return false;
          const request = response.request().postDataJSON();
          return request.name === 'topic_messages' && request.args.dossier_id === root;
        }),
        page.goto(origin + '/?topic=' + topic + '&message=' + root + '&land=dossier'),
      ]);
      await initial.finished();
      await page.locator('body[data-ready=true]').waitFor();
      await toggle('Access').waitFor();
      await frames();
      report.build ??= await verifyPencilBuild(page, build);
      assert.equal(await toggle('Access').getAttribute('aria-expanded'), String(!folded));
      const human = await post('Can the second group use the side door?', root, null, true);
      await card(human).waitFor();
      const followUp = scene === 'follow-up' ? await post('They will arrive at ten.', human, null, true) : null;
      if (followUp) await card(followUp).waitFor();
      const original = await card(human).elementHandle();
      await original.evaluate(node => {
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        node.focus({ preventScroll: true });
      });
      const snapshot = () => original.evaluate(node => {
        const row = node.closest('.stack-replies > *');
        if (!row) throw Error('The live question was detached.');
        return { group: row.dataset.dossierExchange ?? null, focus: document.activeElement === node,
          top: node.getBoundingClientRect().top, scroll: window.scrollY,
          order: [...row.parentNode.children].filter(n => n.dataset.id && !n.hidden).map(n => n.dataset.id) };
      });
      await frames();
      const start = await snapshot();
      assert.equal(start.order.at(-1), followUp ?? human);
      assert.equal(start.group, null);
      assert.ok(start.focus);
      await shot('question');
      const label = fresh ? 'Arrival' : 'Access';
      const answer = await post('Yes, the side door will be open.', human, label);
      const group = fresh ? answer : access;
      await entry(answer).waitFor({ state: 'attached' });
      await frames();
      const end = await snapshot();
      await shot('answered');
      const expanded = await toggle(label).getAttribute('aria-expanded');
      const echo = await dossier.locator('.reply-echo-excerpt[data-words*="side door"]').count();
      assert.equal(await entry(human).count(), 1);
      assert.equal(await entry(answer).count(), 1);
      assert.equal(await entry(answer).getAttribute('data-dossier-exchange'), group);
      assert.equal(await card(human).count(), 1);
      assert.ok(end.focus, 'the original focused card survives the live move');
      if (before) {
        assert.equal(end.group, null);
        assert.equal(expanded, String(!folded && !fresh));
        if (folded || fresh) assert.ok(!end.order.includes(answer), 'the folded exchange hides the new answer');
        else {
          assert.ok(end.order.includes(answer) && end.order.indexOf(answer) < end.order.indexOf(human));
          assert.equal(echo, 1);
        }
      } else {
        assert.equal(end.group, group);
        assert.ok(Math.abs(end.top - start.top) <= 1, 'the focused question keeps its screen position');
        assert.equal(expanded, 'true');
        assert.ok(end.order.includes(human));
        const expected = followUp ? [human, followUp, answer] : [human, answer];
        const index = end.order.indexOf(human);
        assert.deepEqual(end.order.slice(index, index + expected.length), expected);
        if (fresh) assert.deepEqual(end.order, [...start.order, answer], 'new exchange stays after the older open ones');
        if (followUp) {
          assert.equal(await entry(followUp).getAttribute('data-dossier-exchange'), group);
          assert.equal(await card(followUp).count(), 1);
        }
        assert.equal(echo, 0, 'the answer no longer needs a separate preview of its parent');
        assert.equal(await card(answer).count(), 1);
        assert.ok(await card(answer).isVisible());
        const adjacent = card(followUp ?? answer);
        assert.equal(await adjacent.locator('.message-reply-to:visible, .reply-echo-marker').count(), 0);
        assert.ok(await adjacent.evaluate(node => node.hasAttribute('data-reply-parent-visible')));
        assert.equal(await card(answer).locator('.reply-echo-marker').count(), 0);
      }
      console.log(engine, scene, 'on', before ? 'base' : 'candidate', 'expanded', expanded,
        'echoes', echo, 'question moved', end.top - start.top, 'px');
      assert.deepEqual(failures, []);
      report.cases.push({ scene, group, human, followUp, answer, start, end, expanded, echo });
    } catch (error) {
      await shot('error');
      console.error(failures, await dossier.innerText({ timeout: 500 }).catch(() => 'missing dossier'), errors());
      throw error;
    } finally { await page.close(); }
  }
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  fixture.stdin.end();
  if ((await exit).code !== 0) process.stderr.write(errors());
}
