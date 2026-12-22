import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6500);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.keyboard.press('?');
    const guide = page.getByRole('dialog', { name: 'Pointer, keys and taps' });
    await guide.waitFor();
    const help = term => guide.locator('dt').filter({ hasText: term }).locator('xpath=following-sibling::dd[1]');
    const reply = await help(/^Reply$/).innerText();
    assert.match(reply, /press New dossier in the Dossiers heading or press ⌘Return/);
    assert.doesNotMatch(reply, /✎ beside a topic/);
    const keys = await help(/^Dossier shortcuts$/).innerText();
    assert.match(keys, /⌘→ closes a dossier into Dossiers.*closed row in Dossiers to archive it.*⌘⌫ moves it to Trash/);
    assert.match(keys, /⌘↑ and ⌘↓ move the dossier up or down, as in the feed/);
    assert.match(keys, /After clicking or tapping a row in Dossiers in the right rail, press ⇧↓ on its feed title to select that row and the next/);
    assert.match(keys, /⌘Z undoes the last action.*including Archive, Trash or a move/);
    assert.match(keys, /Writing and Decks keep their own keys/);
    const swipe = await help(/^Swipe a dossier$/).innerText();
    assert.match(swipe, /two fingers on a dossier’s feed title.*80 pixels across/);
    assert.match(swipe, /On a phone, swipe the title at least 80 pixels to the right and lift/);
    assert.match(swipe, /The dossier closes into Dossiers\. Hold ⌘ while swiping to archive it or ⇧⌘ to move it to Trash/);
    assert.match(swipe, /Swiping right on a closed row in Dossiers flashes that row/);
    await guide.getByText('Dossier shortcuts', { exact: true }).evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: join(out, engine + '-' + width + '-' + colorScheme + '.png') });

    await page.keyboard.press('?');
    assert.equal(await guide.count(), 1, 'another question mark does not duplicate the guide');
    await page.keyboard.press('Escape');
    await guide.waitFor({ state: 'hidden' });

    if (phone) await page.locator('#rail-open').tap();
    const legend = page.locator('#keyboard-shortcuts');
    await page.locator('#settings-open').click();
    if (phone) await page.locator('#settings-dialog .settings-back').tap();
    await page.locator('[data-section="Keyboard shortcuts"]').click();
    const feed = legend.getByText('In the messages', { exact: true }).locator('xpath=following-sibling::dl[1]');
    const rail = legend.getByText('In Dossiers', { exact: true }).locator('xpath=following-sibling::dl[1]');
    assert.match(await feed.innerText(), /⌘⌫.*move a dossier to Trash/s);
    assert.match(await feed.innerText(), /⇧↓.*after clicking or tapping a row in Dossiers in the right rail.*select that row and the next/s);
    assert.match(await rail.innerText(), /⌘↑ ⌘↓.*move the dossier up or down, as in the feed/s);
    assert.match(await rail.innerText(), /⌘Z.*undo the last action, including Archive, Trash or a move/s);

    await page.keyboard.press('Escape');
    await legend.waitFor({ state: 'hidden' });
    await page.context().setOffline(true);
    await page.keyboard.press('?');
    await guide.waitFor();
    assert.equal(await help(/^Dossier shortcuts$/).innerText(), keys, 'the wording is still available after connection loss');
    await page.close();
    console.log(engine + ' ' + width + ' ' + colorScheme + ': rendered keys, trackpad and phone swipe, repeat, Escape and offline guide passed');
  }
  const archive = await readFile('docs/dossier-below-more.md', 'utf8');
  assert.match(archive, /Command–Right Arrow closes a dossier into Dossiers/);
  assert.match(archive, /Command–Down Arrow moves the dossier down/);
  const interaction = await readFile('docs/interaction.md', 'utf8');
  assert.match(interaction, /Swiping right on a closed row in Dossiers flashes that row/);
  assert.match(interaction, /After clicking or tapping a row in Dossiers, press ⇧↓\s+on its feed title to select that row and the next/);
  assert.match(interaction, /⌘Z undoes the last action, including Archive,\s+Trash or a move/);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
