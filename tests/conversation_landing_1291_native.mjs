// Exercise the actual rail, Conversation and Reader through isolated Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser, page;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const second = 'fixture-reviewing-agent';
  const { topic_id: topic } = await control({ method: 'coordinator', coordinator: agent,
    team: [second], operation_id: randomUUID() });
  const commit = async request => {
    const receipt = await control({ ...request, operation_id: randomUUID() });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', sender, body,
    topic_id: topic, whole_topic: true, read: true, post_args });
  const { message_id: root } = await post('person', 'Review the station plan.', { addressees: [agent], intent: 'tell' });
  const { message_id: reply } = await post(agent, 'Both sites are ready.', {
    reply_to: root, reply_without_quote: 'Reporting on the entire plan.' });
  const cover = await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
    args: { nature: 'Decision', stands: 'Two sites are ready for review.', waiting: [] } });
  const otherText = 'Can both teams check the older station?';
  const { message_id: other } = await post('person', otherText, {
    reply_to: reply, addressees: [agent, second], intent: 'ask' });
  const { message_id: recent } = await post('person', 'The new station opened today.', { divergence_reason: 'A separate station report.' });
  const topicState = async () => (await control({ method: 'agent_view', name: 'topic', actor, args: { topic_id: topic } })).topic;
  const otherWaits = (await topicState()).asks;
  assert.deepEqual(otherWaits.map(ask => ask.actor_id).sort(), [agent, second].sort());
  assert.ok(otherWaits.every(ask => ask.message_id === other));

  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const order = async enabled => {
    const { authority: { authority_id, authority_epoch }, steady_dossier_order: preference } =
      await (await fetch(origin + '/api/bootstrap', { headers })).json();
    if (preference.enabled === enabled) return;
    const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set', target: {}, args: { enabled },
      expected: { authority: { authority_id, authority_epoch }, order_revision: preference.revision },
    }) })).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const personal of [false, true]) {
    let mine;
    if (personal) {
      const body = 'Which site should open first?';
      ({ message_id: mine } = await post(agent, body, { reply_to: other, reply_without_quote: 'Both teams have reviewed the plan.',
        addressees: [actor], intent: 'ask', ask_wait: { root_id: root, cover_revision: cover.cover_revision,
          questions: [{ actor_id: actor, text: body, options: ['East site', 'West site'], default: 'East site', reason: null }] } }));
      assert.ok((await topicState()).asks.some(ask => ask.message_id === mine && ask.actor_id === actor));
    }
    for (const single of [true, false]) for (const width of [1440, 390]) {
      await order(single);
      const phone = width === 390;
      const key = [personal ? 'mine' : 'others', single ? 'single' : 'feed', width].join('-');
      const run = { key, errors: [], visits: [] };
      results.push(run);
      const context = await browser.newContext({ viewport: { width, height: 880 }, hasTouch: phone,
        isMobile: phone, reducedMotion: 'reduce', colorScheme: phone ? 'light' : 'dark' });
      await context.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        window.readerOpened = false;
        new MutationObserver(changes => {
          if (changes.some(change => change.target.id === 'reader')) window.readerOpened = true;
        }).observe(document, { attributes: true, attributeFilter: ['open'], subtree: true });
      }, phone ? 'paper' : 'black');
      page = await context.newPage();
      page.setDefaultTimeout(16000);
      page.on('pageerror', error => run.errors.push(error.message));
      const press = target => phone ? target.tap() : target.click();
      const ready = p => p.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor({ state: 'attached' });
      const rail = async () => {
        await ready(page);
        if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') === 'false') await page.locator('#rail-open').tap();
      };
      const row = page.locator('#outline .ol-outcome[data-workspace-id="w1"] .ol-row');
      const check = async p => {
        await p.waitForURL(url => url.searchParams.get('topic') === topic);
        await ready(p);
        await p.locator('#topic-description a.topic-state').waitFor({ state: 'attached' });
        if (mine) {
          const wait = p.locator('#messages [data-question-source="' + mine + '"]');
          await wait.and(p.locator('.waiting-landing')).waitFor();
          await wait.getByRole('button', { name: /^East site/ }).waitFor();
          assert.ok(await wait.evaluate(node => node.contains(document.activeElement)));
        } else {
          assert.equal(new URL(p.url()).search, '?topic=' + topic);
          await p.locator(single ? '.one-dossier-caught-up' : '#messages .message-card[data-id="' + recent + '"]').waitFor();
          assert.equal(await p.locator('#messages .waiting-landing').count(), 0);
        }
        assert.equal(await p.evaluate(() => window.readerOpened), false);
        assert.equal(await p.locator('#messages[data-single-dossier-view]').count(), Number(single));
        assert.equal(await p.locator('#reader[open]').count(), 0);
      };
      await page.goto(origin + '/?topic=t1');
      const links = ['.ol-conversation-control', '.ol-name'];
      for (const link of links) {
        await rail();
        const button = row.locator(link);
        const href = await button.getAttribute('data-href');
        run.visits.push({ link, href });
        if (phone && link === '.ol-name') {
          const disclosure = row.locator('.ol-disclosure');
          const expanded = await disclosure.getAttribute('aria-expanded');
          await press(button);
          assert.equal(await disclosure.getAttribute('aria-expanded'), String(expanded === 'false'));
          assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), 'true');
          assert.equal(new URL(page.url()).search, '?topic=t1');
          await press(row.locator('.ol-conversation-control'));
        } else await press(button);
        await check(page);
        assert.equal(href, '?topic=' + topic + (mine ? '&at=waiting' : ''));
        const tab = await context.newPage();
        tab.on('pageerror', error => run.errors.push(error.message));
        tab.setDefaultTimeout(16000);
        await tab.goto(origin + '/' + href);
        await check(tab);
        await tab.close();
        await page.screenshot({ path: join(out, key + '-' + link.slice(1) + '.png') });
        if (link !== links.at(-1)) {
          await rail();
          const disclosure = row.locator('.ol-disclosure');
          if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
          await press(page.locator('#outline a[data-topic-id="t1"]'));
          await page.waitForURL(url => url.searchParams.get('topic') === 't1');
        }
      }
      if (!mine) {
        const pill = page.locator('#topic-description a.topic-state');
        assert.equal(await pill.getAttribute('href'), '?topic=' + topic + '&message=' + other);
        // The tab bar hides the legacy subtitle. Inspect the actual link destination.
        const tab = await context.newPage();
        tab.on('pageerror', error => run.errors.push(error.message));
        tab.setDefaultTimeout(16000);
        await tab.goto(new URL(await pill.getAttribute('href'), origin).href);
        await tab.locator('#reader[open]').waitFor();
        assert.equal(await tab.locator('#source-body').innerText(), otherText);
        await tab.close();
        run.inspected = true;
      }
      assert.deepEqual(run.errors, []);
      await context.close();
      console.log(key, 'passed');
    }
  }
} catch (error) {
  console.error(results.at(-1));
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results }, null, 2));
}
