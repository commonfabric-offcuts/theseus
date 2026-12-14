import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-frame-fixture', '--wiki-keeper-fixture', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQLi74DwADyQIG7GFyVwAAAABJRU5ErkJggg==', 'base64');

let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_frame_setup', notes: true });
  await control({ method: 'wiki_keeper_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const touch = width === 390;
    for (const [keeperId, keeper] of [[null, null], ['fixture-keeper-a', 'Avery']]) {
      const choice = keeper ?? 'the agent';
      const subject = keeper ?? 'The agent';
      const receipt = await control({ method: 'wiki_keeper_change', wiki_id: seed.wiki,
        keeper_id: keeperId, operation_id: `1125-copy-${width}-${keeperId ?? 'none'}` });
      assert.equal(receipt.status, 'committed');
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
      page.setDefaultTimeout(10000);
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), touch ? 'paper' : 'black');
      const press = target => touch ? target.tap() : target.click();
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await press(page.getByRole('button', { name: 'Harbor Field Guide Learns', exact: true }));
      const frame = page.locator('.wiki-page-frame');
      const openWikiPage = async name => {
        const row = frame.locator('.wiki-contents-row').filter({ has: page.getByText(name, { exact: true }) });
        await press(row);
        await frame.getByRole('heading', { name, exact: true }).waitFor();
      };
      await openWikiPage(seed.project_name);
      await press(frame.getByRole('button', { name: '＋ New page', exact: true }));
      const newPage = page.getByRole('dialog', { name: 'New page' });
      const instructions = newPage.getByLabel('Start with', { exact: true });
      await instructions.waitFor();
      assert.equal(await instructions.getAttribute('placeholder'),
        `Tell ${choice} how to build it (optional): paste notes, drop a screenshot, or describe what you want on this page`);
      const picker = page.waitForEvent('filechooser');
      await press(newPage.getByRole('button', { name: 'Add pictures to instructions' }));
      await (await picker).setFiles({ name: 'keeper-copy.png', mimeType: 'image/png', buffer: png });
      await newPage.getByText(`Screenshot · ${choice} will read its text`, { exact: true }).waitFor();
      await press(newPage.getByRole('button', { name: 'Remove keeper-copy.png', exact: true }));
      await press(newPage.getByRole('button', { name: 'Cancel', exact: true }));
      await newPage.waitFor({ state: 'hidden' });

      await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
      const offer = frame.getByRole('button', { name: '✦ Offer records (1)', exact: true });
      await press(offer);
      const filing = page.getByRole('dialog', { name: 'Offer records' });
      await filing.getByText(`${subject} found 1 new fact in these notes.`, { exact: true }).waitFor();
      await press(filing.getByRole('button', { name: 'Close', exact: true }));
      await filing.waitFor({ state: 'hidden' });

      await openWikiPage('Milo');
      await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
      const intro = frame.locator('.wiki-notes-intro:visible');
      const start = frame.getByRole('button', { name: 'Start Notes', exact: true });
      await start.or(intro).waitFor();
      if (await start.isVisible()) await press(start);
      await intro.waitFor();
      assert.equal(await intro.textContent(), `${subject} will offer records as you write`);
      await page.close();
      console.log(`${engine} ${width}: four labels passed with ${choice}.`);
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  assert.equal(result.code, 0, errors());
}
