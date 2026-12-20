import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [];
const results = {};
const topic = 'selected-quote-copy-1493';
const coverTopic = 'selected-cover-copy-1493';
const notebook = 'selected-notebook-copy-1493';
const layoutProse = 'Ordinary comparison a > b holds today. A second sentence.';
const single = 'A single quoted line with a compass 🧭.';
const multi = ['A quoted first line.', 'A quoted second line.'];
const nested = 'A nested line.';
const prose = 'Ordinary comparison a > b holds today.';
const code = ['> keep this literal', 'x > y'];
const fence = ['```text', ...code, '```'].join('\n');
const table = '| Rule | Value |\n| --- | --- |\n| Minimum | > 2 |';
const legacyWords = 'The legacy comparison stays visible.';
const body = [
  '> ' + single,
  multi.map(line => '> ' + line).join('\n'),
  '> > ' + nested,
  layoutProse,
  fence,
  table,
].join('\n\n');

async function pointerAt(words, text, shift = false) {
  await words.getByText(text, { exact: false }).first().scrollIntoViewIfNeeded();
  const point = await words.evaluate(async (host, text) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + 2);
      range.setEnd(node, at + 3);
      const box = range.getBoundingClientRect();
      if (box.width && box.height) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
    return null;
  }, text);
  assert.ok(point, 'No painted text for ' + text);
  const page = words.page();
  if (shift) await page.keyboard.down('Shift');
  try {
    await page.mouse.move(point.x - 4, point.y);
    await page.mouse.move(point.x, point.y);
  } finally {
    if (shift) await page.keyboard.up('Shift');
  }
}

async function copy(page) {
  const previous = await page.evaluate(() => window.copiedPassages.length);
  const mac = await page.evaluate(() => /Mac/i.test(navigator.userAgentData?.platform || navigator.platform));
  await page.keyboard.press(mac ? 'Meta+c' : 'Control+c');
  await page.waitForFunction(count => window.copiedPassages.length > count, previous);
  return page.evaluate(() => window.copiedPassages.at(-1));
}

async function dragSelection(page, words) {
  await page.evaluate(() => getSelection().removeAllRanges());
  const coordinates = await words.getByText(single, { exact: true }).evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    return { start: box.left + 1, end: box.right - 1, y: box.top + box.height / 2 };
  });
  await page.mouse.move(coordinates.start, coordinates.y);
  await page.mouse.down();
  await page.mouse.move(coordinates.end, coordinates.y, { steps: 16 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection().toString()), single);
}

async function copyFromMenu(page, isReader) {
  const previous = await page.evaluate(() => window.copiedPassages.length);
  await page.locator(isReader ? '#reader-menu' : '.message-bar [data-act=more]').click();
  const choice = page.locator('[data-menu-key="Copy text"]');
  assert.equal(await choice.getAttribute('data-menu-label'), 'Copy selected text');
  await choice.click();
  await page.waitForFunction(count => window.copiedPassages.length > count, previous);
  return page.evaluate(() => window.copiedPassages.at(-1));
}

async function returnQuote(page, words, kind, id, original) {
  await pointerAt(words, single);
  await page.waitForFunction(text => [...CSS.highlights.values()].some(highlight =>
    [...highlight].some(range => range.toString().trim() === text)), single);
  const matches = quote => quote.source.id === id && quote.excerpt.trimEnd() === '> ' + single;
  const response = page.waitForResponse(reply => {
    const request = reply.request();
    if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
    const command = request.postDataJSON();
    return command.kind === 'draft.save' && command.args.quotes?.some(matches);
  });
  await page.keyboard.press('Enter');
  const saved = await response;
  const quote = saved.request().postDataJSON().args.quotes.find(matches);
  assert.equal((await saved.json()).status, 'committed');
  assert.equal(quote.source.kind, kind);
  assert.ok(quote.source.revision > 0);
  assert.equal(quote.excerpt.trimEnd(), '> ' + single);
  const at = original.indexOf('> ' + single);
  const start = Array.from(original.slice(0, at)).length;
  const end = start + Array.from(quote.excerpt).length;
  assert.ok(at >= 0);
  assert.equal(Array.from(original).slice(start, end).join(''), quote.excerpt);
  if (quote.start !== undefined) assert.deepEqual([quote.start, quote.end], [start, end]);
  return { ...quote, sourceSpan: { start, end } };
}

