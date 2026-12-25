import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', mode, widthOnly] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of widthOnly ? [Number(widthOnly)] : [390, 1280]) {
    const phone = width === 390, topic_id = `dossier-notice-${width}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Dossier notices' }] });
    let sequence = 0;
    const commit = async request => {
      const answer = await control({ ...request, topic_id, operation_id: `${topic_id}-${++sequence}` });
      assert.equal(answer.status, 'committed', JSON.stringify(answer));
      return answer.result;
    };
    const act = (kind, message_id, args, sender = actor) => commit({ method: 'stack_act', sender, kind, message_id, args });
    const title = 'A very long dossier name with enough words to wrap across several rows of the phone and the desktop rail';
    const { message_id: root, seq } = await commit({ method: 'agent_message', sender: agent, source: 'topic',
      join: true, body: 'A test dossier with a long name.', read: true, divergence_reason: 'Independent fixture dossier.' });
    await act('stack.name', root, { name: title }, agent);
    await act('message.star', root, { starred: true });
    await act('stack.aside', root, { through: seq });
    const plainTitle = 'An unstarred dossier with a long name used to verify the Archive shelf and phone feed';
    const { message_id: plain } = await commit({ method: 'agent_message', sender: agent, source: 'topic',
      join: true, body: 'An ordinary dossier.', read: true, divergence_reason: 'Independent fixture dossier.' });
    await act('stack.name', plain, { name: plainTitle }, agent);
    const secondTitle = 'A second dossier with its own Archive Undo';
    const { message_id: second } = await commit({ method: 'agent_message', sender: agent, source: 'topic',
      join: true, body: 'Independently archived.', read: true, divergence_reason: 'Independent fixture dossier.' });
    await act('stack.name', second, { name: secondTitle }, agent);

    const page = await browser.newPage({ viewport: { width, height: 860 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const receiptFor = (kind, target) => page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command') || response.request().method() !== 'POST') return false;
        const request = response.request().postDataJSON();
        return request?.kind === kind && request.target?.message_id === target;
      });
      const recorded = async receipt => assert.equal((await (await receipt).json()).status, 'committed');
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      for (const asset of ['app.mjs', 'archive-shelf.mjs', 'dossier-set-menu.mjs', 'dossier-undo-notice.mjs',
        'outline-menus.mjs', 'rail-menu-commands.mjs', 'stack-feed.mjs', 'things-rail.mjs', 'rails.css']) {
        const served = await page.request.get(origin + '/' + asset);
        assert.ok(served.ok(), asset);
        assert.deepEqual(await served.body(), await readFile('web/' + asset), asset);
      }
      const section = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const rail = phone ? '#open-dossiers-popup' : '#things';
      const row = page.locator(`${rail} [data-open-dossier="${root}"][data-kept]`);
      const ordinary = page.locator(`#messages .reply-stack[data-stack="${plain}"]`);
      const ordinaryHead = ordinary.locator('.stack-head').first();
      const another = page.locator(`#messages .reply-stack[data-stack="${second}"]`);
      const open = async () => {
        if (phone && !await page.locator('#open-dossiers-popup').isVisible()) await page.locator('#open-dossiers-count').click();
      };
      const notice = page.locator('.kept-dossier-toast');
      const checkNotice = async (words, image) => {
        const status = mode === 'restore-only' ? notice.getByRole('status') :
          notice.getByRole('status', { name: words, exact: true });
        await status.waitFor();
        await page.screenshot({ path: `${out}/${engine}-${width}-${image}.png`, animations: 'disabled' });
        assert.equal(await status.getAttribute('aria-label'), words, 'the full name remains accessible');
        const geometry = await status.evaluate(line => ({
          height: line.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(line).lineHeight),
          whiteSpace: getComputedStyle(line).whiteSpace, title: line.querySelector('.dossier-notice-title')?.textContent,
        }));
        assert.ok(geometry.height <= geometry.lineHeight + 1, JSON.stringify(geometry));
        assert.equal(geometry.whiteSpace, 'pre');
        const expectedTitle = words.includes(plainTitle) ? plainTitle : title;
        assert.equal(geometry.title, expectedTitle.slice(0, 39).trimEnd() + '…', JSON.stringify(geometry));
        const buttonBox = await notice.getByRole('button').boundingBox();
        assert.ok(buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= width);
        await notice.getByRole('button', { name: 'Undo', exact: true }).waitFor();
      };

      const press = target => phone ? target.tap() : target.click();
      const menu = async (row, choice, card = row === ordinaryHead ? ordinary : null) => {
        if (card) {
          const tool = card.locator(':scope > .stack-tools > [data-tool="menu"]');
          await tool.scrollIntoViewIfNeeded();
          await tool.evaluate(button => button.click());
        } else await row.click({ button: 'right' });
        const name = new RegExp('^' + choice + '\\b', 'i');
        await press(page.getByRole('menuitem', { name }).or(page.getByRole('menuitemcheckbox', { name })).last());
      };
      const undo = () => press(notice.getByRole('button', { name: 'Undo', exact: true }));
      const quiet = async words => {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await notice.count(), 0, words);
      };
      const undoRestore = async id => {
        const reverse = receiptFor('stack.aside', id);
        await page.keyboard.press('Meta+z');
        await recorded(reverse);
      };
      const checkStackedUndo = async () => {
        await menu(another.locator('.stack-head').first(), 'Archive', another);
        await another.waitFor({ state: 'hidden' });
        const older = notice.getByRole('status', { name: `Archived “${plainTitle}”`, exact: true });
        const newer = notice.getByRole('status', { name: `Archived “${secondTitle}”`, exact: true });
        await newer.waitFor();
        await older.waitFor();
        const reverse = receiptFor('stack.aside', second);
        await page.locator('#open-dossiers-count').press('Meta+z');
        await recorded(reverse);
        await another.waitFor();
        await newer.waitFor({ state: 'detached' });
        assert.ok(await older.isVisible(), 'keyboard Undo only closes the newest dossier’s toast');
      };
      if (mode === 'stacked-only') {
        await menu(ordinaryHead, 'Archive');
        await ordinary.waitFor({ state: 'hidden' });
        await checkStackedUndo();
        console.log(`PASS ${engine} ${width}: keyboard Undo leaves the earlier Archive toast visible`);
        continue;
      }
      for (const attempt of [1, 2]) {
        await open();
        await row.waitFor();
        const restore = receiptFor('stack.aside', root);
        if (attempt === 1) await press(row);
        else await menu(row, 'Back to the feed');
        await recorded(restore);
        await section.waitFor();
        await quiet('Bringing a kept dossier back stays quiet');
        await undoRestore(root);
        await section.waitFor({ state: 'hidden' });
      }
      console.log(`PASS ${engine} ${width}: quiet Open dossiers row and Back to the feed menu, with keyboard Undo`);
      if (mode === 'restore-only') continue;

      await open();
      await menu(row, 'Unstar');
      await row.waitFor({ state: 'hidden' });
      await checkNotice(`Unstarred and archived “${title}”`, 'kept-unstar');
      await undo();
      await row.waitFor();
      console.log(`PASS ${engine} ${width}: kept-row Unstar and Undo`);

      await menu(row, 'Move to Trash');
      await row.waitFor({ state: 'hidden' });
      await checkNotice(`Moved “${title}” to Trash`, 'kept-trash');
      await undo();
      await row.waitFor();
      await menu(row, 'Move to Trash');
      await row.waitFor({ state: 'hidden' });
      await checkNotice(`Moved “${title}” to Trash`, 'kept-trash-again');
      await page.keyboard.press('Escape');

      if (phone) await press(page.locator('#things-open'));
      const trash = page.locator('#things .archive-trash');
      await press(trash.locator('summary'));
      const trashed = trash.locator(`li[data-id="${root}"] button`).first();
      await trashed.waitFor();
      await press(trashed);
      await press(page.getByRole('menuitem', { name: 'Move out of trash' }));
      await trashed.waitFor({ state: 'hidden' });
      await checkNotice(`Took “${title}” out of Trash`, 'trash-restore');
      await undo();
      await trashed.waitFor();
      if (phone) await page.keyboard.press('Escape');
      console.log(`PASS ${engine} ${width}: Trash from kept row twice, restore from Trash shelf, Undo in both directions`);

      const archiveFromFeed = () => menu(ordinaryHead, 'Archive');
      await ordinary.waitFor();
      await archiveFromFeed();
      await ordinary.waitFor({ state: 'hidden' });
      await checkNotice(`Archived “${plainTitle}”`, 'feed-archive');
      await undo();
      await ordinary.waitFor();
      await archiveFromFeed();
      await ordinary.waitFor({ state: 'hidden' });
      await checkNotice(`Archived “${plainTitle}”`, 'feed-archive-again');

      await checkStackedUndo();

      const shelf = page.locator(`#things .shelf-dossier[data-id="${plain}"]`);
      const bringBack = async () => {
        if (phone) {
          if (!await ordinary.isVisible()) await press(page.locator('#messages .stack-more'));
          await ordinary.waitFor();
          await menu(ordinaryHead, 'Bring back');
        } else {
          await shelf.waitFor();
          await menu(shelf, 'Bring back');
        }
      };
      for (const attempt of [1, 2]) {
        const restore = receiptFor('stack.aside', plain);
        await bringBack();
        await recorded(restore);
        await ordinary.waitFor();
        // The committed restore clears the earlier Archive notice after its position refresh.
        await notice.getByRole('status', { name: /^Archived / }).waitFor({ state: 'hidden' });
        await quiet('Bringing an archived dossier back stays quiet');
        if (attempt === 1) {
          await undoRestore(plain);
          if (!phone) await ordinary.waitFor({ state: 'hidden' });
          else await ordinary.locator('[aria-label="Bring back"]').first().waitFor({ state: 'attached' });
        }
      }
      console.log(`PASS ${engine} ${width}: unstarred feed Archive and ${phone ? 'phone More' : 'Archive shelf'} Bring back twice with Undo`);

      await ordinary.waitFor();
      const giveStar = receiptFor('message.star', plain);
      await menu(ordinaryHead, 'Star');
      await recorded(giveStar);
      await notice.waitFor({ state: 'hidden' });
      const keptAgain = page.locator(`${rail} [data-open-dossier="${plain}"][data-kept]`);
      const keep = receiptFor('stack.aside', plain);
      if (phone) await ordinary.locator('.stack-name').first().press('Meta+ArrowRight');
      else await menu(ordinaryHead, 'Close');
      await recorded(keep);
      await ordinary.waitFor({ state: 'hidden' });
      await open();
      await keptAgain.waitFor();
      assert.equal(await notice.count(), 0, 'Keep is quiet after Core confirms the position');
      assert.deepEqual(errors, []);
      console.log(`PASS ${engine} ${width}: starred feed Keep is quiet`);
    } catch (error) {
      const menuItems = await page.locator('[role="menu"] button:visible').evaluateAll(nodes =>
        nodes.map(button => button.getAttribute('aria-label') || button.textContent));
      console.error('Visible menu actions:', menuItems);
      await page.screenshot({ path: `${out}/${engine}-${width}-failure.png` });
      throw error;
    } finally {
      await page.context().close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
