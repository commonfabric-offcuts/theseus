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
    const label = `${width}-${colorScheme}`, phone = width === 390, topic = 'writing-keys-' + label;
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
      const dossier = page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      const card = dossier.locator(`.message-card[data-id="${id}"]`);
      const lit = card.and(page.locator('.lit'));
      await card.waitFor();
      const activate = locator => phone ? locator.tap() : locator.click();
      const more = page.locator('.message-bar:visible [data-act=more]');
      const menu = page.locator('.message-menu-list:visible');
      const openCardMenu = async () => {
        // A new reply can reduce the opening message to one row.
        const row = card.locator(':scope > .message-earlier:visible, :scope > .message-folded:visible');
        if (await row.isVisible()) await activate(row);
        const preview = card.locator(':scope > .message-preview');
        await preview.waitFor();
        if (phone) {
          // Tapping our own words opens the editor. The header reveals the actions.
          if (!await lit.isVisible() || !await more.isVisible()) await card.locator('.message-author').tap();
        } else await preview.hover();
        await lit.waitFor();
        assert.equal(await page.locator('#messages').getAttribute('data-last-message'), id);
        await activate(more);
        await menu.waitFor();
      };
      await openCardMenu();
      assert.equal(await page.getByRole('menuitem', { name: 'Tags…', exact: true }).count(), 0);
      await page.screenshot({ path: join(out, label + '-menu.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');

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
        window.optionKeyEvents = [];
        document.addEventListener('keydown', event => {
          if (event.code === 'KeyT') window.optionKeyEvents.push([event.key,event.isTrusted,event.altKey]);
        }, true);
      });
      const variants = cdp ? ['†', '¥'] : ['t'];
      for (const symbol of variants) {
        await card.focus();
        await physical(symbol);
        assert.equal(await picker.count(), 0);
      }
      assert.deepEqual(await page.evaluate(() => window.optionKeyEvents), variants.map(symbol => [symbol, true, true]));

      if (colorScheme === 'light') {
        const reply = await control({ method: 'agent_message', sender: actor, topic_id: topic,
          operation_id: 'human-reply-' + label, reply_to: id, reply_without_quote: 'Synthetic fixture reply.',
          body: 'The reading list is ready.' });
        assert.equal(reply.status, 'committed', JSON.stringify(reply));
        const chevron = dossier.locator(':scope > .stack-toggle');
        await chevron.waitFor();
        if (await dossier.getAttribute('data-fold') !== 'open') await activate(chevron);
        await page.locator(`#messages .reply-stack[data-stack="${id}"][data-fold=open]`).waitFor();
        await activate(page.locator('#topic-title'));
        await chevron.focus();
        await page.getByRole('toolbar', { name: 'This message', exact: true }).waitFor({ state: 'hidden' });
        assert.equal(await chevron.getAttribute('aria-expanded'), 'true');
        await physical(variants[0]);
        assert.equal(await picker.count(), 0);
        assert.equal(await chevron.getAttribute('aria-expanded'), 'true');
        assert.equal(await dossier.getAttribute('data-fold'), 'open');
        assert.equal(await chevron.evaluate(button => button === document.activeElement), true);

        if (!phone) {
          const heading = card.locator(':scope > .stack-head');
          // Give the fixture the tall card and two head positions from the design review.
          await card.evaluate(node => { node.style.minHeight = '60dvh'; });
          for (const y of [150, 700]) {
            await heading.evaluate((head, top) => {
              const stack = head.closest('.reply-stack');
              stack.style.position = 'relative';
              stack.style.top = '0px';
              stack.style.top = (top - head.getBoundingClientRect().top) + 'px';
            }, y);
            await chevron.evaluate(node => node.focus({ preventScroll: true }));
            await physical(variants[0]);
            assert.equal(await picker.count(), 0);
            assert.ok((await card.boundingBox()).height >= 510, 'the fixture card is tall');
            assert.equal(await chevron.evaluate(button => button === document.activeElement), true);
          }
          await card.evaluate(node => {
            node.style.removeProperty('min-height');
            const stack = node.closest('.reply-stack');
            stack.style.removeProperty('top');
            stack.style.removeProperty('position');
          });
        }

        // A divergence reason gives an agent root a cover and a Record.
        // Use the empty Conversation so its first exchange has neither.
        const workspace_id = 'books-' + label;
        for (const member of ['aim-ux', 'aim-core']) {
          const added = await control({ method: 'outcome_change', sender: actor, workspace_id,
            member, present: true, operation_id: 'coordination-' + member + '-' + label });
          assert.equal(added.status, 'committed', JSON.stringify(added));
        }
        const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation', args: { workspace_id } });
        const agentPost = async (sender, to, body, replyTo) => {
          const receipt = await control({ method: 'agent_message', sender, whole_topic: true, read: true,
            operation_id: 'quiet-' + sender + '-' + label, topic_id: conversation.topic_id, body,
            post_args: { intent: 'tell', addressees: [to],
              ...(replyTo && { reply_to: replyTo, reply_without_quote: 'Synthetic fixture reply.' }) } });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          return receipt.result.message_id;
        };
        const internal = await agentPost('aim-core', 'aim-ux', 'Check between agents.');
        await agentPost('aim-ux', 'aim-core', 'Checked.', internal);
        const quietPage = await context.newPage();
        quietPage.on('pageerror', error => errors.push(error.message));
        // Open with the reader's existing choice to show coordination.
        await quietPage.addInitScript(key => sessionStorage.setItem(key, 'true'),
          JSON.stringify(['theseus-coordination', instanceId, actor]));
        await quietPage.goto(origin + '/?topic=' + conversation.topic_id);
        await quietPage.locator('body[data-ready=true]').waitFor();
        await quietPage.locator('#messages[data-show-coordination=true]').waitFor();
        const compact = quietPage.locator(`#messages .reply-stack[data-stack="${internal}"][data-compact=true]`);
        await compact.waitFor();
        const compactChevron = compact.locator(':scope > .stack-toggle');
        await compactChevron.focus();
        await quietPage.keyboard.press('Alt+t');
        const quietPicker = quietPage.getByRole('dialog', { name: 'Tags', exact: true });
        assert.equal(await quietPicker.count(), 0);
        assert.equal(await compactChevron.evaluate(button => button === document.activeElement), true);
        assert.equal(await compact.getAttribute('data-fold'), 'head');
        assert.ok((await compact.boundingBox()).height <= 52, 'compact coordination stays one quiet row');
        await compact.screenshot({ path: join(out, label + '-compact.png'), animations: 'disabled' });
        await quietPage.close();
        await page.bringToFront();
        (result.shortcutAndCompact ??= []).push({ label, chevronStillOpen: true, focusReturned: true, compact: true });
      }

      // The same event during real writing leaves the character to the browser.
      const editor = page.locator('#reply-' + id + '-writing-body');
      // Dossier Reply can target the newest reply. Use this message's own action.
      if (!await editor.isVisible()) {
        // A focused dossier chevron keeps its keyboard selection on hover.
        // Return focus to this message before testing writing in its reply.
        if (!phone && await dossier.locator(':scope > .stack-toggle:focus').count()) await card.focus();
        await openCardMenu();
        await activate(menu.locator('[data-menu-key=reply]'));
      }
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
      result.cases.push({ label, nativePhysicalKey: true, deliveredKeys: variants, writingPreserved: true });
      console.log('PASS', label);
    } catch (error) {
      result.failure = error.stack;
      await context.pages().at(-1)?.screenshot({ path: join(out, label + '-failure.png') }).catch(() => {});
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
