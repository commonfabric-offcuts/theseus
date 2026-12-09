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
  await post('Two updates for the workshop.\nThe second line stays in the message.', {
    reply_to: addressed, reply_without_quote: 'This follows the earlier answer.\u2028This is still the reply reason.',
  });
  await post('The signs are ready.', { reply_to: root, exchange: 'Signs',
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
  const expected = {
    'Workshop updates': 'Two updates for the workshop.',
    Signs: 'The signs are ready.',
    Tables: 'Use the earlier answer.',
    'Opening time': 'The workshop opens at ten.',
  };
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'dark'], [390, 'light']]) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme,
      hasTouch: width === 390, isMobile: width === 390, reducedMotion: 'reduce' });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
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
        const summaries = await toggles.evaluateAll(toggles => toggles.map(toggle => {
          const preview = toggle.querySelector('.stack-exchange-preview');
          return {
            label: toggle.querySelector('.stack-exchange-label').textContent,
            preview: preview.textContent.slice(preview.textContent.indexOf(': ') + 2),
            visible: !preview.hidden && Boolean(preview.getClientRects().length),
            oneLine: getComputedStyle(preview).whiteSpace === 'nowrap',
            ellipsis: getComputedStyle(preview).textOverflow === 'ellipsis',
          };
        }));
        results.push({ width, colorScheme, route, summaries });
        await page.screenshot({ path: join(output, `${width}-${route}.png`) });
        assert.deepEqual(errors, []);
      }
    } finally { await context.close(); }
  }
  for (const { route, width, summaries } of results) {
    assert.deepEqual(Object.fromEntries(summaries.map(row => [row.label, row.preview])), expected, `${route} at ${width}px`);
    assert.ok(summaries.every(row => row.visible && row.oneLine && row.ellipsis));
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
