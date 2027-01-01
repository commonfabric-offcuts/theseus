// Exercise the real source formatter and media verification with a tiny local
// PNG. No external link or attachment URL should be visited by a message.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const picture = { name: 'dot.png', id: 'media-dot', content_type: 'image/png', size_bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'), width: 1, height: 1, inline: true };
export { bytes as dotBytes, picture as dotPicture };
const long = 'a'.repeat(180);
const address = 'https://example.org/plan/' + 'a'.repeat(450);
const text = [
  '[1. Source](' + address + ') and **two tasks**.', '',
  '- cable', '- switch', '', '| Label | Value |', '| --- | --- |', '| total | ' + long + ' |', '',
  '```text', '  ' + long, '```', '', '![Dot](attachment:media-dot)', '',
  '![Unavailable](attachment:missing)', '', '![External](https://example.org/missing.png)',
].join('\n');

export async function checkWords(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const reads = [], errors = [];
  const prefix = 'https://example.org/complete ';
  const cut = ' https://example.org/documents/part';
  const fence = '```txt\nA closed block\n```\n\n';
  const preview = fence + prefix + 'a'.repeat(1024 - fence.length - prefix.length - cut.length) + cut;
  const expanded = preview + '-two The end in **bold**.';
  let source, instance, second, expansions = 0;
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url().startsWith('https://example.org/')) errors.push('external request');
  });
  try {
    await page.addInitScript(() => {
      const release = URL.revokeObjectURL.bind(URL);
      window.released = [];
      URL.revokeObjectURL = url => { window.released.push(url); release(url); };
    });
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'source') {
        expansions++;
        assert.deepEqual(args, { kind: 'message', id: second.id });
        return route.fulfill({ json: {
          instance_id: instance, source_ref: args, topic_id: second.topic_id,
          revision: expansions === 1 ? second.revision + 1 : second.revision,
          body: expansions === 1 ? 'Wrong revision' : expanded,
        } });
      }
      if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      instance = json.instance_id;
      json.feed = expandPositions(json.feed);
      const sorted = [...json.feed.items].sort((a, b) => a.seq - b.seq);
      const [other, first] = sorted;
      Object.assign(other, { body: '[> Approval required](' + address + ') for Tuesday.\n\nLater words.', reply_to: null,
        stack_position: { ...other.stack_position, root_id: other.id, name: null } });
      first.reply_to = null;
      first.acts = { ...first.acts, folded: true, starred: false };
      first.stack_position = { ...first.stack_position, root_id: first.id, name: null };
      second = Object.assign(sorted[2], { body: preview, preview: true,
        reply_to: first.id, stack_position: first.stack_position });
      json.feed.items = [other, first, second];
      json.feed.dossiers = [{ root_id: other.id, message_cursor: null, reply_total: 0 },
        { root_id: first.id, message_cursor: null, reply_total: 1 }];
      json.feed.newest_seq = second.seq;
      source = first.id;
      Object.assign(first, { body: text, attachments: [picture, { ...picture, id: 'removed', removal: {} }] });
      await route.fulfill({ response, json });
    });
    await page.route(origin + '/api/media/read', route => {
      reads.push(route.request().postDataJSON());
      return route.fulfill({ body: bytes, contentType: 'image/png', headers: {
        'X-AIM-Media': JSON.stringify({ ...picture, instance_id: instance, media_id: picture.id }),
      } });
    });
    await page.goto(origin + '/clew/?topic=orchard');
    // Open the folded view before exercising controls inside
    // the rest of a message, including a clipped source preview.
    const open = async index => {
      const words = page.locator('#messages .message-words').nth(index);
      await words.waitFor();
      await words.evaluate(node => {
        if (node.closest('.message-card').dataset.foldLines) node.click();
      });
      return words;
    };
    const firstFold = page.locator('#messages .message-card').first().locator('.message-fold');
    await page.locator('#messages .message-words').first().waitFor();
    // Only the live dot counts, even with a removed and a missing picture.
    assert.match(await firstFold.getAttribute('data-label'), /, 1 picture$/);
    const body = await open(0);
    await body.locator('.message-picture img').waitFor();
    await body.locator('.message-picture img').evaluate(img => img.decode());
    assert.deepEqual(reads, [{ media_id: picture.id, source_ref: { kind: 'message', id: source } }]);
    assert.equal(await body.locator('.md-item').count(), 2);
    assert.equal(await body.locator('.md-table td').last().textContent(), long);
    assert.equal(await body.locator('.md-fence .fence-copy').count(), 1);
    assert.equal(await body.locator('a').first().getAttribute('href'), address);
    assert.match(await body.textContent(), /Unavailable · Picture unavailable/);
    assert.equal(await body.locator('img').count(), 1);
    assert.equal(await page.locator('#thread-title').innerText(), '1. Source and two tasks.');
    assert.equal(await page.locator('#threads a span').innerText(), '> Approval required for Tuesday.');
    assert.match(await body.locator('.md-pre').evaluate(el => getComputedStyle(el).fontFamily), /monospace/);
    const pictureUrl = await body.locator('img').getAttribute('src');
    assert.match(pictureUrl, /^blob:/);
    for (const width of [390, 1280, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const selector of ['.md-table-wrap', '.md-pre']) {
        assert(await body.locator(selector).evaluate(el => el.scrollWidth > el.clientWidth &&
          ['0px', 'normal'].includes(getComputedStyle(el).wordSpacing)));
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      const size = await body.locator('img').evaluate(img => img.getBoundingClientRect().width);
      assert.equal(size, 1, 'the one-pixel PNG must not stretch to fill the bubble');
      if (process.env.CLEW_PICTURES) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-words-' + width + '.png') });
    }
    const excerpt = await open(1);
    assert.equal(expansions, 0);
    const targets = () => excerpt.locator('a').evaluateAll(links => links.map(link => link.href));
    assert.equal(Buffer.byteLength(preview), 1024);
    assert.equal(await excerpt.getByRole('button', { name: 'Copy', exact: true }).count(), 1);
    assert.deepEqual(await targets(), [prefix.trim()]);
    assert((await excerpt.textContent()).includes(cut.trim()));
    await excerpt.getByRole('button', { name: 'Read more' }).click();
    await excerpt.getByText('Couldn’t load message. Try again').waitFor();
    assert.doesNotMatch(await excerpt.textContent(), /Wrong revision/);
    await excerpt.locator('.message-more').click();
    await excerpt.locator('strong').waitFor();
    assert.equal(await excerpt.locator('strong').innerText(), 'bold');
    assert.equal(await excerpt.locator('.message-more').count(), 0);
    assert.equal(expansions, 2);
    assert.deepEqual(await targets(), [prefix.trim(), cut.trim() + '-two']);
    await page.locator('#outline a[data-topic-id=trail]').click();
    await page.locator('#clew[data-topic=trail]').waitFor();
    assert(await page.evaluate(url => window.released.includes(url), pictureUrl));
    assert.deepEqual(errors, []);
    return { mediaReads: reads.length, retainedFormatting: true, staleRejected: true, released: true };
  } finally {
    await page.close();
  }
}
