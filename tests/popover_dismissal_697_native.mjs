import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [output] = process.argv.slice(2);
const engine = process.env.AIM_BROWSER ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const web = join(process.cwd(), 'web');
const origin = 'http://popover-fixture.test';
const pageBody = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/aim.css">
<main style="padding:20px;display:grid;gap:24px;justify-items:start;color:CanvasText;background:Canvas;color-scheme:light dark">
  <button type="button" id="message">Message More</button>
  <button type="button" id="cover">Cover More</button>
  <article style="padding:16px;border:1px solid CanvasText">
    <p>Another card</p><button type="button" id="under">Reply</button>
  </article>
</main>
<dialog aria-label="Guide" style="position:fixed;top:220px;left:20px;margin:0">
  <button type="button" id="guide-action">Guide action</button>
  <button type="button" id="guide-menu">Guide More</button>
</dialog>
<script type="module">
  import { openMessageMenu } from '/message-menu.mjs';
  window.guideClicks = 0;
  document.querySelector('#guide-action').onclick = () => window.guideClicks++;
  const counts = window.underlying = { presses: 0, clicks: 0, doubles: 0 };
  const under = document.querySelector('#under');
  under.addEventListener('pointerdown', () => counts.presses++);
  under.addEventListener('click', () => counts.clicks++);
  under.addEventListener('dblclick', () => counts.doubles++);
  for (const anchor of document.querySelectorAll('#message, #cover, #guide-menu')) {
    const label = anchor.id === 'cover' ? 'This cover' : 'This message';
    anchor.onclick = () => openMessageMenu({ anchor, label, sheet: true,
      items: [{ label: 'Copy link', glyph: 'link', act: () => { throw Error('Unexpected menu action'); } }] });
  }
  document.body.dataset.ready = 'true';
</script>`;

const proof = [];
await mkdir(output, { recursive: true });
const browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 850 }, hasTouch: phone, isMobile: phone, colorScheme });
    try {
      const page = await context.newPage();
      await page.route(origin + '/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: pageBody });
        if (!/^\/[a-z0-9-]+\.(css|mjs)$/.test(pathname)) return route.fulfill({ status: 404 });
        let body;
        try { body = await readFile(join(web, pathname.slice(1))); }
        catch { return route.fulfill({ status: 404 }); }
        return route.fulfill({ body, contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
      });
      await page.goto(origin);
      await page.locator('body[data-ready=true]').waitFor();
      const press = locator => phone ? locator.tap() : locator.click();
      const under = page.locator('#under');
      for (const [kind, label] of [['message', 'This message'], ['cover', 'This cover']]) {
        const anchor = page.locator('#' + kind);
        const menu = page.getByRole('menu', { name: label });
        await press(anchor);
        await menu.waitFor();
        const before = await page.evaluate(() => window.underlying);
        await press(under);
        await menu.waitFor({ state: 'detached' });
        assert.deepEqual(await page.evaluate(() => window.underlying), before, 'the dismissing press and click stay with the menu');
        await press(under);
        assert.deepEqual(await page.evaluate(() => window.underlying),
          { ...before, presses: before.presses + 1, clicks: before.clicks + 1 }, 'the second press reaches the underlying button');
        if (!phone) {
          await press(anchor);
          await menu.waitFor();
          const first = await page.evaluate(() => window.underlying);
          await under.dblclick();
          await menu.waitFor({ state: 'detached' });
          assert.deepEqual(await page.evaluate(() => window.underlying),
            { ...first, presses: first.presses + 1, clicks: first.clicks + 1 }, 'the dismissed press cannot start a background double-click');
          await under.dblclick();
          assert.equal(await page.evaluate(() => window.underlying.doubles), first.doubles + 1);
        }
        await press(anchor);
        await menu.waitFor();
        await under.focus();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        assert.ok(await anchor.evaluate(node => node === node.ownerDocument.activeElement));
        proof.push({ width, colorScheme, kind });
      }

      const message = page.locator('#message');
      const menu = page.getByRole('menu', { name: 'This message' });
      const guide = page.getByRole('dialog', { name: 'Guide' });
      await press(message);
      await menu.waitFor();
      await page.locator('dialog').evaluate(node => node.showModal());
      const guideAction = guide.getByRole('button', { name: 'Guide action' });
      await press(guideAction);
      assert.equal(await page.evaluate(() => window.guideClicks), 1, 'the modal receives its own press');
      assert.equal(await menu.count(), 1, 'an action in the modal leaves the background menu alone');
      await page.keyboard.press('Escape');
      await guide.waitFor({ state: 'hidden' });
      assert.equal(await menu.count(), 1, 'Escape belongs to the modal over the menu');
      await message.press('Escape');
      await menu.waitFor({ state: 'detached' });

      await page.locator('dialog').evaluate(node => node.showModal());
      const guideMore = guide.getByRole('button', { name: 'Guide More' });
      await press(guideMore);
      await guide.getByRole('menu').waitFor();
      await guideAction.focus();
      await page.keyboard.press('Escape');
      await guide.getByRole('menu').waitFor({ state: 'detached' });
      assert.ok(await guideMore.evaluate(node => node === document.activeElement), 'the menu in a modal restores its opener');
      await page.keyboard.press('Escape');
      await guide.waitFor({ state: 'hidden' });
      await page.locator('dialog').evaluate(node => node.show());
      await press(message);
      await menu.waitFor();
      await press(guideAction);
      await menu.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.guideClicks), 1, 'the dismissing press stops before the nonmodal button');
      await press(guideAction);
      assert.equal(await page.evaluate(() => window.guideClicks), 2, 'the next press reaches the nonmodal button');
      proof.push({ width, colorScheme, kind: 'modal boundary' });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'observations.json'), JSON.stringify(proof, null, 2) + '\n');
}
