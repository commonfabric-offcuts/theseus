// A fact's file source opens like the Files rail: a PDF and a picture show in a new tab, and other files offer Download.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const pdf = Buffer.from(await readFile(new URL('./fixtures/rail-preview.pdf.b64', import.meta.url), 'utf8'), 'base64').toString('ascii');
const files = [{ name: 'Harbor plan.pdf', pdf }, { name: 'Harbor diagram.png', png: [900, 600] }, { name: 'Harbor notes.txt', text: 'Tide tables' }];
const notebookFile = { name: 'Filed harbor plan.pdf', pdf };
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const phone of [false, true]) {
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    try {
      const { origin } = await control({ method: 'ready' });
      await control({ method: 'facts_citing_files', attachments: files, notebook_file: notebookFile });
      const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
        hasTouch: phone, isMobile: phone });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      const card = page.getByRole('complementary', { name: 'Fact card' });
      const closeCard = () => card.getByRole('button', { name: 'Close', exact: true }).click();
      const showFact = index => page.getByRole('button', { name: new RegExp('^Harbor paper ' + index) }).first().click();
      const openFile = async name => {
        const source = card.getByRole('button', { name, exact: true });
        await source.waitFor();
        const [tab] = await Promise.all([context.waitForEvent('page'), phone ? source.tap() : source.click()]);
        return tab;
      };
      await showFact(0);
      for (const attempt of [1, 2]) {
        const [response, plan] = await Promise.all([
          context.waitForEvent('response', {
            predicate: response => new URL(response.url()).pathname === '/api/media/pdf-preview',
            timeout: 12000,
          }),
          openFile('Harbor plan.pdf'),
        ]);
        assert.equal(response.status(), 200, 'PDF preview ' + attempt);
        assert.equal((await response.allHeaders())['content-type'], 'application/pdf');
        assert.match((await response.allHeaders())['content-disposition'], /^inline/);
        await plan.close();
      }

      await closeCard();
      await showFact(1);
      const diagram = await openFile('Harbor diagram.png');
      await diagram.waitForFunction(() => Boolean(document.querySelector('link[rel=stylesheet]')?.sheet), null, { timeout: 12000 });
      const picture = diagram.locator('img');
      await picture.waitFor();
      assert.equal(await picture.evaluate(async image => { await image.decode(); return image.naturalWidth; }), 900);
      assert.equal(await diagram.evaluate(() => document.documentElement.scrollWidth <= innerWidth && innerWidth), phone ? 390 : 1280, 'the picture fits the screen');
      const download = diagram.getByRole('link', { name: 'Download', exact: true });
      await download.waitFor();
      if (phone) assert.ok((await download.boundingBox()).height >= 44);
      assert.equal(await diagram.getByRole('heading').textContent(), 'Harbor diagram.png');
      await diagram.screenshot({ path: join(output, (phone ? 'phone' : 'desktop') + '-picture.png') });

      // Reading on to another fact, or leaving the card, keeps the picture on screen. Only Download expires.
      const shown = () => picture.evaluate(image => image.complete && image.naturalWidth > 0 && image.getClientRects().length > 0);
      await (phone ? closeCard() : showFact(2));
      await diagram.getByText('To download, open this file again', { exact: true }).waitFor();
      assert.ok(await shown(), 'the picture stays after its card');
      assert.equal(await diagram.locator('a[href]').count(), 0);
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      assert.ok(await shown(), 'the picture stays after the board reloads');
      await diagram.close();

      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await showFact(2);
      const notes = await openFile('Harbor notes.txt');
      await notes.getByRole('link', { name: 'Download', exact: true }).waitFor();
      assert.equal(await notes.locator('img').count(), 0);
      await notes.close();
      await closeCard();
      await showFact(3);
      const filed = await openFile(notebookFile.name);
      await filed.getByRole('link', { name: 'Download', exact: true }).waitFor();
      assert.equal(await filed.getByRole('heading').textContent(), notebookFile.name);
      await filed.close();

      await context.close();
      console.log(engine, phone ? '390×844' : '1280×900', 'passes');
    } finally {
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
}
