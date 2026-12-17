import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', size = '1440', look = 'black', colorScheme = 'dark'] = process.argv.slice(2);
const width = Number(size);
const phone = width === 390;
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
const errors = [];
const requests = [];
let browser, page;

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'agent-card-messages-1185' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({
    viewport: { width, height: 930 }, colorScheme, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce',
  });
  await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const visit = async path => {
    page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
        const { name, args } = request.postDataJSON();
        requests.push({ name, args });
      }
    });
    await page.goto(origin + path);
  };
  const press = locator => phone ? locator.tap() : locator.click();
  const openAgents = async () => {
    const tab = page.getByRole('tab', { name: 'Agents', exact: true });
    if (await tab.getAttribute('aria-selected') !== 'true') await press(tab);
  };
  const card = actor => page.locator('.team-agent-card[data-team-actor="' + actor + '"]');
  const scribe = () => card('scribe');
  const watcher = () => card('watcher');
  const builder = () => card('agent-a');



  const toggle = (agent, name) => agent.getByRole('button', { name: name + ' section', exact: true });
  const section = (agent, key) => agent.locator('[data-agent-card-section="' + key + '"]');
  const ask = async () => {
    await press(builder().getByRole('button', { name: 'Ask Builder', exact: true }));
    const sheet = page.locator('#new-message-sheet[open]');
    await sheet.locator('#inline-kind-message[aria-selected=true]').waitFor();
    await sheet.locator('#inline-who-chip').filter({ hasText: /^Ask Builder/ }).waitFor();
    await sheet.locator('#inline-writing-body').waitFor();
    assert.ok(!new URL(page.url()).hash, 'the one-use action is consumed');
    await sheet.screenshot({ path: join(output, 'ask.png') });
    await press(sheet.locator('#new-message-close'));
    await sheet.waitFor({ state: 'hidden' });
  };

  await visit('/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await openAgents();
  await builder().locator('.agent-card-hours').waitFor();
  await section(builder(), 'latest').getByRole('link').first().waitFor();
  assert.match(await builder().locator('.agent-card-status').innerText(), /Busy/i);
  assert.equal(await builder().getAttribute('data-busy'), '');
  assert.ok(await builder().evaluate(node => {
    const location = node.querySelector('.agent-card-where');
    const hours = node.querySelector('.agent-card-hours');
    const twoWeeks = node.querySelector('.agent-calendar:not(.agent-card-hours)');
    return location.nextElementSibling === hours &&
      node.querySelector('.agent-card-outputs').compareDocumentPosition(twoWeeks) & Node.DOCUMENT_POSITION_FOLLOWING;
  }), 'Layout B puts the 12 hours immediately after the location and Two weeks after Outputs');
  await builder().screenshot({ path: join(output, 'busy-expanded.png') });

  const names = [
    ['12 hours', 'activity'], ['Asks you', 'asks'], ['Latest', 'latest'],
    ['Its queue', 'queue'], ['Topics', 'topics'], ['Outputs', 'outputs'], ['Two weeks', 'calendar'],
  ];
  for (const [name, key] of names) {
    const disclosure = toggle(builder(), name);
    if (phone) {
      const { width, height } = await disclosure.boundingBox();
      assert.ok(width >= 44 && height >= 44, name);
    }
    await press(disclosure);
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    await section(builder(), key).locator('.agent-card-fold-summary').waitFor();
    assert.equal(await section(builder(), key).evaluate(node =>
      [...node.children].filter(child => child.getClientRects().length).length), 2, name);
    await press(disclosure);
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
  }

  await press(toggle(builder(), 'Latest'));
  await press(toggle(builder(), 'Two weeks'));
  await builder().screenshot({ path: join(output, 'busy-folded.png') });
  await visit('/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await openAgents();
  await toggle(builder(), 'Latest').waitFor();
  assert.equal(await toggle(builder(), 'Latest').getAttribute('aria-expanded'), 'false');
  assert.equal(await toggle(builder(), 'Two weeks').getAttribute('aria-expanded'), 'false');
  await ask();
  await visit('/?team=w1');
  await builder().getByRole('button', { name: 'Ask Builder', exact: true }).waitFor();
  for (const [agent, text] of [[watcher(), /Idle/i], [scribe(), /Idle[\s\S]*days/i]]) {
    const status = agent.locator('.agent-card-status');
    await status.waitFor();
    assert.match(await status.innerText(), text);
  }
  await watcher().scrollIntoViewIfNeeded();
  assert.equal(await toggle(watcher(), 'Latest').getAttribute('aria-expanded'), 'false');
  await press(toggle(watcher(), 'Latest'));
  assert.equal(await toggle(builder(), 'Latest').getAttribute('aria-expanded'), 'true');
  await section(watcher(), 'latest').getByText('No recent messages', { exact: true }).filter({ visible: true }).waitFor();
  await watcher().screenshot({ path: join(output, 'idle.png') });
  await scribe().screenshot({ path: join(output, 'idle-days.png') });
  await card('relay').scrollIntoViewIfNeeded();
  await section(card('relay'), 'latest').getByRole('link').first().waitFor();
  assert.equal(await section(card('relay'), 'latest').getByRole('link').count(), 1);
  await ask();
  await visit('/?team=w1');
  await press(card('agent-b').getByRole('button', { name: 'Ask Reviewer', exact: true }));
  let sheet = page.locator('#new-message-sheet[open]');
  await sheet.locator('#inline-who-chip').filter({ hasText: /^Ask Reviewer/ }).waitFor();
  const words = 'Keep this draft with Reviewer.';
  await sheet.locator('#inline-writing-body').fill(words);
  await sheet.locator('#inline-save-state[data-save=saved]').waitFor();
  await press(sheet.locator('#new-message-close'));

  await visit('/?team=w1');
  await press(builder().getByRole('button', { name: 'Ask Builder', exact: true }));
  sheet = page.locator('#new-message-sheet[open]');
  await sheet.getByText('Finish this draft before opening another Ask.', { exact: true }).waitFor();
  assert.equal(await sheet.locator('#inline-writing-body').inputValue(), words);
  assert.match(await sheet.locator('#inline-who-chip').textContent(), /^Ask Reviewer/);

  for (const invalid of ['not-in-this-outcome', 'owner', 'offline-agent']) {
    await visit('/?conversation=w1#act=agent-ask&choice=' + invalid);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(() => !location.hash);
    assert.equal(await page.locator('#new-message-sheet[open]').count(), 0, invalid);
  }

  await visit('/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await press(page.locator('#new-message'));
  sheet = page.locator('#new-message-sheet[open]');
  const unaddressed = 'These notes have no recipient.';
  const field = sheet.locator('#inline-writing-body');
  await field.fill(unaddressed);
  const who = sheet.locator('#inline-who-chip');
  const originalAddressing = await who.textContent();
  assert.doesNotMatch(originalAddressing, /Builder|Reviewer/);
  await sheet.locator('#inline-save-state[data-save=saved]').waitFor();
  await press(sheet.locator('#new-message-close'));
  await openAgents();
  await press(builder().getByRole('button', { name: 'Ask Builder', exact: true }));
  await sheet.getByText('Finish this draft before opening another Ask.', { exact: true }).waitFor();
  assert.equal(await field.inputValue(), unaddressed);
  assert.equal(await who.textContent(), originalAddressing);
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 4000 }).catch(() => {});
  console.error(fixture.errors());
  throw error;
} finally {
  await writeFile(join(output, 'requests.json'), JSON.stringify(requests, null, 2) + '\n');
  await browser?.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
