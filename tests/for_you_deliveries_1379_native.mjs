import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const { control, exit, errors } = fixtureControl(child);
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 880 }, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      const { origin } = await control({ method: 'ready' });
      const ids = await control({ method: 'for-you-deliveries' });
      const page = await context.newPage();
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      page.setDefaultTimeout(8000);
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const press = locator => phone ? locator.tap() : locator.click();
      const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      const row = kind => panel.locator(`[data-dossier="${ids[kind].root}"]`);
      const strip = kind => row(kind).locator('.for-you-question-resources');
      const file = kind => strip(kind).getByRole('button', { name: 'Open ' + ids[kind].filename + ' in a new tab' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await press(phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title'));
      await row('preview').locator('.cover-accept').waitFor();
      const prefix = join(output, [engine, width, look].join('-'));
      for (const kind of ['preview', 'page', 'answer', 'decision', 'message']) {
        await row(kind).scrollIntoViewIfNeeded();
        await file(kind).waitFor();
        const pictures = kind === 'preview' ? 3 : 1;
        await strip(kind).locator('img').nth(pictures - 1).waitFor();
        const links = await row(kind).locator('a.for-you-link').evaluateAll(nodes => nodes.map(a => a.href));
        assert.deepEqual(links, [kind === 'message' ? 'https://example.test/context' : new URL(ids[kind].link, origin).href,
          'https://example.test/map', 'https://example.test/notes'], kind);
        assert.deepEqual(await strip(kind).locator(':scope > *').evaluateAll(nodes => nodes.map(node =>
          node.matches('a') ? 'link' : node.querySelector('img')?.alt ?? node.querySelector('.file-name')?.textContent ?? node.textContent)),
        ['link', 'link', 'link', 'preview-1.png', ...(pictures === 3 ? ['preview-2.png', 'preview-3.png', '+2'] : []), ids[kind].filename]);
        assert.ok(await strip(kind).evaluate(el =>
          el.previousElementSibling.matches('.agent-card-wait-source') && el.nextElementSibling.matches('.agent-card-wait-actions') &&
          el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1), kind);
        if (kind === 'preview') {
          await panel.screenshot({ path: prefix + '-preview.png' });
          await file(kind).scrollIntoViewIfNeeded();
          await panel.screenshot({ path: prefix + '-pictures.png' });
        }
        if (kind === 'decision') {
          assert.equal(ids[kind].filename.length, 300);
          await file(kind).scrollIntoViewIfNeeded();
          assert.ok(await file(kind).evaluate(button => {
            const name = button.querySelector('.file-name');
            const box = button.getBoundingClientRect(), label = name.getBoundingClientRect();
            return name.scrollWidth > name.clientWidth && Math.abs(box.top + box.height / 2 - label.top - label.height / 2) < 1;
          }), 'a long file name stays centered and clipped inside its pill');
          await panel.screenshot({ path: prefix + '-filename.png' });
        }
      }

      const openTab = async (control, check) => {
        const opened = context.waitForEvent('page', { timeout: 8000 });
        await press(control);
        const tab = await opened;
        tab.setDefaultTimeout(8000);
        await check(tab);
        await tab.close();
      };
      const image = strip('preview').locator('img').first();
      for (let i = 0; i < 2; i++) {
        await openTab(strip('preview').locator('a').first(), tab => tab.waitForURL(new URL(ids.preview.link, origin).href));
        if (phone) await openTab(image, tab => tab.locator('#image-page img:visible').waitFor());
        else {
          await press(image);
          const viewer = page.locator('.image-window');
          await viewer.locator('img:visible').waitFor();
          await viewer.getByRole('button', { name: 'Close window' }).click();
        }
        await openTab(file('message'), tab => tab.getByRole('heading', { name: ids.message.filename }).waitFor());
        assert.ok(await row('preview').locator('.cover-accept').isVisible());
        assert.equal(await page.locator('.card-reply-composer:visible').count(), 0);
      }
      await control({ method: 'for-you-resource-remove', file: ids.message.file });
      await file('message').waitFor({ state: 'detached' });
      await strip('message').locator('img').waitFor();
      await row('preview').scrollIntoViewIfNeeded();
      await control({ method: 'for-you-resource-edit', source: ids.preview.source });
      await strip('preview').getByRole('link', { name: 'New plan' }).waitFor();
      assert.deepEqual(await strip('preview').locator('a').evaluateAll(nodes => nodes.map(a => a.href)),
        [new URL(ids.preview.link, origin).href, 'https://example.test/new']);
      await file('preview').waitFor();
      if (!phone) {
        await press(row('answer').getByRole('button', { name: 'Reply…', exact: true }));
        const draft = row('answer').getByRole('textbox', { name: 'Reply', exact: true });
        await draft.fill('Keep this draft');
        await control({ method: 'for-you-resource-edit', source: ids.answer.source });
        await row('answer').getByText('Close this reply to update the wait.').waitFor();
        assert.equal(await draft.inputValue(), 'Keep this draft');
        assert.ok(await strip('answer').evaluate(el => el.inert), 'superseded links cannot open under a draft');
      }
      assert.deepEqual(faults, []);
      console.log(JSON.stringify({ engine, width, look, kinds: Object.keys(ids), openings: 2, removal: true, edit: true }));
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
} finally {
  await browser.close();
}
