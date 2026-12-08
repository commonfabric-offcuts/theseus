import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
const result = { engine, cases: [] };
let browser;
try {
  const { origin, actor, instance_id: instanceId } = await control({ method: 'ready' });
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
      else await dossier.locator('.stack-head-card > .stack-head').hover();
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
      await activate(page.locator('#topic-title'));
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

      if (colorScheme === 'light') {
        const send = async (suffix, words) => {
          const receipt = await control({ method: 'agent_message', source: 'topic',
            topic_id: topic, operation_id: suffix + '-' + label,
            ...(words.reply_to ? { reply_without_quote: 'Synthetic fixture reply.' }
              : { divergence_reason: 'Separate synthetic fixture dossier.' }), ...words });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          return receipt.result.message_id;
        };
        await send('human-reply', { sender: actor, reply_to: id, body: 'The reading list is ready.' });
        const chevron = dossier.locator(':scope > .stack-toggle');
        await chevron.waitFor();
        if (await dossier.getAttribute('data-fold') !== 'open') await activate(chevron);
        await page.locator(`#messages .reply-stack[data-stack="${id}"][data-fold=open]`).waitFor();
        await activate(page.locator('#topic-title'));
        await chevron.focus();
        await page.getByRole('toolbar', { name: 'This message', exact: true }).waitFor({ state: 'hidden' });
        assert.equal(await chevron.getAttribute('aria-expanded'), 'true');
        await physical(variants[0]);
        await picker.waitFor();
        assert.equal(await chevron.getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'hidden' });
        assert.equal(await chevron.getAttribute('aria-expanded'), 'true');
        assert.equal(await dossier.getAttribute('data-fold'), 'open');
        assert.equal(await chevron.evaluate(button => button === document.activeElement), true);

        if (!phone) {
          const heading = card.locator(':scope > .stack-head');
          // Give the fixture the tall card and two head positions from the design review.
          await card.evaluate(node => { node.style.minHeight = '60dvh'; });
          for (const [y, side] of [[150, 'below'], [700, 'above']]) {
            await heading.evaluate((head, top) => {
              const stack = head.closest('.reply-stack');
              stack.style.position = 'relative';
              stack.style.top = '0px';
              stack.style.top = (top - head.getBoundingClientRect().top) + 'px';
            }, y);
            await chevron.evaluate(node => node.focus({ preventScroll: true }));
            await physical(variants[0]);
            await picker.getByRole('button', { name: 'Novels', exact: true, pressed: true }).waitFor();
            const [headBox, pickerBox, cardBox] = await Promise.all([
              heading.boundingBox(), picker.boundingBox(), card.boundingBox(),
            ]);
            assert.ok(cardBox.height >= 510, 'the fixture card is tall');
            assert.ok(Math.abs(pickerBox.x + pickerBox.width - headBox.x - headBox.width) <= 1,
              'picker and dossier head right edges line up');
            const expectedTop = side === 'below' ? headBox.y + headBox.height + 4 : headBox.y - pickerBox.height - 4;
            assert.ok(Math.abs(pickerBox.y - expectedTop) <= 1, `picker sits just ${side} the dossier head`);
            assert.ok(pickerBox.y >= 8 && pickerBox.y + pickerBox.height <= 852,
              'the picker, including its chips, fits in the viewport');
            await page.screenshot({ path: join(out, '1280-light-picker-' + side + '.png'), animations: 'disabled' });
            (result.headPlacement ??= []).push({ side, headBox, pickerBox, cardHeight: cardBox.height });
            await page.keyboard.press('Escape');
            await picker.waitFor({ state: 'hidden' });
            assert.equal(await chevron.evaluate(button => button === document.activeElement), true);
          }
          await card.evaluate(node => {
            node.style.removeProperty('min-height');
            const stack = node.closest('.reply-stack');
            stack.style.removeProperty('top');
            stack.style.removeProperty('position');
          });
        }

        await send('agent-primer', { sender: 'aim-ux', join: true, addressees: [actor], body: 'Ready to review.' });
        const internal = await send('agent-root', { sender: 'aim-core', join: true, addressees: ['aim-ux'],
          body: 'Check between agents.' });
        await send('agent-reply', { sender: 'aim-ux', addressees: ['aim-core'], reply_to: internal, body: 'Checked.' });
        const quietPage = await context.newPage();
        quietPage.on('pageerror', error => errors.push(error.message));
        // Open with the reader's existing choice to show coordination.
        await quietPage.addInitScript(key => sessionStorage.setItem(key, 'true'),
          JSON.stringify(['theseus-coordination', instanceId, actor]));
        await quietPage.goto(origin + '/?topic=' + topic);
        await quietPage.locator('body[data-ready=true]').waitFor();
        const compact = quietPage.locator(`#messages .reply-stack[data-stack="${internal}"][data-compact=true]`);
        await compact.waitFor();
        const compactChevron = compact.locator(':scope > .stack-toggle');
        await compactChevron.focus();
        await quietPage.keyboard.press('Alt+t');
        const quietPicker = quietPage.getByRole('dialog', { name: 'Tags', exact: true });
        await quietPicker.waitFor();
        await quietPicker.getByRole('textbox').fill('Internal');
        await activate(quietPicker.getByRole('button', { name: 'Add “Internal”', exact: true }));
        await quietPicker.getByRole('button', { name: 'Internal', exact: true, pressed: true }).waitFor();
        await quietPage.keyboard.press('Escape');
        await quietPicker.waitFor({ state: 'hidden' });
        await compact.locator('.stack-tags .stack-tag').filter({ hasText: /^Internal$/ }).waitFor();
        assert.equal(await compact.getAttribute('data-fold'), 'head');
        assert.ok((await compact.boundingBox()).height <= 52, 'tagged coordination stays one quiet row');
        await compact.screenshot({ path: join(out, label + '-compact-tags.png'), animations: 'disabled' });
        await page.bringToFront();
        (result.shortcutAndCompact ??= []).push({ label, chevronStillOpen: true, focusReturned: true, compactTag: 'Internal' });
      }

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
