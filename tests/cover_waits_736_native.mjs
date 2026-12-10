import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', filter = ''] = process.argv.slice(2);
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const width = engine === 'webkit' ? 390 : 1280;
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const previewText = 'The workshop route and handout are ready.';
const question = 'Which route should the workshop use on Friday?';
const longQuestion = 'Which notes should we include in the handout? ' +
  'Please account for new readers, alternative routes, and the changes since the team signed off. '.repeat(4) +
  'Include the final question for the reviewer.';
const permission = 'May I send the handout to the workshop?';
const written = 'What should we tell the field team?';
const report = [];
const commit = async args => {
  const receipt = await control(args);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const reviewer = 'aim-ux';
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const colorScheme of ['light', 'dark'].filter(theme => theme.includes(filter))) {
    const id = `${engine}-${width}-${colorScheme}`;
    const topic = 'cover-waits-' + colorScheme;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop cover', description: 'Dossier waits' }] });
    const post = (key, sender, body, more = {}) => commit({ method: 'agent_message', operation_id: topic + '-' + key,
      topic_id: topic, source: 'topic', sender, body, ...more });
    const { message_id: root } = await post('root', actor, 'Workshop handout', { divergence_reason: 'An isolated workshop fixture.' });
    const coverAct = (key, args) => commit({ method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-' + key,
      sender: agent, message_id: root, args });
    const read = () => control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
    const reply = { reply_to: root, reply_without_quote: 'The message concerns the workshop handout.' };
    const ask = async (key, sender, text, options, defaultOption, extra = {}) => {
      const { cover_revision: revision } = await read();
      return post(key, sender, text, { join: sender !== agent, whole_topic: true, post_args: {
        ...reply, intent: 'ask', addressees: [actor],
        ask_wait: { root_id: root, cover_revision: revision, questions: [{ actor_id: actor, text,
          options, default: defaultOption, reason: options.length ? null : 'The field team needs your words.' }] },
        ...extra,
      } });
    };
    await post('join', agent, 'I will prepare the handout.', { ...reply, join: true });
    await coverAct('first-cover', { stands: 'The handout is ready for review.', nature: 'Build', sections: {
      what: '| Slot | Work |\n| --- | --- |\n| Now | Review the handout |\n| Next | Send the packet |',
    } });
    const { message_id: first } = await ask('first-ask', 'aim-core', question, ['River path', 'Ridge path'], 'Ridge path');
    const { message_id: preview } = await post('preview', reviewer, previewText, { ...reply, join: true });
    await coverAct('preview-cover', { payload: {
      kind: 'preview', text: previewText, message_id: preview, link: 'https://example.test/workshop',
    } });
    await ask('long-ask', reviewer, longQuestion, ['Include the route', 'Include all notes'], 'Include the route');
    const { message_id: goAhead } = await ask('permission', 'warp', permission, [], null, { go_ahead: true });
    const { message_id: last } = await ask('written', 'fable', written, [], null);
    const seeded = await read();
    assert.equal(seeded.cover.waiting.length, 4, JSON.stringify(seeded.cover.waiting));
    assert.equal(seeded.cover.payload.message_id, preview);
    const context = await browser.newContext({ viewport: { width, height: 940 }, colorScheme,
      isMobile: width === 390, hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(8000);
      const press = locator => width === 390 ? locator.tap() : locator.click();
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const cover = page.locator(`#messages .reply-stack[data-stack="${root}"] > .dossier-cover`);
      const block = cover.locator('.cover-reader-waits');
      const rows = block.locator(':scope > .cover-reader-wait');
      const receipts = block.locator('.cover-wait-receipt');
      const title = block.locator('.cover-wait-block-title');
      await title.waitFor();
      assert.equal(await title.textContent(), 'Waits on you · 5');
      assert.equal(await block.locator('.cover-wait-block-order').textContent(), 'oldest first');
      assert.deepEqual(await rows.locator(':is(.cover-wait-question, .cover-payload-text)').allTextContents(),
        [question, previewText, longQuestion, permission, written]);
      const authors = await rows.locator('.cover-wait-author').allTextContents();
      assert.equal(new Set(authors).size, 4, authors.join(', '));
      assert.equal(authors[1], authors[2], 'the preview and long question keep the same author');
      assert.equal(await rows.locator('.cover-wait-byline time[data-ms]').count(), 5);
      assert.equal(await rows.locator('.cover-wait-byline').filter({ hasText: 'asks you to go ahead' }).count(), 1);
      assert.equal(await rows.locator('.cover-wait-byline').filter({ hasText: 'sent a preview to accept' }).count(), 1);
      const strip = cover.locator('.cover-slot-strip');
      assert.deepEqual(await strip.locator('.cover-slot-label').allTextContents(), ['Now', 'Next']);
      const metrics = await cover.evaluate(node => {
        const box = node.querySelector('.cover-reader-waits');
        const buttons = [...box.querySelectorAll('button.ask-choice-chip, button.cover-accept, button[data-answer]')];
        const strip = node.querySelector('.cover-slot-strip');
        const words = node.querySelectorAll('.cover-wait-question')[1];
        const row = words.closest('.cover-reader-wait');
        const author = row.querySelector('.cover-wait-author');
        return {
          blockFits: box.scrollWidth <= box.clientWidth + 1,
          wrap: words.getBoundingClientRect().height >= 3 * parseFloat(getComputedStyle(words).lineHeight),
          minButton: Math.min(...buttons.map(button => button.getBoundingClientRect().height)),
          stripFlow: getComputedStyle(strip).gridAutoFlow,
          rail: getComputedStyle(row).borderInlineStartWidth,
          tint: getComputedStyle(row).backgroundColor,
          authorTag: getComputedStyle(author).getPropertyValue('--agent-tag').trim(),
        };
      });
      assert.ok(metrics.blockFits && metrics.wrap, JSON.stringify(metrics));
      assert.ok(metrics.minButton >= (width === 390 ? 44 : 28), JSON.stringify(metrics));
      assert.equal(metrics.stripFlow, width === 390 ? 'row' : 'column');
      assert.equal(metrics.rail, '2px');
      const colors = await rows.locator('.cover-wait-author').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).getPropertyValue('--agent-tag').trim()));
      assert.equal(new Set(colors).size, 4, colors.join(', '));
      assert.ok(metrics.authorTag, 'the actual author supplies the active color');
      const firstRow = rows.filter({ hasText: question });
      const previewRow = rows.filter({ hasText: previewText });
      const choice = firstRow.getByRole('button', { name: /Ridge path.*default/ });
      assert.deepEqual(await firstRow.locator('button.ask-choice-chip').allTextContents(),
        ['Ridge path\u00a0· default', 'River path', 'Other…']);
      assert.equal(await firstRow.getByRole('button', { name: 'Close as stale', exact: true }).count(), 1);
      assert.equal(await previewRow.getByRole('link', { name: 'Reply instead' }).count(), 1);
      assert.equal(await previewRow.getByRole('link', { name: previewText }).getAttribute('href'), 'https://example.test/workshop');
      assert.equal(await block.getByRole('link', { name: 'Reply', exact: true }).count(), 1);
      if (width === 390) {
        const geometry = await previewRow.getByRole('link', { name: previewText }).evaluate(link => {
          const range = document.createRange();
          range.selectNodeContents(link.querySelector('.cover-payload-text'));
          const last = [...range.getClientRects()].at(-1);
          const arrow = link.querySelector('.cover-delivery-arrow').getBoundingClientRect();
          return { gap: arrow.left - last.right, baseline: Math.abs(last.bottom - arrow.bottom),
            height: link.getBoundingClientRect().height };
        });
        assert.ok(geometry.gap >= -1 && geometry.gap < 8 && geometry.baseline < 6 && geometry.height >= 44,
          JSON.stringify(geometry));
      }
      if (width === 1280) {
        await choice.focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'River path');
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Other…');
      }
      await choice.blur();
      await cover.screenshot({ path: join(output, id + '-waits.png') });
      if (width === 390) {
        await rows.filter({ hasText: written }).scrollIntoViewIfNeeded();
        await cover.screenshot({ path: join(output, id + '-waits-bottom.png') });
        await firstRow.scrollIntoViewIfNeeded();
      }

      // Hold browser reads while allowing Core to record the command. A
      // stale projection must never resurrect the row after its receipt.
      const withReadsHeld = async operation => {
        let release;
        const held = new Promise(resolve => { release = resolve; });
        const routePattern = '**/api/view';
        const handler = async route => {
          if (!['source', 'operation', 'reactions'].includes(route.request().postDataJSON()?.name)) await held;
          try { await route.continue(); }
          catch (error) {
            // App navigation can cancel a deferred view before release.
            if (!page.isClosed() && !error.message.includes('Route is already handled')) throw error;
          }
        };
        await page.route(routePattern, handler);
        try { return await operation(); }
        finally {
          release();
          await page.unroute(routePattern, handler);
        }
      };
      await withReadsHeld(async () => {
        await press(firstRow.getByRole('button', { name: 'River path', exact: true }));
        await receipts.getByText('✓ River path · You · just now', { exact: true }).waitFor();
        assert.equal(await title.textContent(), 'Waits on you · 5');
        const result = (await read()).answered_choices.find(wait => wait.ask_id === first);
        assert.equal(result.answer.option, 'River path');
        await cover.screenshot({ path: join(output, id + '-receipt.png') });
        await receipts.waitFor({ state: 'detached' });
        assert.equal(await firstRow.count(), 0);
        assert.equal(await title.textContent(), 'Waits on you · 4');
      });
      const decided = cover.locator('.cover-decided[open]');
      await decided.locator('.cover-decision-option').getByText('River path', { exact: true }).waitFor();
      assert.equal(await title.textContent(), 'Waits on you · 4');
      await cover.screenshot({ path: join(output, id + '-decided.png') });

      await press(rows.filter({ hasText: permission }).getByRole('button', { name: /Go ahead/ }));
      await receipts.getByText('✓ Go ahead · You · just now', { exact: true }).waitFor();
      await receipts.waitFor({ state: 'detached' });
      assert.ok(!(await read()).cover.waiting.some(wait => wait.ask_id === goAhead));
      await withReadsHeld(async () => {
        await press(previewRow.getByRole('button', { name: 'Accept', exact: true }));
        await receipts.getByText('✓ Accepted · You · just now', { exact: true }).waitFor();
        await receipts.waitFor({ state: 'detached' });
        assert.equal(await previewRow.count(), 0);
        assert.equal(await block.getByRole('button', { name: 'Accept', exact: true }).count(), 0);
        assert.equal(await title.textContent(), 'Waits on you · 2');
      });
      await cover.locator('.cover-payload-acceptance[data-state="done"]').waitFor();
      assert.ok((await read()).cover.payload.done);
      assert.equal(await title.textContent(), 'Waits on you · 2');
      assert.match(await rows.filter({ hasText: written }).getByRole('link', { name: 'Reply', exact: true }).getAttribute('href'),
        new RegExp('message=' + last));
      let shortPreviewHeight;
      if (width === 390) {
        const short = 'Field map';
        const { message_id: shortSource } = await post('short-source', reviewer, short, reply);
        await coverAct('short-preview', { payload: { kind: 'preview', text: short, message_id: shortSource,
          link: 'https://example.test/map' } });
        const link = block.getByRole('link', { name: short, exact: true });
        await link.waitFor();
        const geometry = await link.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node.querySelector('.cover-payload-text'));
          return { lines: new Set([...range.getClientRects()].map(rect => rect.top)).size,
            height: node.getBoundingClientRect().height };
        });
        assert.equal(geometry.lines, 1);
        assert.ok(geometry.height >= 44, JSON.stringify(geometry));
        shortPreviewHeight = geometry.height;
        await link.locator('..').screenshot({ path: join(output, id + '-short-preview.png') });
      }
      assert.deepEqual(pageErrors, []);
      report.push({ id, authors, metrics, shortPreviewHeight, recorded: [first, goAhead, preview] });
      await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
    } finally { await context.close(); }
  }
} finally {
  if (browser) await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
