import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const evidence = [];
let browser, page;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const setting = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: '1340-enable', kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));

  const topic = 'arrival-pill-1340';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop arrivals' }] });
  let serial = 0;
  const post = async (body, { parent, sender = 'person', read = true } = {}) => {
    const receipt = await control({ method: 'agent_message', topic_id: topic, whole_topic: true,
      operation_id: '1340-post-' + ++serial, sender, body, read, join: sender !== 'person',
      post_args: {
        ...(parent && { reply_to: parent, reply_without_quote: 'A fixture update.' }),
        ...(sender !== 'person' && { intent: 'tell', addressees: [actor] }),
      },
    });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const a = await post('Workshop layout');
  const b = await post('Workshop supplies');
  const notes = Array.from({ length: 18 }, (_, i) => 'Station ' + (i + 1) + ' needs space for equipment and notes.').join('\n\n');
  for (let i = 0; i < 4; i++) await post('Survey ' + (i + 1) + '\n\n' + notes, { parent: a });

  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 840 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    // Keep automated sighting from clearing the deliberately unread reply.
    document.hasFocus = () => false;
  });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const dock = page.locator('#things .things-sec[data-key=dossiers]');
  const center = page.locator('#messages > [data-center-dossier]:visible');
  const pills = page.locator(':is(.new-above,.new-below):visible');
  const pick = async root => {
    if (!await dock.evaluate(node => node.open)) await dock.locator('.things-disclosure').click();
    await dock.locator('button[data-open-dossier="' + root + '"]').click();
    await center.locator('xpath=self::*[@data-dossier="' + root + '"]').waitFor();
  };
  const snapshot = async (label, id) => {
    const value = await page.evaluate(id => {
      const entry = document.querySelector('#messages .message-card[data-id="' + id + '"]');
      const center = document.querySelector('#messages > [data-center-dossier]');
      return { centered: center?.dataset.dossier, scroll: window.scrollY, connected: Boolean(entry?.isConnected),
        rects: entry?.getClientRects().length ?? 0, prepared: Boolean(entry?.closest('[data-prepared-dossier]')),
        pills: [...document.querySelectorAll('.new-above:not([hidden]),.new-below:not([hidden])')]
          .filter(node => node.getClientRects().length).map(node => node.textContent) };
    }, id);
    evidence.push({ label, id, ...value });
    return value;
  };
  const receive = async words => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const id = await post(words, { parent: a, sender: agent, read: false });
    await pills.first().waitFor();
    const before = await snapshot(words, id);
    assert.equal(before.centered, a);
    assert.equal(before.connected, true);
    assert.equal(before.pills.length, 1, words);
    return id;
  };

  await pick(b);
  await pick(a);
  const switched = await receive('A reply before switching from the Dock');
  await pick(b);
  assert.deepEqual((await snapshot('after Dock switches center', switched)).pills, [],
    'The Dock switch clears the previous center’s pill');

  await pick(a);
  const first = await receive('Live reply to the first dossier');
  await page.screenshot({ path: join(output, 'first-arrival.png') });
  await page.locator('#new-message').click();
  await page.locator('#inline-kind-message').click();
  const subject = 'A new workshop dossier';
  await page.locator('#inline-writing-body').fill(subject);
  await page.locator('#inline-send').click();
  await center.locator('.stack-name').filter({ hasText: subject }).waitFor();
  const after = await snapshot('after Send changes center', first);
  assert.notEqual(after.centered, a);
  assert.equal(after.pills.length, 0, 'The old dossier no longer offers a feed arrival');
  await page.screenshot({ path: join(output, 'after-send.png') });

  await pick(a);
  const next = await receive('A fresh reply after returning to the first dossier');
  await pills.click();
  await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, next);
  await pills.waitFor({ state: 'hidden' });
  await snapshot('click lands and clears', next);

  const last = await receive('A reply before putting the last dossier away');
  await center.locator(':scope > .stack-toggle').focus();
  await page.keyboard.press('Meta+ArrowRight');
  await page.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
  assert.deepEqual((await snapshot('after Caught up', last)).pills, [], 'Caught up has no pill for a closed dossier');
  await page.screenshot({ path: join(output, 'caught-up.png') });
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 2500 }).catch(() => {});
  throw error;
} finally {
  await writeFile(join(output, 'arrival.json'), JSON.stringify(evidence, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0);
}
