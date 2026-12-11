import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
assert.ok(output, 'Supply an evidence directory.');
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
let browser;
try {
  const { origin } = await fixture.control({ method: 'ready' });
  const ids = await fixture.control({ method: 'for-you-still-needed-781', checked_ask_tag: 'Reviews' });
  await fixture.control({ method: 'for-you-checking-page-783', asks: [ids.two_day] });
  const counts = await fixture.control({ method: 'for-you-checking-781' });
  assert.deepEqual(counts.checking, [ids.two_day]);
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 870 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  await page.goto(origin + '/?workspace=w1');
  await page.locator('body[data-ready=true]').waitFor();
  const badge = page.locator('#outline a[data-topic-id="t1"] .topic-state[data-lands]');
  await badge.waitFor({ state: 'attached' });
  const collapsed = page.locator('#outline [data-workspace-id="w1"] .ol-disclosure[aria-expanded=false]');
  if (await collapsed.isVisible()) await collapsed.click();
  await badge.click();
  const stored = await page.waitForFunction(() => {
    const choice = sessionStorage.getItem('waiting-question:topic:t1');
    return choice && JSON.parse(choice);
  });
  const { message_id: actual } = await stored.jsonValue();
  await page.waitForFunction(id => new URLSearchParams(location.search).get('message') === id, actual);
  assert.equal(actual, ids.six_hour, 'the outline opens the first active Ask');

  const details = scope => scope.locator(`[data-open-dossier="${ids.two_day}"] .open-dossier-detail`);
  const popup = page.locator('#open-dossiers-popup[open]');
  await page.locator('#open-dossiers-count').click();
  await details(popup).filter({ hasText: /\bChecking$/ }).waitFor();
  await page.screenshot({ path: join(output, 'open-dossiers-checking.png') });
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  const things = page.locator('#things');
  const reviews = things.locator('.tag-switch[data-tag-key="reviews"]');
  const thingsOpen = page.locator('#things-open');
  if (await thingsOpen.isVisible()) await thingsOpen.click();
  await reviews.click();
  const tagged = details(things.locator('[data-key=dossiers]'));
  await tagged.filter({ hasText: /\bChecking$/ }).waitFor();
  await page.screenshot({ path: join(output, 'tagged-checking.png') });

  await fixture.control({ method: 'for-you-checking-response-783', ask: ids.two_day, withdraw: false });
  await tagged.filter({ hasText: /\bWaiting on you$/ }).waitFor();
  await page.screenshot({ path: join(output, 'tagged-confirmed.png') });
  await page.locator('#open-dossiers-count').click();
  await details(popup).filter({ hasText: /\bWaiting on you$/ }).waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });

  await fixture.control({ method: 'for-you-checking-page-783', asks: [ids.two_day] });
  await tagged.filter({ hasText: /\bChecking$/ }).waitFor();
  await page.locator('.topic-header-wait').click();
  const forYou = page.locator('.for-you-window');
  await forYou.locator('summary').filter({ hasText: /^Checking · 1$/ }).click();
  await forYou.getByRole('button', { name: 'Pull back', exact: true }).click();
  await tagged.filter({ hasText: /\bWaiting on you$/ }).waitFor();
  assert.deepEqual((await fixture.control({ method: 'for-you-checking-781' })).checking, []);
  await writeFile(join(output, 'checking-asks.json'), JSON.stringify({ counts, ids, actual,
    openDossiers: ['Checking', 'Waiting on you'], tagged: ['Checking', 'Waiting on you'],
    pullBack: 'Waiting on you' }, null, 2) + '\n');
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
