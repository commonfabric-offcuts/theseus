import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const chrome = process.env.AIM_CHROME_FOR_TESTING;
const [output] = process.argv.slice(2);
assert.ok(output && chrome);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const words = 'Listen from the hill.\n\nhttps://www.bbc.com/news';
const initial = { family: 'broadsheet', face: 'playfair-display', crop: 'whole', loudness: 1, seed: 49,
  palette: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' } };
const sidebarReads = new Set(['workspaces', 'workspace_topics', 'sidebar', 'outline', 'workspace', 'workspace_counts',
  'topic_neighbors', 'outcome_readings', 'workspace_star_pages', 'topic_files']);

try {
  const { origin } = await control({ method: 'ready' });
  let readerOrigin;
  for (const [width, engine] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390, topic = 'redesign822-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Redesign fixture' }] });
    const reader = await control({ method: 'emoji_reactor', topic_id: topic, register: !phone });
    const posted = await control({ method: 'agent_message', sender: 'person', operation_id: topic + '-designed',
      topic_id: topic, whole_topic: true, body: words, post_args: {
        addressees: [reader], intent: 'ask', design: initial,
      } });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
    const id = posted.result.message_id;
    readerOrigin ??= (await control({ method: 'second_reader', actor_id: reader, workspace_id: 'w1' })).origin;
    const firstForYou = await control({ method: 'second_reader_for_you', read_topic: topic });
    assert.ok(firstForYou.items.some(row => row.root_id === id), 'the persisted Ask is already in For you');
    const browser = await engine.launch({ timeout: 25000, ...(phone ? {} : { executablePath: chrome }) });
    try {
      const authorContext = await browser.newContext({ viewport: { width, height: 880 }, isMobile: phone, hasTouch: phone });
      const authorPage = await authorContext.newPage();
      const readerPage = await browser.newPage({ viewport: { width, height: 880 }, isMobile: phone, hasTouch: phone });
      const faults = [];
      for (const page of [authorPage, readerPage]) {
        page.setDefaultTimeout(9000);
        page.on('pageerror', error => faults.push(error.message));
      }
      const reads = [], observedChanges = [], commands = [];
      const designCommand = request => request.url().endsWith('/api/command') &&
        request.postDataJSON()?.kind === 'message.design';
      authorPage.on('request', request => {
        if (designCommand(request)) commands.push(request.postDataJSON());
      });
      readerPage.on('request', request => {
        if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON());
      });
      readerPage.on('response', async response => {
        const query = response.url().endsWith('/api/view') && response.request().postDataJSON();
        if (query?.name !== 'changes') return;
        try {
          const answer = await response.json();
          observedChanges.push({ scope: query.args.scope.kind, after: query.args.cursor?.after_seq,
            status: response.status(), error: answer.error?.code, kinds: answer.items?.map(item => item.resource_kind) });
        } catch {}
      });
      const outlineReady = readerPage.waitForResponse(response => response.url().endsWith('/api/view') &&
        response.request().postDataJSON()?.name === 'workspace_topics');
      await Promise.all([authorPage.goto(origin + '/?topic=' + topic), readerPage.goto(readerOrigin + '/?topic=' + topic)]);
      await Promise.all([authorPage, readerPage].map(page => page.locator('body[data-ready=true]').waitFor()));
      await (await outlineReady).finished();
      const card = page => page.locator(`#messages .message-card[data-id="${id}"]`);
      const design = page => card(page).locator('.designed-card');
      await design(authorPage).waitFor();
      await design(readerPage).waitFor();
      assert.equal(await design(readerPage).getAttribute('data-family'), initial.family);
      await card(readerPage).evaluate(element => { window.originalDesignedCard = element; });
      const press = locator => phone ? locator.tap() : locator.click();
      const openMenu = async (page = authorPage) => {
        const message = card(page);
        if (phone) await message.click({ button: 'right' });
        else {
          await message.hover({ position: { x: 24, y: 18 } });
          await page.getByRole('button', { name: 'More for this message', exact: true }).click();
        }
      };
      const openPicker = async page => {
        await openMenu(page);
        await press(page.getByRole('menuitem', { name: 'Redesign…', exact: true }));
        return page.getByRole('dialog', { name: 'Redesign this card' });
      };
      const choose = async (picker, ...exclude) => {
        const layouts = exclude.map(family => `[data-family="${family}"]`).join(', ');
        const choice = picker.locator('.design-picker-option').filter({ hasNot: picker.page().locator(layouts) }).first();
        const family = await choice.locator('.designed-card').getAttribute('data-family');
        await press(choice.getByRole('button'));
        return family;
      };
      const write = async (action, revision, family, loseReply = false) => {
        let intercepted;
        const dropReply = async route => {
          if (!designCommand(route.request())) return route.continue();
          const response = await route.fetch();
          const receipt = await response.json();
          const command = route.request().postDataJSON();
          await route.abort();
          intercepted({ command, receipt });
        };
        const outcome = loseReply ? new Promise((resolve, reject) => {
          intercepted = resolve;
          AbortSignal.timeout(9000).addEventListener('abort', () => reject(Error('The removal was never recorded.')), { once: true });
        }) :
          authorPage.waitForResponse(response => designCommand(response.request())).then(async response => ({
            command: response.request().postDataJSON(), receipt: await response.json(),
          }));
        if (loseReply) await authorPage.route('**/api/command', dropReply);
        const readStart = reads.length;
        await press(action);
        const { command: request, receipt } = await outcome;
        if (loseReply) await authorPage.unroute('**/api/command', dropReply);
        assert.equal(request.expected.design_revision, revision);
        assert.equal(request.target.message_id, id);
        assert.equal(request.args.design?.family ?? null, family);
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        assert.equal(receipt.result.design_revision, revision + 1);
        if (family) await design(readerPage).and(card(readerPage).locator(`[data-family="${family}"]`)).waitFor();
        else await design(readerPage).waitFor({ state: 'detached' });
        assert.equal(await card(readerPage).evaluate(element => element === window.originalDesignedCard), true);
        const after = reads.slice(readStart);
        assert.ok(after.some(query => query.name === 'topic_messages' && query.args.message_ids?.includes(id)));
        assert.deepEqual(after.filter(query => sidebarReads.has(query.name)), [],
          JSON.stringify({ readsBefore: reads.slice(0, readStart).map(query => query.name), after, observedChanges }));
        assert.deepEqual(await control({ method: 'second_reader_for_you' }), firstForYou);
        return request.operation_id;
      };
      let savedFamily = initial.family, savedRevision = 1;
      if (!phone) {
        const stalePicker = await openPicker(authorPage);
        const staleFamily = await choose(stalePicker, savedFamily);
        const secondTab = await authorContext.newPage();
        secondTab.setDefaultTimeout(9000);
        try {
          await secondTab.goto(origin + '/?topic=' + topic);
          await design(secondTab).waitFor();
          const secondPicker = await openPicker(secondTab);
          savedFamily = await choose(secondPicker, savedFamily, staleFamily);
          const response = secondTab.waitForResponse(reply => designCommand(reply.request()));
          await press(secondPicker.getByRole('button', { name: 'Use design', exact: true }));
          const receipt = await (await response).json();
          assert.equal(receipt.status, 'committed');
          assert.equal(receipt.result.design_revision, ++savedRevision);
          const visibleFamily = page => design(page).and(card(page).locator(`[data-family="${savedFamily}"]`));
          await visibleFamily(authorPage).waitFor();
          await visibleFamily(readerPage).waitFor();
          const result = Promise.race([
            authorPage.waitForRequest(designCommand).then(() => 'sent a stale change'),
            stalePicker.getByText('The design changed. Open the card menu again.', { exact: true })
              .waitFor().then(() => 'kept the newer design'),
          ]);
          await press(stalePicker.getByRole('button', { name: 'Use design', exact: true }));
          assert.equal(await result, 'kept the newer design');
          assert.equal(commands.length, 0);
          await visibleFamily(readerPage).waitFor();
          await press(stalePicker.getByRole('button', { name: 'Cancel', exact: true }));
          await stalePicker.waitFor({ state: 'detached' });
        } finally { await secondTab.close(); }
      }
      const picker = await openPicker(authorPage);
      const choices = picker.locator('.design-picker-option');
      await choices.first().waitFor();
      assert.equal(await choices.count(), 6);
      assert.equal(await choices.locator('.designed-card > div').count(), 6);
      const geometry = await picker.evaluate(dialog => {
        const title = dialog.querySelector('h2').getBoundingClientRect();
        const choices = dialog.querySelector('.design-picker').getBoundingClientRect();
        const footer = dialog.querySelector('footer').getBoundingClientRect();
        const preview = dialog.querySelector('.design-picker-mobile').getBoundingClientRect();
        const primary = getComputedStyle(dialog.querySelector('footer .primary'));
        return { dark: getComputedStyle(dialog).backgroundColor === 'rgb(0, 0, 0)',
          accent: getComputedStyle(dialog.querySelector('input[type=range]')).accentColor,
          compact: choices.top - title.bottom < 16, footerHeight: footer.height,
          previewAbove: preview.bottom <= choices.top, footerUnderOptions: footer.top >= choices.bottom,
          footerInsideOptions: Math.abs(footer.right - choices.right) < 2,
          primaryInk: primary.color, primaryGround: primary.backgroundColor };
      });
      assert.equal(geometry.dark, true);
      assert.equal(geometry.accent, 'rgb(95, 174, 150)');
      assert.ok(geometry.footerHeight <= 48 && geometry.footerInsideOptions && geometry.footerUnderOptions);
      assert.equal(geometry.primaryInk, 'rgb(11, 32, 25)');
      assert.equal(geometry.primaryGround, 'rgb(95, 174, 150)');
      assert.equal(phone ? geometry.previewAbove : geometry.compact, true);
      const family = await choose(picker, savedFamily);
      await authorPage.screenshot({ path: join(output, 'redesign-' + width + '.png'), timeout: 7000 });
      const replace = await write(picker.getByRole('button', { name: 'Use design' }), savedRevision, family);
      await picker.waitFor({ state: 'detached' });
      await design(authorPage).and(card(authorPage).locator(`[data-family="${family}"]`)).waitFor();
      await openMenu();
      const remove = await write(authorPage.getByRole('menuitem', { name: 'Remove design', exact: true }), savedRevision + 1, null, !phone);
      assert.notEqual(remove, replace);
      await design(authorPage).waitFor({ state: 'detached' });
      if (!phone) {
        await openMenu();
        const recovery = authorPage.waitForResponse(response => {
          const query = response.url().endsWith('/api/view') && response.request().postDataJSON();
          return query?.name === 'operation' && query.args.operation_id === remove;
        });
        await press(authorPage.getByRole('menuitem', { name: 'Retry design change' }));
        const recovered = await (await recovery).json();
        assert.equal(recovered.operation_id, remove);
        assert.equal(recovered.result.design_revision, savedRevision + 2);
        assert.deepEqual(commands.map(command => command.operation_id), [replace, remove]);
      }
      const plain = card(readerPage).locator(':scope > .message-preview');
      assert.equal(await plain.evaluate(async node => (await import('/message-format.mjs')).drawnText(node)), words);
      assert.deepEqual(faults, []);
      console.log(JSON.stringify({ width, family, replaced: true, removed: true, sameCard: true, sidebarReads: 0,
        lostRemovalRecovered: !phone, stalePickerRefused: !phone }));
    } catch (error) {
      console.error({ width, error: error.message });
      for (const page of browser.contexts().flatMap(context => context.pages())) {
        console.error(await page.locator('#app-status').allTextContents());
        await page.screenshot({ path: join(output, `failure-${width}-${new URL(page.url()).port}.png`) });
      }
      throw error;
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
