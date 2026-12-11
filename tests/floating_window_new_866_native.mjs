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
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  const faults = [], read = [];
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
  const source = page.locator(`#messages .message-card[data-id="${root}"]`);
  await source.hover();
  await source.getByRole('button', { name: 'Pop out message', exact: true }).click();
  const panel = page.locator(`[data-window-message="${root}"]`);
  const title = panel.locator('.message-window-title');
  await title.press('Enter');
  assert.equal(await panel.getAttribute('data-folded'), 'true');
  const arrival = await send('arrival', { sender: agent, join: true, reply_to: root, addressees: [actor],
    reply_without_quote: 'This update applies to the whole agenda.', body: 'The rehearsal starts at noon.' });
  const entry = panel.locator(`[data-floating-entry][data-id="${arrival}"]`);
  const card = panel.locator(`.message-card[data-id="${arrival}"]`);
  await entry.waitFor({ state: 'attached' });
  await panel.getByText('↩ 1', { exact: true }).waitFor();
  const before = {
    header: await title.getAttribute('aria-label'),
    cardNew: await entry.locator('.cover-window-new-label:not([hidden])').count(),
    folded: await panel.getAttribute('data-folded'),
    read: read.some(seen => seen?.[arrival]),
  };
  await page.screenshot({ path: join(output, engine + '-' + look + '-folded.png') });
  await writeFile(join(output, engine + '-' + look + '.json'), JSON.stringify(before, null, 2) + '\n');
  assert.deepEqual(before, { header: 'Expand message window · 1 new', cardNew: 1, folded: 'true', read: false });

  const chosen = trigger === 'dossier' ? '#messages .stack-new-action:visible' : '.new-below:visible, .new-above:visible';
  const signal = page.locator(chosen).first();
  await signal.waitFor();
  const spoken = await signal.getAttribute('aria-label') ?? await signal.textContent();
  const position = await page.evaluate(() => scrollY);
  const readArrival = page.waitForResponse(async response => {
    const request = response.request();
    if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
    const command = request.postDataJSON();
    if (command.kind !== 'topic.read_through' || command.args.seen_revisions?.[arrival] !== 1) return false;
    const receipt = await response.json();
    return receipt.status === 'committed' && receipt.result?.seen_revisions?.[arrival] === 1;
  });
  await signal.click();
  try {
    await card.and(page.locator('.waiting-landing:focus')).waitFor();
  } catch (error) {
    const state = await page.evaluate(() => ({
      active: document.activeElement?.outerHTML.slice(0, 260),
      folded: [...document.querySelectorAll('.message-window')].map(node => node.dataset.folded),
      scrollY, pending: [...document.querySelectorAll('.new-above, .new-below, .stack-new-action')]
        .map(node => [node.getClientRects().length > 0, node.textContent]),
    }));
    throw Error(JSON.stringify({ chosen, spoken, position, state, read, faults }), { cause: error });
  }
  assert.equal(await panel.getAttribute('data-folded'), 'false');
  assert.equal(await page.evaluate(() => scrollY), position, 'the feed stays at its reading place');
  await readArrival;
  await entry.locator('.cover-window-new-label:not([hidden])').waitFor({ state: 'hidden' });
  assert.ok(read.some(seen => seen?.[arrival]), 'the shared read receipt includes the focused reply');
  await signal.waitFor({ state: 'hidden' });
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
