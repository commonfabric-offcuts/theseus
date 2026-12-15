import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, onlyWidth] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'for-you-still-needed-781' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of onlyWidth ? [+onlyWidth] : [1440, 1024, 390, 320]) {
    for (const look of ['black', 'paper']) {
      const phone = width <= 760;
      const context = await browser.newContext({ viewport: { width, height: 844 },
        hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(8000);
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const shot = name => page.screenshot({ path: join(out, `${engine}-${width}-${look}-${name}.png`) });
      const pinSend = css => page.evaluate(css => {
        const send = document.getElementById('inline-send');
        const marker = document.createComment('Send home');
        send.before(marker);
        const style = send.getAttribute('style');
        document.body.append(send);
        send.style.cssText = 'position:fixed;display:block;z-index:94;' + css;
        window.toastFixture.restoreSend = () => {
          if (style === null) send.removeAttribute('style');
          else send.setAttribute('style', style);
          marker.replaceWith(send);
        };
        window.dispatchEvent(new Event('scroll'));
      }, css);
      const restoreSend = () => page.evaluate(() => window.toastFixture.restoreSend());
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const tray = page.locator('body > .toast-tray');
      const panel = page.locator('.for-you-window');
      const heading = panel.locator('.floating-window-title');
      if (!phone) await heading.waitFor();
      await page.evaluate(async () => {
        const { showDossierUndo } = await import('/dossier-undo-notice.mjs');
        const title = 'Next steps for showing a whole picture in a message, with a very long title '.repeat(4);
        const clear = [];
        const show = (words, options, undo, dossierTitle) => {
          const dismiss = showDossierUndo(document, words, undo, dossierTitle, undefined, { duration: Infinity, ...options });
          clear.push(dismiss);
          return dismiss;
        };
        window.toastFixture = {
          show, clear,
          undo: show(`Archived “${title}”`, {}, () => { window.toastFixture.undone = true; }, title),
        };
      });
      await tray.waitFor();
      const betweenFrames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const checkPosition = async where => {
        await betweenFrames();
        const [toast, forYou, send] = await Promise.all([
          tray.boundingBox(), !phone && await panel.count() ? panel.boundingBox() : null,
          await page.locator('#inline-send').count() ? page.locator('#inline-send').boundingBox() : null,
        ]);
        assert.ok(toast && toast.x >= -1 && toast.y >= -1 && toast.x + toast.width <= width + 1, JSON.stringify(toast));
        if (where === 'phone') {
          assert.ok(Math.abs(toast.x - 16) < 1 && Math.abs(width - toast.x - toast.width - 16) < 1);
          assert.ok(Math.abs(844 - toast.y - toast.height - 64) < 1);
        } else if (where === 'corner') {
          assert.ok(Math.abs(width - toast.x - toast.width - 16) < 1);
          const bottom = toast.y + toast.height;
          assert.ok(Math.abs(844 - bottom - 16) < 1 || send && Math.abs(send.y - bottom - 8) < 1,
            JSON.stringify({ toast, send }));
        } else if (where === 'above') {
          assert.ok(Math.abs(toast.x + toast.width - forYou.x - forYou.width) < 1, JSON.stringify({ toast, forYou }));
          assert.ok(Math.abs(toast.y + toast.height + 8 - forYou.y) < 1, JSON.stringify({ toast, forYou }));
          assert.ok(toast.width <= forYou.width + 1);
        } else {
          assert.ok(Math.abs(toast.x + toast.width + 8 - forYou.x) < 1, JSON.stringify({ toast, forYou }));
          assert.ok(Math.abs(toast.y + toast.height - forYou.y - forYou.height) < 1, JSON.stringify({ toast, forYou }));
        }
        if (send) assert.ok(toast.x + toast.width <= send.x || send.x + send.width <= toast.x ||
          toast.y + toast.height <= send.y || send.y + send.height <= toast.y, JSON.stringify({ toast, send }));
      };
      await checkPosition(phone ? 'phone' : 'above');
      assert.equal(await tray.locator('.release-toast').count(), 1);
      await page.evaluate(() => {
        const { show } = window.toastFixture;
        show('Already at top', { tone: 'note' });
        show('This dossier moved while you were writing. Check where it belongs, then try again.', { tone: 'trouble' });
      });
      await checkPosition(phone ? 'phone' : 'above');
      await shot(phone ? 'phone' : 'folded');
      if (phone) {
        await pinSend('right:16px;bottom:104px');
        await betweenFrames();
        const [noticeAt, sendAt] = await Promise.all([tray.boundingBox(), page.locator('#inline-send').boundingBox()]);
        assert.ok(noticeAt.y + noticeAt.height + 7 <= sendAt.y, JSON.stringify({ noticeAt, sendAt }));
        await restoreSend();
        await checkPosition('phone');
      }
      const undo = tray.getByRole('button', { name: 'Undo', exact: true });
      assert.equal(await undo.locator('kbd').isVisible(), !phone);
      if (phone) assert.ok((await undo.boundingBox()).height >= 44);
      const trouble = tray.locator('[data-tone=trouble] span');
      assert.ok(await trouble.evaluate(row => row.clientHeight > parseFloat(getComputedStyle(row).lineHeight)));
      await page.evaluate(() => {
        const { show } = window.toastFixture;
        show('Kept “☀️”', {}, () => {});
        show('Moved “Thursday” to Planning', {}, () => { window.toastFixture.undone = true; });
      });
      assert.equal(await tray.locator('.release-toast').count(), 3);
      assert.equal(await tray.getByText('Already at top').count(), 0);
      assert.equal(await tray.getByText(/^Archived “Next steps/).count(), 0);
      await undo.last().click();
      assert.equal(await page.evaluate(() => window.toastFixture.undone), true);
      if (!phone) {
        await heading.click();
        await panel.locator('.for-you-list-row').first().waitFor();
        await checkPosition('above');
        await shot('open');
        const drag = async (handle, y) => {
          const box = await handle.boundingBox();
          const x = box.x + Math.min(20, box.width / 2);
          const before = await panel.getAttribute('style');
          await page.mouse.move(x, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(x, y, { steps: 8 });
          await page.mouse.up();
          await betweenFrames();
          assert.notEqual(await panel.getAttribute('style'), before, 'drag moved the real For you window');
        };
        await drag(heading, 400);
        await checkPosition('above');
        await drag(panel.locator('.floating-window-grip'), 740);
        await checkPosition('above');
        await drag(heading, 55);
        await checkPosition('left');
        await shot('left');
        await heading.click();
        // Put the folded window just below Send so the tray fits above
        // vertically but would cover Send without the collision check.
        await pinSend('left:65vw;top:520px');
        await betweenFrames();
        const dragged = await panel.evaluate(node => {
          const before = node.style.transform;
          const send = document.getElementById('inline-send').getBoundingClientRect();
          if (send.top < 0 || send.bottom > innerHeight) throw new Error('fixture Send is outside the viewport');
          node.style.transform = `translate(${send.x - 24}px, ${send.y + 16}px)`;
          return before;
        });
        await checkPosition('left');
        const edited = await panel.evaluate(node => {
          const before = node.getAttribute('style');
          Object.assign(node.style, { transform: 'translate(12px,12px)', width: `${innerWidth - 24}px`,
            height: `${innerHeight - 24}px` });
          node.dataset.folded = 'false';
          return before;
        });
        await checkPosition('corner');
        await panel.evaluate((node, { edited, dragged }) => {
          node.setAttribute('style', edited);
          node.style.transform = dragged;
          node.dataset.folded = 'true';
        }, { edited, dragged });
        await restoreSend();
        await panel.getByRole('button', { name: 'Close For you' }).click();
        await panel.waitFor({ state: 'hidden' });
        await checkPosition('corner');
      }
      await page.evaluate(async () => {
        const { mountToast } = await import('/toast-tray.mjs');
        const dialog = document.createElement('dialog');
        dialog.id = 'toast-fixture-dialog';
        dialog.style.width = 'min(360px, 90vw)';
        const field = document.createElement('input');
        dialog.append(field);
        document.body.append(dialog);
        dialog.showModal();
        field.focus();
        window.toastFixture.show('Copied inside the dialog', { tone: 'done' });
        const connection = document.createElement('div');
        connection.className = 'release-toast connection-toast';
        connection.textContent = 'Theseus is updating…';
        window.toastFixture.connection = mountToast(document, connection, { topLayer: true, persistent: true });
      });
      const local = page.locator('#toast-fixture-dialog > .toast-tray');
      await local.waitFor();
      assert.equal(await local.evaluate(node => node.matches(':popover-open')), true);
      assert.equal(await page.locator('#toast-fixture-dialog input').evaluate(node => node === document.activeElement), true);
      await page.evaluate(() => {
        window.toastFixture.connection.dismiss();
        document.getElementById('toast-fixture-dialog').close();
      });
      await local.waitFor({ state: 'detached' });
      if (width === 390 && look === 'paper') {
        const failure = 'Could not archive “Four”. Try again.';
        await page.evaluate(message => {
          const { show, clear } = window.toastFixture;
          for (const dismiss of clear.splice(0)) dismiss();
          for (const name of ['One', 'Two', 'Three']) show(`Archived “${name}”`, {}, () => {});
          show(message, { tone: 'trouble' });
        }, failure);
        const undos = tray.getByRole('button', { name: 'Undo', exact: true });
        const trouble = tray.getByText(failure, { exact: true });
        await trouble.waitFor();
        assert.equal(await undos.count(), 2);
        assert.equal(await tray.getByText('Archived “One”', { exact: true }).count(), 0);
        await page.evaluate(() => window.toastFixture.show('Already at bottom', { tone: 'note' }));
        assert.ok(await trouble.isVisible());
        assert.ok(await tray.getByText('Already at bottom', { exact: true }).isVisible());
        assert.equal(await undos.count(), 1);
        await shot('trouble-with-latest');
      }
      assert.deepEqual(errors, []);
      console.log(`PASS ${engine} ${width} ${look}`);
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
