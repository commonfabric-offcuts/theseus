import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  const topic = 'settled-answer-646';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop coordination' }] });
  let serial = 0;
  async function post(body, postArgs = {}, sender = agent) {
    const result = await control({ method: 'agent_message', operation_id: '646-' + ++serial,
      topic_id: topic, whole_topic: true, sender, join: serial === 2, body, post_args: postArgs });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  }
  const root = await post('Plan the workshop.', {}, 'person');
  const addressed = await post('Check the workshop list.', { reply_to: root, exchange: 'Workshop updates',
    reply_without_quote: 'This follows the whole opening.' });
  await post('@a @b **Two updates** for the workshop.\nThe second line stays in the message.', {
    reply_to: addressed, reply_without_quote: 'This follows the earlier answer.\u2028This is still the reply reason.',
  });
  const signs = await post('The signs are ready.', { reply_to: root, exchange: 'Signs',
    reply_passage: { source: { kind: 'message', id: root, revision: 1 }, start: 0, end: 8 },
  });
  const earlier = await post('Use the earlier answer.', { reply_to: root, exchange: 'Tables',
    reply_without_quote: 'This answers the whole opening.' });
  const reasonOnly = await post('', { reply_to: earlier, reply_without_quote: 'This only names a reason.' });
  await post('', { reply_to: reasonOnly, reply_without_quote: 'This only gives context.' });
  const legacy = await post('The reply will follow.', { reply_to: root, exchange: 'Opening time',
    reply_without_quote: 'This answers the opening.' });
  const historical = await control({ method: 'agent_message', operation_id: '646-legacy', topic_id: topic,
    sender: agent, reply_to: legacy, reply_without_quote: 'A historical reply reason.', legacy_reason_1025: true,
    body: 'The workshop opens at ten.' });
  assert.equal(historical.status, 'committed', JSON.stringify(historical));
  const longLabel = 'An exchange with a longer heading';
  const longPreview = 'A long exchange preview '.repeat(8).padEnd(200, 'x');
  await post(longPreview, { reply_to: root, exchange: longLabel,
    reply_without_quote: 'This answers the opening.' });
  const destination = await post('Neighborhood signs', {}, 'person');
  await post('Use this dossier for the new signs.', { reply_to: destination, exchange: 'Next signs', continues: signs,
    reply_without_quote: 'This continues the workshop exchange.' });
  const expected = {
    'Workshop updates': 'Two updates for the workshop.',
    Signs: 'The signs are ready.',
    Tables: 'Use the earlier answer.',
    'Opening time': 'The workshop opens at ten.',
  };
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, look] of [[1280, 'bookends'], [390, 'bookends'], [1280, 'paper'], [390, 'paper']]) {
    const colorScheme = look === 'paper' ? 'light' : 'dark';
    const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme,
      hasTouch: width === 390, isMobile: width === 390, reducedMotion: 'reduce' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look === 'paper' ? 'paper' : '');
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(8_000);
      const dossier = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      for (const route of ['feed', 'direct']) {
        await page.goto(`${origin}/?topic=${topic}${route === 'direct' ? `&message=${root}&land=dossier` : ''}`);
        await page.locator('body[data-ready=true]').waitFor();
        if (route === 'feed' && await dossier.getAttribute('data-fold') !== 'open') {
          await dossier.locator('.stack-toggle').click();
        }
        const heading = dossier.locator('.stack-exchanges-heading');
        await heading.waitFor();
        const toggles = dossier.locator('.stack-exchange-toggle');
        // The feed may open the exchange containing the current unread anchor.
        for (const toggle of await toggles.all()) {
          if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
        }
        await heading.scrollIntoViewIfNeeded();
        const dossierSize = await dossier.locator('.stack-name').evaluate(node => parseFloat(getComputedStyle(node).fontSize));
        const summaries = await toggles.evaluateAll(toggles => toggles.map(toggle => {
          const preview = toggle.querySelector('.stack-exchange-preview');
          const label = toggle.querySelector('.stack-exchange-label');
          return {
            label: label.textContent,
            labelSize: parseFloat(getComputedStyle(label).fontSize),
            labelEllipsis: getComputedStyle(label).textOverflow === 'ellipsis',
            preview: preview.textContent.slice(preview.textContent.indexOf(': ') + 2),
            visible: !preview.hidden && Boolean(preview.getClientRects().length),
            oneLine: getComputedStyle(preview).whiteSpace === 'nowrap',
            ellipsis: getComputedStyle(preview).textOverflow === 'ellipsis',
            timeVisible: Boolean(toggle.querySelector('.stack-exchange-time').getClientRects().length),
          };
        }));
        const pageFits = await toggles.filter({ hasText: longLabel }).locator('.stack-exchange-label').evaluate(label => {
          const original = label.textContent;
          label.textContent = 'Wide exchange title '.repeat(10);
          const fits = label.scrollWidth > label.clientWidth && document.documentElement.scrollWidth <= innerWidth;
          label.textContent = original;
          return fits;
        });
        results.push({ width, look, route, dossierSize, summaries, pageFits });
        const continuation = dossier.locator('.stack-exchange[data-state="moved_on"] .stack-exchange-continues');
        await continuation.waitFor();
        const exchange = toggles.filter({ hasText: 'Workshop updates' });
        await exchange.click();
        assert.equal(await exchange.getAttribute('aria-expanded'), 'true');
        assert.equal(await exchange.locator('.stack-exchange-preview').isVisible(), false);
        const opened = dossier.locator('[data-dossier-exchange]:visible');
        assert.equal(await opened.first().evaluate(node => getComputedStyle(node).borderInlineStartWidth), '2px');
        const rootEdge = await dossier.locator('.stack-head-card').evaluate(node => node.getBoundingClientRect().right);
        const replyEdges = await opened.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().right));
        assert.ok(replyEdges.every(edge => Math.abs(edge - rootEdge) < 1), `Exchange replies align with the root card at ${width}px`);
        await page.screenshot({ path: join(output, `${look}-${width}-${route}.png`) });
        assert.deepEqual(errors, []);
      }
    } finally { await context.close(); }
  }
  for (const { route, width, summaries, pageFits, dossierSize } of results) {
    const previews = Object.fromEntries(summaries.map(row => [row.label, row.preview]));
    assert.match(previews[longLabel], /^A long exchange preview .*…$/);
    delete previews[longLabel];
    assert.deepEqual(previews, expected, `${route} at ${width}px`);
    assert.ok(pageFits);
    assert.ok(summaries.every(row => row.labelSize < dossierSize && row.labelEllipsis));
    assert.ok(summaries.every(row => row.visible && row.oneLine && row.ellipsis && row.timeVisible === (width > 540)));
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