try {
  const { origin, actor, agent, instance_id } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Selected quote copy sample' },
    { id: coverTopic, title: 'Selected cover copy sample' },
  ] });
  const post = async (key, topic_id, body, extra = {}) => {
    const result = await control({ method: 'agent_message', sender: agent, source: 'topic', topic_id,
      join: true, operation_id: '1493-' + key, addressees: [actor], body,
      divergence_reason: 'Independent selected quote copy fixture.', ...extra });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const legacyTopic = topic + '-legacy';
  await control({ method: 'navigation_topics', topics: [{ id: legacyTopic, title: 'Legacy reply copy sample' }] });
  const legacyRoot = await post('legacy-root', legacyTopic, 'Origin for an archived reply.');
  const legacyId = await post('legacy-reply', legacyTopic, 'An archived reply with a reason.', {
    reply_to: legacyRoot, legacy_reason_1025: true, reply_without_quote: legacyWords,
  });
  const legacySource = await control({ method: 'agent_view', actor, name: 'source',
    args: { source_ref: { kind: 'message', id: legacyId } } });
  assert.ok(legacySource.body.startsWith('Reply without a quote:\n\n> ' + legacyWords));
  const deckBody = '## Passages\n\n' + body;
  for (const engine of ['chromium', 'webkit']) {
    if (process.env.AIM_ENGINE && process.env.AIM_ENGINE !== engine) continue;
    // Separate sources keep the Reader from restoring writing a prior case
    // opened under the same source and revision.
    const feedId = await post('feed-' + engine, topic, body);
    const readerId = await post('reader-' + engine, topic, body);
    const designedId = await post('design-' + engine, topic, body, {
      design: { family: 'riso', face: 'archivo-black', palette: { ground: '#e66c44', ink: '#2b1513', accent: '#64261d' },
        crop: 'whole', loudness: 1, seed: 42 },
    });
    const coverRoot = await post('cover-root-' + engine, coverTopic, 'The subject of the cover copy sample.');
    await post('cover-reply-' + engine, coverTopic, 'A separate reply in this dossier.', {
      reply_to: coverRoot, reply_without_quote: 'The fresh dossier needs a second record.',
    });
    const cover = await control({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: coverRoot,
      operation_id: '1493-cover-' + engine, args: { nature: 'Check', stands: body } });
    assert.equal(cover.status, 'committed', JSON.stringify(cover.error));
    const pageId = notebook + '-' + engine;
    const created = await control({ method: 'agent_page', operation_id: '1493-notebook-' + engine, item_id: pageId,
      topic_id: 't1', title: 'Selected Notebook passages', body: deckBody });
    assert.equal(created.status, 'committed', JSON.stringify(created.error));

    const feed = '/?topic=' + topic;
    const coverStack = '#messages .reply-stack[data-stack="' + coverRoot + '"]';
    const scopes = [
      { name: 'feed', route: feed, host: '.message-card[data-id="' + feedId + '"] > .message-preview',
        kind: 'message', id: feedId, original: body },
      { name: 'reader', route: feed + '&message=' + readerId, host: '#reader[open] #source-body',
        kind: 'message', id: readerId, original: body },
      { name: 'design', route: feed + '&message=' + designedId,
        host: '#reader[open] #source-body .designed-card [data-designed-words]',
        kind: 'message', id: designedId, original: body },
      { name: 'cover', route: '/?topic=' + coverTopic, host: coverStack + ' .cover-stands',
        kind: 'cover', id: coverRoot, original: body },
      { name: 'notebook', route: '/?cards=' + pageId + '&view=cards',
        host: '.deck-card:not(.deck-writing) .deck-words', kind: 'memory', id: pageId, original: deckBody },
    ];
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const scope of [...scopes, { ...scopes[0], name: 'control-key' }]) {
        const label = engine + '-' + scope.name;
        if (process.env.AIM_CASE && process.env.AIM_CASE !== scope.name) continue;
        const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
        await context.addInitScript(({ instance, actor, controlKey, designed }) => {
          if (controlKey) {
            Object.defineProperty(navigator, 'userAgentData', { value: undefined });
            Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' });
          }
          if (!designed) localStorage.setItem(JSON.stringify(['aim-next', instance, actor, 'text-display', 'break-out-paragraphs']), 'on');
          window.copiedPassages = [];
          navigator.clipboard.writeText = async text => { window.copiedPassages.push(text); };
          navigator.clipboard.write = async ([item]) => {
            window.copiedPassages.push(await (await item.getType('text/plain')).text());
          };
          window.addEventListener('copy', event => {
            if (event.defaultPrevented) window.copiedPassages.push(event.clipboardData.getData('text/plain'));
          });
          localStorage.setItem(JSON.stringify(['aim-next', instance, 'reader-layout', 'mode']), 'wide');
        }, { instance: instance_id, actor, controlKey: scope.name === 'control-key', designed: scope.name === 'design' });
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        const actual = {}, result = results[label] = { clipboard: actual };
        try {
          await page.goto(origin + scope.route);
          await page.locator('body[data-ready=true]').waitFor();
          const words = page.locator(scope.host);
          if (scope.name === 'reader' || scope.name === 'design') {
            await words.getByText(single).waitFor();
            await page.locator('#source-body').focus();
          }
          if (scope.name === 'cover') {
            await page.locator(coverStack).getByText('Deep dive', { exact: true }).click();
            await words.getByText(single, { exact: true }).click();
          }
          await pointerAt(words, single);
          actual.single = await copy(page);
          await page.screenshot({ path: join(output, label + '-selected.png') });
          if (scope.name === 'control-key') {
            assert.equal(actual.single, single);
            console.log(label, 'Ctrl+C copied the selected words');
            continue;
          }
          if (scope.name === 'design') {
            await dragSelection(page, words);
            actual.drag = await copy(page);
            await page.evaluate(() => getSelection().removeAllRanges());
            result.returnQuote = await returnQuote(page, words, scope.kind, scope.id, scope.original);
            assert.deepEqual(actual, { single, drag: single });
            console.log(label, 'designed Reader clipboard and exact Return anchor passed');
            continue;
          }
          await pointerAt(words, multi[0]);
          actual.multi = await copy(page);
          await pointerAt(words, nested);
          actual.nested = await copy(page);
          // Covers already extend table rows with Shift. The other surfaces
          // also extend ordinary passages across a block boundary.
          await pointerAt(words, 'Ordinary comparison', scope.name !== 'cover');
          actual.next = await copy(page);
          await pointerAt(words, 'keep this literal');
          actual.code = await copy(page);
          await words.locator('.md-table tbody td').last().hover();
          actual.table = await copy(page);
          if (scope.name === 'feed' || scope.name === 'reader') {
            await pointerAt(words, single);
            await dragSelection(page, words);
            actual.drag = await copy(page);
            await dragSelection(page, words);
            actual.overflow = await copyFromMenu(page, scope.name === 'reader');
            await page.evaluate(() => getSelection().removeAllRanges());
            if (scope.name === 'reader') await words.focus();
          }
          result.returnQuote = await returnQuote(page, words, scope.kind, scope.id, scope.original);

          if (scope.name === 'feed' || scope.name === 'reader') {
            await page.goto(origin + '/?topic=' + legacyTopic + (scope.name === 'reader' ? '&message=' + legacyId : ''));
            const legacy = scope.name === 'reader' ? words : page.locator('.message-card[data-id="' + legacyId + '"] > .message-preview');
            if (scope.name === 'reader') await legacy.focus();
            await pointerAt(legacy, legacyWords);
            actual.legacy = await copy(page);
          }
          const expected = { single, multi: multi.join('\n'), nested,
            next: scope.name === 'cover' ? prose : nested + '\n\n' + prose,
            code: fence, table: 'Minimum\t> 2' };
          if (scope.name === 'feed' || scope.name === 'reader') Object.assign(expected, { drag: single, overflow: single, legacy: legacyWords });
          assert.deepEqual(actual, expected, 'Clipboard words should match the selected passages');
          console.log(label, 'clipboard and exact Return anchors passed');
        } catch (error) {
          result.error = error.message;
          failures.push(new Error(label, { cause: error }));
          console.error(label, error.message, JSON.stringify(actual));
          await page.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
if (failures.length) throw new AggregateError(failures, 'Selected quote copy checks failed');
