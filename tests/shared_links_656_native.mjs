import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], {
  cwd: process.env.AIM_656_FIXTURE_ROOT ?? process.cwd(),
});
const { control, exit, errors } = fixtureControl(fixture);
const commit = async args => {
  const receipt = await control(args);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = process.env.AIM_656_WEBKIT
    ? await playwright.webkit.launch()
    : await playwright.chromium.launch({ executablePath: process.env.AIM_CHROME });
  let widthRun = 0;
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const variant = width + '-' + colorScheme;
    if (!new RegExp(selected).test(variant)) continue;
    const topic = 't-' + (++widthRun).toString(16).padStart(32, '0');
    const pageId = 'n-' + widthRun.toString(16).padStart(32, '0');
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden shed plans' }] });
    const post = (suffix, body, args = {}) => commit({ method: 'agent_message', sender: agent,
      topic_id: topic, operation_id: variant + '-' + suffix, source: 'topic', body,
      divergence_reason: 'Each part of this isolated evidence has its own dossier.', ...args });
    const { message_id: root } = await post('root',
      '[Early watercolor](https://claude.ai/artifact/early-watercolor)', { join: true });
    await commit({ method: 'agent_page', operation_id: variant + '-page', topic_id: topic,
      item_id: pageId, title: 'Measured plans', body: 'Shed plans and measurements.' });
    const reply = (suffix, body, args = {}) => post(suffix, body, {
      reply_to: root, reply_without_quote: 'Contribute to this same set of plans.', ...args,
    });
    for (let i = 0; i < 51; i++) await reply('filler-' + i, 'Working note ' + i);
    const payloadURL = 'https://claude.ai/artifact/final-boards';
    const picture = await reply('payload', '[Sheet of elevations](' + payloadURL + ')', {
      attachments: [{ name: 'Elevation.png', png: [80, 60] }],
    });
    const edited = await reply('will-edit', 'A working note without a link.');
    await reply('page-link', '[Address words](/?topic=' + topic + '&page=' + pageId + ')');
    await reply('pr', '[Workshop fixes](https://github.com/fixture/workshop/pull/12)');
    await reply('preview', '[Preview of the long garden shed roof and window elevations on the hillside](' +
      'https://example.test/preview/garden)');
    const whispered = await reply('whisper', '[Private drawing](https://claude.ai/artifact/whisper-drawing)', {
      sender: 'person', addressees: [agent], whisper: true,
    });
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      operation_id: variant + '-cover', args: { nature: 'Build', stands: 'The measurements are ready.',
        payload: { text: 'Sheet of elevations', kind: 'preview', message_id: picture.message_id, link: payloadURL } } });
    const second = (await post('one', '[One sketch](https://claude.ai/artifact/just-one)')).message_id;
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: second,
      operation_id: variant + '-one-cover', args: { nature: 'Build', stands: 'One sketch for the extra window.',
        payload: { text: 'Measured plans', kind: 'page', message_id: second, link: origin + '/?topic=' + topic + '&page=' + pageId } } });
    await post('one-reply', 'The dimensions were checked.', { reply_to: second, reply_without_quote: 'Add a check for this sketch.' });

    const context = await browser.newContext({ viewport: { width, height: 920 }, colorScheme, hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      const pageErrors = [], linkReads = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === origin ? route.continue() : route.abort();
      });
      let release, reached;
      const arrived = new Promise(resolve => { reached = resolve; });
      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request?.name === 'topic_links') {
          linkReads.push(request.args);
          if (linkReads.length === 1) { reached(); await held; }
        }
        await route.continue();
      });
      await page.addInitScript(() => {
        const entry = window.fixtureTiming = {};
        const fetchOrig = window.fetch;
        window.fetch = async (...args) => {
          const response = await fetchOrig(...args);
          if (args[1]?.body && typeof args[1].body === 'string') {
            try {
              const request = JSON.parse(args[1].body);
              if (['topic_opening', 'topic_messages', 'topic_dossiers'].includes(request.name)) {
                entry.firstRead ??= performance.now();
              }
            } catch {}
          }
          return response;
        };
        new MutationObserver(() => {
          if (entry.card === undefined && document.querySelector('#messages [data-id]')?.getClientRects().length)
            entry.card = performance.now();
        }).observe(document, { childList: true, subtree: true, attributes: true });
      });
      await page.goto(origin + '/?topic=' + topic, { waitUntil: 'domcontentloaded' });
      const cover = id => page.locator('#messages .reply-stack[data-dossier="' + id + '"] > .dossier-cover');
      const main = cover(root), single = cover(second);
      await main.waitFor();
      assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
      console.log(variant, 'card visible');
      await Promise.race([arrived, page.waitForTimeout(9000).then(() => { throw Error('No shared link read followed the card'); })]);
      const timing = await page.evaluate(() => window.fixtureTiming);
      assert.ok(timing.firstRead !== undefined && timing.card - timing.firstRead < 300, JSON.stringify(timing));
      assert.equal(await main.locator('.cover-links').count(), 0, 'the card is available with the link read held');
      release();

      await main.getByText('Links · 5', { exact: true }).waitFor();
      await single.getByText('Links · 1', { exact: true }).waitFor();
      assert.deepEqual(await main.locator('.cover-link-row:visible .cover-delivery-title').allTextContents(),
        ['Private drawing', 'Preview of the long garden shed roof and window elevations on the hillside', 'Workshop fixes']);
      assert.equal(await main.getByText('Whisper', { exact: true }).count(), 1);
      assert.equal(await main.locator('.cover-link-row').filter({ hasText: 'Sheet of elevations' }).count(), 0);
      assert.equal(await single.getByRole('link', { name: 'Measured plans' }).getAttribute('target'), null);
      const thumbnail = main.locator('.cover-payload-image img:visible');
      await thumbnail.waitFor();
      const imageBox = await thumbnail.boundingBox();
      assert.ok(imageBox.width > (await main.boundingBox()).width * .75);
      assert.ok(imageBox.height <= page.viewportSize().height / 2);
      assert.equal(await thumbnail.evaluate(img => getComputedStyle(img).objectFit), 'contain');
      const tap = control => width === 390 ? control.tap() : control.click();
      // Keep this topic open for the shared read checks. Plain clicks and
      // taps use the image viewer, covered by cover_picture_1386_native.
      const image = context.waitForEvent('page');
      await thumbnail.click({ modifiers: ['Meta'] });
      await (await image).close();
      await main.screenshot({ path: join(output, variant + '-image-payload.png'), animations: 'disabled' });
      await single.screenshot({ path: join(output, variant + '-link-payload.png'), animations: 'disabled' });
      assert.equal(linkReads.length, 1, 'two covers and rail share one read');

      const expand = main.getByRole('button', { name: '+2 more' });
      await tap(expand);
      console.log(variant, 'cover disclosure expanded');
      await main.getByRole('link', { name: 'Measured plans' }).waitFor();
      assert.equal(await main.getByRole('link', { name: 'Measured plans' }).getAttribute('target'), null);
      await tap(main.getByRole('button', { name: 'Show fewer' }));
      const openRail = page.locator('#things-open');
      if (await openRail.isVisible() && await openRail.getAttribute('aria-expanded') !== 'true') await tap(openRail);
      const rail = page.locator('#things .things-sec[data-key=previews]');
      await rail.waitFor();
      if (!await rail.evaluate(node => node.open)) await tap(rail.locator('.things-disclosure'));
      await rail.locator('a.outcome-link[aria-label="Early watercolor"]').waitFor();
      console.log(variant, 'early indexed link in rail');
      const privateLink = rail.locator('a.outcome-link[aria-label="Private drawing"]');
      await privateLink.waitFor();
      assert.equal(await privateLink.getAttribute('data-outcome-link'), null);
      assert.equal(await privateLink.locator('..').locator('button, .link-favicon').count(), 0);
      assert.equal(await rail.locator('a.outcome-link[aria-label="Measured plans"]').getAttribute('target'), null);
      if (width === 390) await page.keyboard.press('Escape');

      const prior = await control({ method: 'agent_view', actor: agent, name: 'source',
        args: { source_ref: { kind: 'message', id: edited.message_id } } });
      assert.ok(prior.body.includes('A working note without a link.'));
      await commit({ method: 'agent_edit', sender: agent, operation_id: variant + '-edit',
        message_id: edited.message_id,
        body: prior.body.replace('A working note without a link.', '[Revised floor plan](https://claude.ai/artifact/revised-floor)') });
      await main.getByText('Links · 6', { exact: true }).waitFor();
      console.log(variant, 'old edited source refreshed');
      await reply('live', '[Newest door mockup](https://example.test/mockup/door)');
      await main.getByText('Links · 7', { exact: true }).waitFor();
      assert.equal(await main.locator('.cover-link-row:visible .cover-delivery-title').first().textContent(), 'Newest door mockup');
      assert.equal(await main.locator('.cover-link-row:visible').count(), 3);
      console.log(variant, 'new source refreshed');
      let openCover = main;
      if (width === 390) {
        const size = await main.locator('.cover-link-row:visible').first().boundingBox();
        assert.ok(size.height >= 44);
        await main.screenshot({ path: join(output, variant + '-live.png'), animations: 'disabled' });
      } else {
        await main.getByRole('button', { name: 'Pop out cover' }).click();
        const window = page.locator('.message-window[data-window-cover="' + root + '"]');
        openCover = window;
        await window.getByText('Links · 7', { exact: true }).waitFor();
        const handle = await window.locator('.message-window-resize').boundingBox();
        const dx = 288 - (await window.boundingBox()).width;
        await page.mouse.move(handle.x + 9, handle.y + 9);
        await page.mouse.down();
        await page.mouse.move(handle.x + 9 + dx, handle.y + 9, { steps: 6 });
        await page.mouse.up();
        assert.equal(Math.round((await window.boundingBox()).width), 288);
        const bounds = await window.locator('.cover-link-list').evaluate(list => {
          const title = list.firstElementChild.querySelector('.cover-delivery-link');
          const credit = list.firstElementChild.querySelector('.cover-src');
          return { overflow: list.scrollWidth > list.clientWidth + 1,
            below: credit.getBoundingClientRect().top > title.getBoundingClientRect().top };
        });
        assert.deepEqual(bounds, { overflow: false, below: true });
        await window.screenshot({ path: join(output, variant + '-window.png'), animations: 'disabled' });
      }
      if (width === 390) {
        await tap(openRail);
        await rail.waitFor();
      }
      const priorTopic = await control({ method: 'agent_view', actor, name: 'topic', args: { topic_id: topic } });
      for (const [offset, title] of ['Private framing plan', 'Private lighting plan'].entries()) {
        const privateAnswer = await post('agent-whisper-' + offset,
          '[' + title + '](https://claude.ai/artifact/private-plan-' + offset + ')', {
            reply_to: whispered.message_id, reply_without_quote: 'Answer the private drawing request.',
            addressees: [actor], whisper: true,
          });
        assert.equal(privateAnswer.topic.version, priorTopic.topic.version);
        const link = openCover.locator('.cover-link-row:visible').first();
        await link.getByRole('link', { name: title }).waitFor();
        assert.equal(await link.getByText('Whisper', { exact: true }).count(), 1);
        await rail.locator('a.outcome-link[aria-label="' + title + '"]').waitFor();
      }
      console.log(variant, 'both attachment-free whispers refreshed cover and rail at the same topic version');
      assert.deepEqual(pageErrors, []);
      console.log(variant, 'first card', Math.round(timing.card - timing.firstRead) + ' ms after first read, with links held');
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, variant + '-error.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) throw Error(errors());
}
