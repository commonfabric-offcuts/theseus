import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [engine = 'webkit'] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { name, health } = await control({ method: 'wiki_frame_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  const frameModule = page.waitForRequest('**/wiki-page-frame.mjs');
  await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
  const frame = page.locator('.wiki-page-frame');
  await frame.getByRole('button', { name: name + ' New', exact: true }).click();
  await frame.getByRole('tab', { name: 'About', exact: true }).click();
  await frame.getByRole('button', { name: 'Fields', exact: true }).click();
  const button = frame.getByRole('button', { name: 'Discuss Work', exact: true });
  await button.scrollIntoViewIfNeeded();
  await page.evaluate(async url => {
    const { WikiPageFrame } = await import(url);
    const update = WikiPageFrame.prototype.updateFactDiscussion;
    window.workBubbleRefreshes = 0;
    WikiPageFrame.prototype.updateFactDiscussion = function (fact) {
      update.call(this, fact);
      if (fact.field === 'Work') window.workBubbleRefreshes += 1;
    };
  }, (await frameModule).url());
  await button.evaluate(node => {
    window.workBubble = node;
    window.workBubbleWords = node.firstChild;
  });
  const { x, y, width, height } = await button.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  try {
    const refreshesAtPress = await page.evaluate(() => window.workBubbleRefreshes);
    // Change a different section of this page while the About bubble is held.
    assert.equal((await control({ method: 'wiki_frame_correct', fact: health })).status, 'committed');
    await page.waitForFunction(before => window.workBubbleRefreshes > before, refreshesAtPress, { timeout: 10000 });
    assert.equal(await button.evaluate(node => node === window.workBubble && node.firstChild === window.workBubbleWords),
      true, 'an unchanged discussion refresh must keep the pressed button and its text node');
  } finally {
    await page.mouse.up();
  }
  await frame.getByRole('textbox', { name: 'Reply about Work…' }).waitFor();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  console.log(`${engine}: Wiki discussion opened after a refresh during the press.`);
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}
