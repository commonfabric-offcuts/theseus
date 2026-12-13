import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', scope = 'all'] = process.argv.slice(2);
const rowMatrix = scope === 'row-return';
const matrix = rowMatrix
  ? ['light', 'dark'].flatMap(scheme => ['bookends', 'paper', 'black'].map(look =>
    [engine === 'webkit' ? 390 : 1280, scheme, look]))
  : [[1280, 'light', 'bookends'], [390, 'dark', 'bookends']];
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme, look] of matrix) {
    const phone = width === 390, label = `${width}-${colorScheme}-${look}`, topic_id = `kept-return-${label}`;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    if (look !== 'bookends') await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const errors = [], asides = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/command') return;
      const command = request.postDataJSON();
      if (command.kind === 'stack.aside') asides.push(command);
    });
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      window.dossierFlights = [];
      Element.prototype.animate = function (keyframes, options) {
        if (this.classList.contains('shelf-ghost') && options.duration === 300) window.dossierFlights.push(options.duration);
        return animate.call(this, keyframes, options);
      };
    });
    page.setDefaultTimeout(8500);
    const press = locator => phone ? locator.tap() : locator.click();
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
    let counter = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${topic_id}-${++counter}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, extra = {}) => commit({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
      body, read: true, divergence_reason: 'A separate test dossier.', ...extra });
    const act = (message_id, kind, args) => commit({ method: 'stack_act', sender: actor, message_id, kind, args });
    const title = await post('Creek crossing', { join: true });
    const badge = await post('North trail');
    const reply = await post('Check the trail map.', { reply_to: badge.message_id, reply_without_quote: 'Additional field detail.' });
    const stale = await post('Weather log');
    const refused = await post('Survey notes');
    const lostRead = await post('Meadow survey');
    const ordinary = await post('River watch');
    const archived = rowMatrix ? await post('Archived field report') : null;
    if (archived) await act(archived.message_id, 'stack.aside', { through: archived.seq, clear_new: true });
    for (const [dossier, seq] of [[title, title.seq], [badge, reply.seq], [stale, stale.seq], [refused, refused.seq], [lostRead, lostRead.seq]]) {
      await act(dossier.message_id, 'message.star', { starred: true });
      await act(dossier.message_id, 'stack.aside', { through: seq, clear_new: true });
    }
    await control({ method: 'mark', message_ids: [reply.message_id], marked: true, operation_id: `${topic_id}-unread` });
    const projection = () => control({ method: 'agent_view', actor, name: 'topic_open_dossiers', args: { topic_id } });
    const isKept = async docket => (await projection()).items.find(row => row.root_id === docket.message_id)?.kept === true;
    assert.equal(await isKept(title), true);
    const popup = page.locator('#open-dossiers-popup');
    const pane = page.locator('#things');
    const rowFor = (surface, dossier) => surface.locator(`button[data-open-dossier="${dossier.message_id}"]`);
    const section = dossier => page.locator(`#messages .reply-stack[data-stack="${dossier.message_id}"]`);
    const toast = page.locator('.kept-dossier-toast');
    const returned = toast.getByRole('status').filter({ hasText: 'Brought back “Creek crossing”' });
    const showPopup = () => press(page.locator('#open-dossiers-count'));
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look === 'bookends' ? null : look);

    await showPopup();
    const firstRow = rowFor(popup, title);
    await firstRow.waitFor();
    assert.equal(await firstRow.locator('..').locator('[data-open-dossier-back]').count(), 0);
    if (rowMatrix) await firstRow.screenshot({ path: join(out, `${label}-closed-row.png`) });
    await press(firstRow);
    await returned.waitFor();
    await section(title).waitFor();
    assert.equal(await isKept(title), false);
    assert.equal(await section(title).evaluate(el => el.contains(document.activeElement)), true);
    assert.deepEqual(await page.evaluate(() => window.dossierFlights), phone ? [] : [300]);
    const openTotal = (await projection()).counts.open;
    await page.locator('.topic-dossier-count').filter({ hasText: `${openTotal} of ${openTotal} shown` }).waitFor();
    await page.screenshot({ path: join(out, `${label}-brought-back.png`), animations: 'disabled' });
    await page.keyboard.press('Meta+z');
    await section(title).waitFor({ state: 'hidden' });
    assert.equal(await isKept(title), true);
    assert.deepEqual(asides.slice(0, 2).map(request => request.args.through), [null, title.seq]);

    if (rowMatrix) {
      await showPopup();
      await firstRow.waitFor();
      if (phone) await firstRow.press('Enter');
      else {
        const box = await firstRow.boundingBox();
        const start = box.x + box.width * .75, y = box.y + box.height / 2;
        await page.mouse.move(start, y);
        await page.mouse.down();
        await page.mouse.move(start - 100, y, { steps: 8 });
        await page.mouse.up();
      }
      await returned.waitFor();
      await section(title).waitFor();
      assert.equal(await isKept(title), false);
      await page.keyboard.press('Meta+z');
      await section(title).waitFor({ state: 'hidden' });
      assert.equal(await isKept(title), true);

      await showPopup();
      await post('Undirected field notes for everyone.', { reply_to: title.message_id,
        reply_without_quote: 'An update for the topic.', read: false });
      await firstRow.locator('.open-dossier-mark[data-state=new]').waitFor();
      assert.equal(await isKept(title), true);
      await firstRow.screenshot({ path: join(out, `${label}-new-closed-row.png`) });
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      await post('Please check the crossing.', { reply_to: title.message_id, addressees: [actor], intent: 'tell',
        reply_without_quote: 'A follow-up for the reader.', read: false });
      await section(title).waitFor();
      assert.equal(await isKept(title), false);

      if (phone) await press(page.locator('#things-open'));
      const shelfRow = page.locator(`#archive-shelf .shelf-dossier[data-id="${archived.message_id}"]`);
      await shelfRow.waitFor();
      await post('General update on the field report.', { reply_to: archived.message_id,
        reply_without_quote: 'An update for the topic.', read: false });
      await shelfRow.locator('.shelf-new').filter({ hasText: '1 new' }).waitFor();
      assert.equal(await section(archived).isVisible(), false);
      await shelfRow.screenshot({ path: join(out, `${label}-archived-new.png`) });
      await post('Please check the archived report.', { reply_to: archived.message_id, addressees: [actor], intent: 'tell',
        reply_without_quote: 'A follow-up for the reader.', read: false });
      await section(archived).waitFor();
      await shelfRow.waitFor({ state: 'hidden' });

      assert.deepEqual(errors, []);
      await page.close();
      console.log(`${engine} ${label}: row return, Undo, and new marks and directed returns for closed and archived dossiers passed.`);
      continue;
    }

    if (phone) await press(page.locator('#things-open'));
    const unreadAction = pane.locator(`button[data-open-dossier-unread="${badge.message_id}"]`);
    await press(unreadAction);
    await page.waitForFunction(id => document.activeElement?.matches(`.message-card[data-id="${id}"]`), reply.message_id);
    assert.equal(await isKept(badge), false);
    assert.equal(asides.at(-1).target.message_id, badge.message_id);
    assert.equal(asides.at(-1).args.through, null);
    await page.screenshot({ path: join(out, `${label}-unread-landed.png`), animations: 'disabled' });
    await press(toast.getByRole('button', { name: 'Undo ⌘Z' }));
    await section(badge).waitFor({ state: 'hidden' });
    assert.equal(await isKept(badge), true);

    const waiting = Promise.withResolvers(), release = Promise.withResolvers();
    await page.route('**/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command.kind === 'stack.aside' && command.target.message_id === stale.message_id) {
        waiting.resolve();
        await release.promise;
      }
      if (command.kind === 'stack.aside' && command.target.message_id === refused.message_id) {
        // A second client moves it back and archives it again while this
        // request still carries its earlier aside revision.
        await act(refused.message_id, 'stack.aside', { through: null });
        await act(refused.message_id, 'stack.aside', { through: refused.seq, clear_new: true });
      }
      await route.continue();
    });
    await showPopup();
    await rowFor(popup, stale).press('Enter');
    await waiting.promise;
    await rowFor(popup, ordinary).focus();
    release.resolve();
    await toast.getByRole('status').filter({ hasText: 'Brought back “Weather log”' }).waitFor();
    assert.equal(await rowFor(popup, ordinary).evaluate(button => document.activeElement === button), true);
    assert.equal(await isKept(stale), false);
    await press(toast.getByRole('button', { name: 'Undo ⌘Z' }));

    const answer = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().target.message_id === refused.message_id);
    const refusedRow = rowFor(popup, refused);
    await refusedRow.press('Enter');
    assert.equal((await (await answer).json()).error.code, 'REVISION_CONFLICT');
    assert.equal(await isKept(refused), true);
    assert.equal(await refusedRow.evaluate(button => document.activeElement === button), true);
    assert.equal(await toast.count(), 0);

    const readFailed = Promise.withResolvers();
    let failPositions = false;
    await page.route('**/api/view', async route => {
      const read = route.request().postDataJSON();
      if (read.name !== 'stack_positions' || !failPositions) return route.continue();
      failPositions = false;
      await route.abort();
      readFailed.resolve();
    });
    await page.route('**/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command.kind !== 'stack.aside' || command.target.message_id !== lostRead.message_id ||
          command.args.through !== null) return route.fallback();
      const response = await route.fetch();
      assert.equal((await response.json()).status, 'committed');
      failPositions = true;
      await route.fulfill({ response });
    });
    await rowFor(popup, lostRead).press('Enter');
    await readFailed.promise;
    await toast.getByRole('status').filter({ hasText: 'Brought back “Meadow survey”' }).waitFor();
    assert.equal(await isKept(lostRead), false);
    await press(toast.getByRole('button', { name: 'Undo ⌘Z' }));
    await section(lostRead).waitFor({ state: 'hidden' });
    assert.equal(await isKept(lostRead), true);
    assert.deepEqual(asides.filter(request => request.target.message_id === lostRead.message_id)
      .map(request => request.args.through), [null, lostRead.seq]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`${engine} ${label}: return and Undo, exact unread, stale focus, refusal and Undo after a failed read passed.`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
