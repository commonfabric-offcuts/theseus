import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, theme = 'light'] = process.argv.slice(2);
assert.ok(output && ['light', 'dark'].includes(theme), 'Supply an output directory and optionally light or dark.');
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = [];
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'window-fit-' + theme;
  const link = 'https://example.invalid/'.padEnd(200, 'r');
  const sha = '2c2498ce' + 'a'.repeat(32);
  const longWord = 'W'.repeat(300);
  const authorName = 'WideWriter'.padEnd(300, 'W');
  const shortAgent = 'fixture-reviewing-agent', shortName = 'Al';
  await control({ method: 'actor_name', actor_id: agent, name: authorName });
  await control({ method: 'actor_name', actor_id: shortAgent, name: shortName });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
  const commit = async args => {
    const receipt = await control({ topic_id: topic, sender: agent, ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (suffix, body, args = {}) => commit({
    method: 'agent_message', join: true, source: 'topic', operation_id: topic + suffix, body,
    divergence_reason: 'An independent pop-out test subject.', ...args,
  });
  const message = (await post('-message', `${longWord}\n\n${sha}\n\n${link}`)).message_id;
  const question = 'Could you check ' + link;
  const addCover = async (tag, sender) => {
    const root = (await post(`-${tag}-cover`, 'Workshop plan', { sender })).message_id;
    const cover = await commit({
      method: 'stack_act', kind: 'stack.cover', message_id: root, operation_id: `${topic}-${tag}-write-cover`,
      sender, args: { stands: `${longWord}\n\n${sha}` },
    });
    await post(`-${tag}-ask`, question, {
      sender, whole_topic: true, post_args: {
        reply_to: root, intent: 'ask', addressees: [actor], reply_without_quote: 'The link is the question.',
        ask_wait: { root_id: root, cover_revision: cover.cover_revision,
          questions: [{ actor_id: actor, text: question, options: ['Read it', 'Later'], default: 'Read it', reason: null }] },
      },
    });
    return root;
  };
  const longCover = await addCover('long', agent), shortCover = await addCover('short', shortAgent);

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME || process.env.AIM_CHROME_FOR_TESTING });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: theme, reducedMotion: 'reduce' });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const railWidth = (await page.locator('#things').boundingBox()).width;
  assert.ok(railWidth > 0 && railWidth < 400);

  const inspect = panel => panel.evaluate(window => {
    const body = window.querySelector('.message-window-body');
    const bounds = window.getBoundingClientRect();
    const scrollers = '.md-table-wrap, .md-pre, .team-agent-card .agent-output-grid';
    let widest = null;
    for (const element of window.querySelectorAll('*')) {
      if (!element.getClientRects().length || element.closest('.sr-only') ||
          element.parentElement?.closest(scrollers)) continue;
      const box = element.getBoundingClientRect();
      if (widest && box.right <= widest.right) continue;
      widest = { selector: element.localName + (element.classList[0] ? '.' + element.classList[0] : ''), right: box.right };
    }
    const link = body.querySelector('.cover-wait-link');
    const linkStyle = link && getComputedStyle(link);
    const author = window.querySelector('.cover-window-author');
    const authorStyle = author && getComputedStyle(author);
    let authorLines = 0;
    if (author) {
      const bounds = author.getBoundingClientRect();
      const text = author.ownerDocument.createRange();
      text.selectNodeContents(author);
      const visibleLines = [...text.getClientRects()].filter(line => {
        const center = (line.top + line.bottom) / 2;
        return center >= bounds.top && center <= bounds.bottom;
      });
      authorLines = new Set(visibleLines.map(line => line.top)).size;
    }
    return { width: bounds.width, right: bounds.right, widest,
      scrollWidth: body.scrollWidth, clientWidth: body.clientWidth,
      linkEllipsizes: linkStyle?.textOverflow === 'ellipsis' && linkStyle.whiteSpace === 'nowrap',
      authorText: author?.textContent, authorLines,
      authorTitle: author?.hasAttribute('title'),
      authorClamps: authorStyle?.webkitLineClamp === '2' && authorStyle.textOverflow === 'ellipsis' &&
        authorStyle.overflowY === 'hidden' &&
        author.scrollHeight > author.clientHeight,
      controlsFit: [...window.querySelectorAll('.message-window-close, .message-window-actions button, .cover-window-open')]
        .filter(control => control.getClientRects().length).every(control => {
          const box = control.getBoundingClientRect();
          return box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1 &&
            box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
        }) };
  });

  for (const [kind, id, button, author] of [
    ['message', message, 'Pop out message'],
    ['cover', longCover, 'Pop out cover', authorName],
    ['cover', shortCover, 'Pop out cover', shortName],
  ]) {
    const label = author === shortName ? 'short-cover' : kind;
    const source = kind === 'message' ? page.locator(`#messages .message-card[data-id="${id}"]`)
      : page.locator(`[data-cover-window-source="${id}"]`);
    await source.hover();
    const feedInk = kind === 'message' ? await source.evaluate(card => getComputedStyle(card).color) : null;
    const actionRow = kind === 'message' ? source.locator(':scope > .message-reactions') : source;
    await actionRow.getByRole('button', { name: button }).click();
    const panel = page.locator(`.message-window[data-window-${kind}="${id}"]`);
    await panel.waitFor();
    const windowInk = feedInk && await panel.locator('.message-card').evaluate(card => getComputedStyle(card).color);
    const header = await panel.locator('.message-window-header').boundingBox();
    await page.mouse.move(header.x + 54, header.y + 8);
    await page.mouse.down();
    await page.mouse.move(84, 20, { steps: 8 });
    await page.mouse.up();

    for (const target of [400, railWidth, 900]) {
      const before = await panel.boundingBox();
      if (Math.abs(before.width - target) > 1) {
        const handle = await panel.locator('.message-window-resize').boundingBox();
        await page.mouse.move(handle.x + 9, handle.y + 9);
        await page.mouse.down();
        await page.mouse.move(handle.x + 9 + target - before.width, handle.y + 9, { steps: 8 });
        await page.mouse.up();
      }
      const geometry = await inspect(panel);
      const authorAccessible = author ? (await panel.locator('.cover-window-author').ariaSnapshot()).includes(author) : null;
      const authorFits = author === authorName ? geometry.authorLines === 2 && geometry.authorClamps
        : geometry.authorLines === 1 && !geometry.authorClamps;
      const coverContentFits = kind !== 'cover' || geometry.linkEllipsizes && geometry.authorText === author &&
        authorAccessible && !geometry.authorTitle && authorFits && geometry.controlsFit;
      const passed = Math.abs(geometry.width - target) <= 1 && geometry.scrollWidth <= geometry.clientWidth &&
        (geometry.widest?.right ?? 0) <= geometry.right + 1 && coverContentFits && feedInk === windowInk;
      const measurement = { ...geometry, authorAccessible, feedInk, windowInk, passed };
      // The viewport reader takes one row per kind and width. A cover stays
      // incomplete until both author measurements have passed at that width.
      if (kind === 'message') rows.push({ kind, theme, target, ...measurement });
      else {
        let cover = rows.find(row => row.kind === kind && row.target === target);
        if (!cover) {
          cover = { kind, theme, target };
          rows.push(cover);
        }
        cover[author === shortName ? 'shortAuthor' : 'longAuthor'] = measurement;
        cover.passed = cover.longAuthor?.passed === true && cover.shortAuthor?.passed === true;
      }
      console.log(`${passed ? 'PASS' : 'FAIL'} ${label} ${target}px: ${JSON.stringify(geometry)}`);
      await panel.screenshot({ path: join(output, `${label}-${Math.round(target)}-${theme}.png`) });
    }
    await panel.getByRole('button', { name: /^(Close|Bring back) \(Esc\)$/ }).click();
  }
  assert.deepEqual(pageErrors, []);
  assert.equal(rows.length, 6, 'Each width needs one message and one cover result.');
  assert.ok(rows.every(row => row.passed), 'A pop-out window did not fit its long content.');
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(rows, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
