import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const result = { engine, cases: [] };
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  result.browserVersion = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const label = `${width}-${colorScheme}`, phone = width === 390, topic = 'tag-line-' + label;
    await control({ method: 'light_outcome', outcome: 'books-' + label, title: 'Books', topic: { id: topic, title: 'Reading list' } });
    const posted = await control({ method: 'agent_message', source: 'topic', sender: actor, topic_id: topic,
      body: 'Winter reading', read: true, divergence_reason: 'Independent fixture dossier.',
      operation_id: 'post-' + label });
    assert.equal(posted.status, 'committed');
    const id = posted.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce',
      isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const picker = page.getByRole('dialog', { name: 'Tags', exact: true });
      const field = picker.getByRole('textbox');
      const dossier = page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      const card = dossier.locator('.message-card').first();
      await card.waitFor();
      const anchor = dossier.locator('[data-tool=menu]');
      if (phone) await card.locator('.message-time').tap();
      else await dossier.locator('.stack-head').hover();
      const activate = locator => phone ? locator.tap() : locator.click();
      await activate(anchor);
      await activate(page.getByRole('menuitem', { name: 'Tags…', exact: true }));
      for (const name of ['Favorites', 'Ideas', 'Novels']) {
        await field.fill(name);
        await activate(picker.getByRole('button', { name: `Add “${name}”`, exact: true }));
        await picker.getByRole('button', { name, exact: true, pressed: true }).waitFor();
      }
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      const line = dossier.locator('.stack-head .stack-tags');
      await line.locator('.stack-tags-more').waitFor();
      const mark = line.getByRole('img', { name: 'Tags', exact: true });
      assert.equal(await mark.getAttribute('width'), '13');
      assert.equal(await mark.locator('path').getAttribute('fill'), 'currentColor');
      assert.deepEqual(await line.locator('.stack-tag').allTextContents(), ['Favorites', 'Ideas']);
      assert.equal(await line.locator('.stack-tag-comma').textContent(), ', ');
      assert.equal(await line.locator('.stack-tags-more').textContent(), '+1');
      assert.equal(await line.locator('.stack-tags-more').getAttribute('aria-label'), '1 more tag');
      await activate(page.locator('#people-heading'));
      await page.locator('#topic-title-edit').waitFor({ state: 'hidden' });
      assert.ok(await line.evaluate(tags => {
        const last = tags.lastElementChild.getBoundingClientRect(), clip = tags.getBoundingClientRect();
        return last.width > 0 && last.right <= clip.right + 1;
      }), 'the count fits on the tag line');
      await page.screenshot({ path: join(out, label + '-dossier-tags.png'), animations: 'disabled' });

      // Chromium's native key input supplies both layout interpretations of
      // the same physical key. WebKit's native Alt+T makes the usual key.
      const cdp = engine === 'chromium' ? await context.newCDPSession(page) : null;
      const physical = async symbol => {
        if (!cdp) return page.keyboard.press('Alt+t');
        const args = { modifiers: 1, key: symbol, code: 'KeyT', windowsVirtualKeyCode: 84 };
        await cdp.send('Input.dispatchKeyEvent', { ...args, type: 'keyDown', text: symbol });
        await cdp.send('Input.dispatchKeyEvent', { ...args, type: 'keyUp' });
      };
      await page.evaluate(() => {
        window.optionTagEvents = [];
        document.addEventListener('keydown', event => {
          if (event.code === 'KeyT') window.optionTagEvents.push([event.key,event.isTrusted,event.altKey]);
        }, true);
      });
      const variants = cdp ? ['†', '¥'] : ['t'];
      for (const symbol of variants) {
        await card.focus();
        await physical(symbol);
        await picker.waitFor();
        assert.equal(await field.inputValue(), '');
        await picker.getByRole('button', { name: 'Novels', exact: true, pressed: true }).waitFor();
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'hidden' });
      }
      assert.deepEqual(await page.evaluate(() => window.optionTagEvents), variants.map(symbol => [symbol, true, true]));

      // The same event during real writing leaves the character to the browser.
      const editor = page.locator('#inline-writing-body');
      await editor.waitFor();
      await editor.focus();
      await editor.fill('Reading ');
      await page.keyboard.press('End');
      if (cdp) await physical('†');
      else {
        await page.keyboard.press('Alt+t');
        await page.keyboard.insertText('†');
      }
      assert.equal(await picker.count(), 0);
      assert.equal(await editor.inputValue(), 'Reading †');
      assert.deepEqual(errors, []);
      result.cases.push({ label, nativePhysicalKey: true, deliveredKeys: variants, tagsOnLine: 2, more: 1 });
      console.log('PASS', label);
    } catch (error) {
      result.failure = error.stack;
      await context.pages()[0]?.screenshot({ path: join(out, label + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  result.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
}
assert.deepEqual(result.fixture, { code: 0, signal: null });
