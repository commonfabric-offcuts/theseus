import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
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
    v: 1, instance_id, operation_id: '1708-enable', kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME_FOR_TESTING } : {});
  const report = [];
  for (const paged of [false, true]) {
    const scene = paged ? 'paged' : 'small', topic = 'exchange-order-' + scene;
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
    let schedule;
    if (paged) {
      // Exceed Core's expanded opening bound. Each earlier page includes
      // another exchange as well as members of an already loaded one.
      for (let i = 0; i < 101; i++) {
        const id = await post('Schedule update ' + i, root, i % 6 === 0 ? 'Week ' + i : 'Schedule');
        if (i === 1) schedule = id;
      }
    }
    const tools = await post('Which tools should we bring?', root, 'Tools');
    const access = await post('The side door opens at nine.', root, 'Access');
    const question = await post('Can I arrive earlier?', access, null, true);
    const plain = await post('The first group arrives at noon.', root, null, true);
    await post('The signs are ready.', root, 'Signs');
    await post('We have enough brushes.', tools, 'Tools');
    const level = await control({ method: 'stack_act', sender: actor, operation_id: scene + '-open',
      kind: 'stack.level', message_id: root, args: { level: 'open' } });
    assert.equal(level.status, 'committed', JSON.stringify(level));
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    page.setDefaultTimeout(10000);
    const failures = [];
    page.on('pageerror', e => failures.push(e.message));
    const dossier = page.locator('#messages > [data-center-dossier][data-stack="' + root + '"]');
    const card = id => dossier.locator('.message-card[data-id="' + id + '"]');
    const toggle = label => dossier.locator('.stack-exchange-toggle').filter({ has: page.getByText(label, { exact: true }) });
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const order = () => dossier.locator('.stack-replies > *').evaluateAll((nodes, plain) => nodes.flatMap(node => {
      if (node.hidden) return [];
      if (node.dataset.id === plain) return ['Plain'];
      const label = node.querySelector('.stack-exchange-label');
      return label ? [label.textContent] : [];
    }), plain);
    const snapshots = {};
    async function snap(name) {
      await frames();
      const rows = await order();
      snapshots[name] = rows;
      console.log(engine, scene, name, rows);
      await dossier.locator('.stack-exchanges-heading').evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: join(out, engine + '-' + scene + '-' + name + '.png') });
      return rows;
    }
    async function enter() {
      const [initial] = await Promise.all([
        page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view')) return false;
          const request = response.request().postDataJSON();
          return request.name === 'topic_messages' && request.args.dossier_id === root;
        }),
        page.goto(origin + '/?topic=' + topic + '&message=' + root + '&land=dossier'),
      ]);
      await initial.finished();
      const response = await initial.json();
      assert.equal(response.next_cursor !== null, paged);
      await page.locator('body[data-ready=true]').waitFor();
      await toggle('Access').waitFor();
      await frames();
    }
    try {
      await enter();
      const buildStamp = await verifyPencilBuild(page, build);
      const start = await snap('entry');
      assert.deepEqual(start.slice(-4), ['Access', 'Plain', 'Signs', 'Tools']);
      assert.equal(await toggle('Access').getAttribute('aria-expanded'), 'true');
      await card(question).waitFor();
      if (paged) {
        const button = dossier.getByRole('button', { name: 'Show earlier replies', exact: true });
        await toggle('Signs').click();
        for (let pass = 1; pass <= 2; pass++) {
          const previous = await order();
          await button.click();
          // One slot in previous is the plain reply. Wait for another group.
          await dossier.locator('.stack-exchange-label').nth(previous.length - 1).waitFor();
          const current = await snap('earlier-' + pass);
          assert.deepEqual(current.slice(-previous.length), previous);
          const weeks = current.filter(label => label.startsWith('Week ')).map(label => Number(label.slice(5)));
          assert.deepEqual(weeks, [...new Set(weeks)].sort((a, b) => a - b));
          assert.equal(await toggle('Signs').getAttribute('aria-expanded'), 'true');
        }
        // An older preview can already hold the first labelled member,
        // whose message id is also the id of the exchange.
        await toggle('Schedule').click();
        await card(schedule).waitFor();
        assert.equal(await card(schedule).count(), 1);
        assert.equal(await card(schedule).evaluate(node => node.closest('[data-dossier-exchange]')?.dataset.dossierExchange), schedule);
      } else {
        const answer = await post('Yes, the side door opens early.', question, 'Access');
        await card(answer).waitFor();
        assert.deepEqual(await snap('live'), start);
        assert.equal(await toggle('Access').getAttribute('aria-expanded'), 'true');
        await post('The tables are set.', root, 'Tables');
        await toggle('Tables').waitFor();
        assert.deepEqual(await snap('added'), [...start, 'Tables']);
        // Let reads and read receipts finish before replacing the document.
        await page.waitForLoadState('networkidle');
        await enter();
        assert.deepEqual(await snap('reopened'), ['Plain', 'Signs', 'Tools', 'Access', 'Tables']);
      }
      assert.deepEqual(failures, []);
      report.push({ scene, version: browser.version(), buildStamp, snapshots });
    } catch (error) {
      await page.screenshot({ path: join(out, engine + '-' + scene + '-error.png') });
      console.error(failures, (await dossier.innerText({ timeout: 500 }).catch(() => 'missing dossier')).slice(0, 850), errors());
      throw error;
    } finally { await page.close(); }
  }
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  fixture.stdin.end();
  if ((await exit).code !== 0) process.stderr.write(errors());
}
