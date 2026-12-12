import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', look = 'paper', trigger = 'directional'] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const topic = 'floating-new';
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
  const send = async (label, fields) => {
    const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-' + label, ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const root = await send('root', { sender: 'person', whole_topic: true, body: 'The workshop agenda.' });
  const secondRoot = trigger === 'multiple'
    ? await send('second-root', { sender: 'person', whole_topic: true, body: 'The rehearsal agenda.' }) : null;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  const faults = [], read = [];
  let holdRead = null;
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    const held = holdRead;
    if (held && command.kind === 'topic.read_through' && command.args.seen_revisions?.[held.id]) await held.wait;
    await route.continue();
  });
  page.on('pageerror', error => faults.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return;
    const command = request.postDataJSON();
    if (command.kind === 'topic.read_through') read.push(command.args.seen_revisions);
  });
  page.setDefaultTimeout(8500);
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const popFolded = async id => {
    const source = page.locator(`#messages .message-card[data-id="${id}"]`);
    await source.hover();
    await source.getByRole('button', { name: 'Pop out message', exact: true }).click();
    const panel = page.locator(`[data-window-message="${id}"]`);
    const title = panel.locator('.message-window-title');
    await title.press('Enter');
    assert.equal(await panel.getAttribute('data-folded'), 'true');
    return { id, panel, title };
  };
  const first = await popFolded(root);
  const second = secondRoot && await popFolded(secondRoot);
  const pending = new Map();
  for (const [position, window] of [first, second].filter(Boolean).entries()) {
    const arrival = await send('arrival-' + position, { sender: agent, join: true, reply_to: window.id,
      addressees: [actor], reply_without_quote: 'This update applies to the whole agenda.',
      body: position ? 'The rehearsal is in the side room.' : 'The rehearsal starts at noon.' });
    const entry = window.panel.locator(`[data-floating-entry][data-id="${arrival}"]`);
    await entry.waitFor({ state: 'attached' });
    await window.panel.getByText('1 new', { exact: true }).waitFor();
    pending.set(arrival, { ...window, entry, revision: 1, card: window.panel.locator(`.message-card[data-id="${arrival}"]`) });
  }
  const [initial] = pending.values();
  const { title, panel, entry } = initial;
  if (trigger === 'dossier' && look === 'black') {
    const [id] = pending.keys();
    const source = await control({ method: 'agent_view', actor: agent, name: 'source',
      args: { source_ref: { kind: 'message', id } } });
    assert.ok(source.body.includes('The rehearsal starts at noon.'));
    const edit = await control({ method: 'agent_edit', sender: agent, message_id: id, revision: 1,
      operation_id: topic + '-correct-arrival',
      body: source.body.replace('The rehearsal starts at noon.', 'The rehearsal starts at one.') });
    assert.equal(edit.status, 'committed', JSON.stringify(edit));
    initial.revision = 2;
    await initial.card.locator('.message-preview').filter({ hasText: 'The rehearsal starts at one.' }).waitFor({ state: 'attached' });
  }
  const before = {
    header: await title.getAttribute('aria-label'),
    cardNew: await entry.locator('.cover-window-new-label:not([hidden])').count(),
    folded: await panel.getAttribute('data-folded'),
    read: read.some(seen => [...pending.keys()].some(id => seen?.[id])),
  };
  const label = [engine, look, trigger].join('-');
  await page.screenshot({ path: join(output, label + '-folded.png') });
  const record = facts => writeFile(join(output, label + '.json'), JSON.stringify(facts, null, 2) + '\n');
  await record({ before });
  assert.deepEqual(before, { header: 'Expand message window · 1 new', cardNew: 1, folded: 'true', read: false });

  const chosen = trigger === 'dossier' ? '#messages .stack-new-action:visible' : '.new-below:visible, .new-above:visible';
  const signal = page.locator(chosen).first();
  let order = [...pending.keys()];
  if (!second) {
    const reference = page.locator(`#messages [data-window-reference="reply"][data-id="${order[0]}"]`);
    const box = await reference.boundingBox();
    assert.ok(box && box.y < 900, 'the popped-out reply has a reading position above or in view');
    await page.getByRole('button', { name: 'Read 1 new message above', exact: true }).waitFor();
  }
  if (second) {
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('#messages').getBoundingClientRect().bottom <= innerHeight + 1);
    const references = await page.locator('#messages [data-window-reference=reply]').evaluateAll(nodes =>
      nodes.map(node => node.dataset.id));
    order = references.filter(id => pending.has(id));
    assert.equal(order.length, pending.size);
    await signal.filter({ hasText: /^↑ 2 new$/ }).waitFor();
  }
  const landings = [];
  for (const arrival of order) {
    const target = pending.get(arrival);
    await signal.waitFor();
    const spoken = await signal.getAttribute('aria-label') ?? await signal.textContent();
    const position = await page.evaluate(() => scrollY);
    const readArrival = page.waitForResponse(async response => {
      const request = response.request();
      if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
      const command = request.postDataJSON();
      if (command.kind !== 'topic.read_through' || command.args.seen_revisions?.[arrival] !== target.revision) return false;
      const receipt = await response.json();
      return receipt.status === 'committed' && receipt.result?.seen_revisions?.[arrival] === target.revision;
    }).then(() => null, error => error);
    let releaseRead;
    holdRead = { id: arrival, wait: new Promise(resolve => { releaseRead = resolve; }) };
    try {
      await signal.click();
      await target.card.and(page.locator('.waiting-landing:focus')).waitFor();
      assert.equal(await target.panel.getAttribute('data-folded'), 'false');
      await target.entry.locator('.cover-window-new-label').filter({ hasText: /^new$/ }).waitFor();
      assert.equal(await target.entry.getAttribute('data-cover-window-new'), '');
      assert.equal(await target.card.evaluate(card => getComputedStyle(card).outlineWidth), '2px');
      if (!second) await page.screenshot({ path: join(output, label + '-landed.png') });
    } catch (error) {
      const state = await page.evaluate(() => ({
        active: document.activeElement?.closest('[data-id]')?.dataset.id,
        folded: [...document.querySelectorAll('.message-window')].map(node => node.dataset.folded),
        scrollY, pending: [...document.querySelectorAll('.new-above, .new-below, .stack-new-action')]
          .map(node => [node.getClientRects().length > 0, node.textContent]),
      }));
      throw Error(JSON.stringify({ chosen, spoken, position, state, order, arrival, read, faults }), { cause: error });
    } finally {
      holdRead = null;
      releaseRead();
    }
    const y = await page.evaluate(() => scrollY);
    assert.equal(y, position, 'the feed stays at its reading place when the New count changes');
    const readError = await readArrival;
    if (readError) throw readError;
    await target.entry.locator('.cover-window-new-label:not([hidden])').waitFor({ state: 'hidden' });
    assert.equal(await target.entry.getAttribute('data-cover-window-new'), null);
    assert.ok(read.some(seen => seen?.[arrival]), 'the shared read receipt includes the focused reply');
    landings.push({ arrival, spoken, position, y, revision: target.revision });
  }
  await signal.waitFor({ state: 'hidden' });
  await page.locator('#messages .stack-new-action:visible, .new-below:visible, .new-above:visible').waitFor({ state: 'hidden' });
  if (!second) {
    await page.screenshot({ path: join(output, label + '-read.png') });
    await title.press('Enter');
    assert.equal(await title.getAttribute('aria-label'), 'Expand message window');
    assert.equal(await panel.getByText('1 new', { exact: true }).count(), 0);
  }
  await record({ before, order, landings });
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
