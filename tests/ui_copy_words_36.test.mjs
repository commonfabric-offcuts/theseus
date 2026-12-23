import assert from 'node:assert/strict';
import test from 'node:test';
import { clipboardWords, copyWordsChoice, hasClipboardWords, notebookClipboard } from '../web/copy-words.mjs';
import { copyDrawnPassage, copyPassageText, formatWords, literalWords } from '../web/message-format.mjs';
import { copySelectedText, MessageMenu } from '../web/message-menu.mjs';
import { Reader } from '../web/reader.mjs';
import { detailsLine } from '../web/card-details.mjs';
import { coverSheet, copyOfCover } from '../web/dossier-cover.mjs';
import { documentPort } from './fixtures/card_text_867.mjs';

test('copy text preserves authored Markdown, drops attachment lines, and leaves literal fenced text', () => {
  const doc = documentPort();
  const raw = '## Heading\n\n![Example](attachment:example)\n**Authored** [words](https://example.org).\n\n```\n![literal](attachment:literal)\n```';
  const result = clipboardWords(raw, doc);
  assert.equal(result.plain, raw.replace('![Example](attachment:example)\n', ''));
  assert.equal(hasClipboardWords('![Only image](attachment:the-image)'), false);
  assert.equal(hasClipboardWords('[A link](https://example.org)'), true);
});

test('passage copy removes parsed quote prefixes at the original selection boundaries', () => {
  const quote = '  > The first line.\r\n> > The nested line.\r\n>\r\n>Last quoted line.';
  const body = 'Before.\r\n\r\n' + quote + '\r\n\r\nAfter a > b.';
  const start = body.indexOf(quote);
  const end = body.length;
  assert.equal(copyPassageText(body, start, end),
    'The first line.\r\nThe nested line.\r\n\r\nLast quoted line.\r\n\r\nAfter a > b.');
  assert.equal(copyPassageText(body, body.indexOf('nested'), body.indexOf('After')), 'nested line.\r\n\r\nLast quoted line.\r\n\r\n');
  assert.equal(copyPassageText(body, body.lastIndexOf('>'), end), '> b.');
});

test('passage copy keeps comparison signs and the payload of fenced code', () => {
  const body = 'a > b and `> literal`.\n\n| Input | Result |\n| --- | --- |\n| > 2 | a > b |\n\n' +
    '```text\n> keep this\n```\n\n> ```text\n> > keep this too\n> ```';
  const start = body.indexOf('> keep this');
  assert.equal(copyPassageText(body, start, start + '> keep this'.length), '> keep this');
  const nestedFence = body.lastIndexOf('> ```text');
  assert.equal(copyPassageText(body, 0, body.length),
    body.slice(0, nestedFence) + '```text\n> keep this too\n```');
});

test('passage copy omits a hidden legacy reason heading and keeps an authored heading', () => {
  const heading = 'Reply without a quote:\n\n';
  const body = heading + '> A legacy reason.\n\nOrdinary prose.';
  assert.equal(copyPassageText(body, 0, body.length, { agentReply: true }), 'A legacy reason.\n\nOrdinary prose.');
  assert.equal(copyPassageText(body, 0, body.length), heading + 'A legacy reason.\n\nOrdinary prose.');
});

test('Notebook passage copy omits hidden card details using the same source offsets', () => {
  const details = detailsLine({ id: 'c-' + '0'.repeat(32), aliases: [], color: null });
  const body = '> Keep these words.\n\n' + details + '\n\nNext paragraph.';
  assert.equal(copyPassageText(body, 0, body.length, { notebook: true }), 'Keep these words.\n\nNext paragraph.');
});

test('drawing metadata preserves a visible legacy-looking opening and literal words', () => {
  const doc = documentPort();
  const host = doc.createElement('p');
  host.ownerDocument = doc;
  const heading = 'Reply without a quote:\n\n';
  const body = heading + '> A quoted passage.';
  formatWords(host, body, { agentReply: true, replyBasis: { excerpt: 'A quoted passage.', reason: 'Earlier reason.' } });
  assert.equal(copyDrawnPassage(host, 0, body.length), heading + 'A quoted passage.');
  formatWords(host, body, { agentReply: true });
  assert.equal(copyDrawnPassage(host, 0, body.length), 'A quoted passage.');
  literalWords(host, '> Literal text.', 1);
  assert.equal(copyDrawnPassage(host, 0, 15), '> Literal text.');
});

test('marker-only selections consume Copy and preserve the previous clipboard contents', () => {
  assert.equal(copyPassageText('> ', 0, 2), '');
  const event = { preventDefault() { this.defaultPrevented = true; },
    clipboardData: { setData: () => assert.fail('empty selection must leave the clipboard alone') } };
  assert.equal(copySelectedText(event, ''), true);
  assert.equal(event.defaultPrevented, true);

  const lit = { isConnected: true, dataset: { id: 'sample' } };
  const menu = {
    mac: true, lit, host: { closest: () => null },
    doc: { querySelector: () => null, getSelection: () => ({ isCollapsed: true }) },
    item: () => ({ id: 'sample' }), passages: { copied: () => '' },
    copy: () => assert.fail('empty lit passage must not fall through to whole-message copy'),
  };
  const keyboard = { key: 'c', metaKey: true, preventDefault() { this.defaultPrevented = true; } };
  assert.equal(MessageMenu.prototype.copies.call(menu, keyboard), true);
  assert.equal(keyboard.defaultPrevented, true);
});

test('a Notebook marker-only fragment contributes no whitespace across card details', () => {
  const details = detailsLine({ id: 'c-' + '1'.repeat(32), aliases: [], color: null });
  const body = '>\n' + details + '\nNext paragraph.';
  assert.equal(copyPassageText(body, 0, body.length, { notebook: true }), 'Next paragraph.');
});

test('the inline Reader copies the actual card drawing after its source has changed', () => {
  const card = {};
  const reader = { card, source: { body: 'Newer revision with unrelated words.' }, callbacks: {
    cardCopySelection(entry) {
      assert.equal(entry, card);
      return 'Older card words.';
    },
  } };
  assert.equal(Reader.prototype.copiedPassage.call(reader), 'Older card words.');
  assert.equal(Reader.prototype.copiedPassage.call({ source: null }), null);
});

test('copy selected Notebook cards keeps source headings in page order', () => {
  const doc = documentPort();
  const body = '## One\n\nText in one.\n\n### Two\n\nText in two.\n\n## Three\n\nText in three.';
  assert.equal(notebookClipboard(body, 'cards', new Set([2, 0]), doc).plain, '## One\n\nText in one.\n\n## Three\n\nText in three.');
  assert.equal(notebookClipboard(body, 'cards', new Set([1]), doc).plain, '### Two\n\nText in two.');
});

test('copy writes both types once, falls back to plain, and says when both fail', async () => {
  const writes = [];
  let richRefused = false, plainRefused = false;
  class ClipboardItem { constructor(blobs) { this.blobs = blobs; } }
  const clipboard = {
    async write(items) {
      assert.equal(items.length, 1);
      const rich = await Promise.all(Object.entries(items[0].blobs).map(async ([type, blob]) => [type, await (await blob).text()]));
      if (richRefused) throw Error('rich clipboard denied');
      writes.push(rich);
    },
    async writeText(plain) {
      if (plainRefused) throw Error('plain clipboard denied');
      writes.push(plain);
    },
  };
  const doc = documentPort();
  doc.defaultView = { ClipboardItem, navigator: { platform: 'MacIntel', clipboard } };
  const contents = () => ({ plain: 'words', html: '<b>words</b>' });
  const choose = copyWordsChoice({ doc, contents });
  assert.equal(choose.label, 'Copy text');
  await choose.act();
  richRefused = true;
  await choose.act();
  plainRefused = true;
  await choose.act();
  assert.deepEqual(writes, [[['text/plain', 'words'], ['text/html', '<b>words</b>']], 'words']);
  assert.deepEqual(doc.body.querySelectorAll('.copy-toast').map(row => [row.children[0].textContent, row.dataset.tone]),
    [['Text copied', 'done'], ['Text copied', 'done'], ['Could not copy', 'trouble']]);
});

test('copy selected text writes both flavors and keeps exact plain text on fallback', async () => {
  const writes = [];
  let refused = false;
  class ClipboardItem { constructor(blobs) { this.blobs = blobs; } }
  const clipboard = {
    async write([item]) {
      if (refused) throw Error('rich clipboard denied');
      const [plain, html] = await Promise.all(Object.values(item.blobs));
      writes.push([await plain.text(), await html.text()]);
    },
    writeText(text) { writes.push(text); },
  };
  const doc = documentPort();
  doc.defaultView = { ClipboardItem, navigator: { platform: 'MacIntel', clipboard } };
  const selection = { plain: 'exact\n  selected words', html: '<pre><code>exact\n  selected words</code></pre>' };
  const choice = copyWordsChoice({ doc, selection });
  assert.equal(choice.label, 'Copy selected text');
  assert.equal(choice.keys, '⌘C');
  await choice.act();
  refused = true;
  await choice.act();
  const whitespace = copyWordsChoice({ doc, selection: { plain: '  ', html: '  ' } });
  await whitespace.act();
  assert.deepEqual(writes, [[selection.plain, selection.html], selection.plain, '  ']);
  assert.deepEqual(doc.body.querySelectorAll('.copy-toast').map(row => row.children[0].textContent),
    ['Selection copied', 'Selection copied', 'Selection copied']);
});

test('copy cannot write a whole source that arrives after its opening changes', async () => {
  let advance, current = true;
  const body = new Promise(resolve => { advance = resolve; });
  let written = false;
  const doc = documentPort();
  doc.defaultView = { navigator: { platform: '', clipboard: { writeText() { written = true; } } } };
  const choice = copyWordsChoice({ doc, contents: () => body, current: () => current });
  const attempt = choice.act();
  current = false;
  advance({ plain: 'stale words', html: '<p>stale words</p>' });
  await attempt;
  assert.equal(written, false);
  assert.equal(doc.body.querySelector('.copy-toast'), null);
});

test('retaining a repainted cover takes the newest copy words', () => {
  const doc = documentPort(), ctx = { viewer: 'reader', topicId: 'fixture-topic', rootId: 'fixture-root', nameOf: id => id };
  const first = coverSheet(doc, { stands: 'Original cover.', waiting: [] }, ctx);
  assert.equal(copyOfCover(first)(), 'Original cover.');
  const repainted = coverSheet(doc, { stands: 'Refreshed cover.', waiting: [] }, ctx, first);
  assert.equal(repainted, first);
  assert.equal(copyOfCover(first)(), 'Refreshed cover.');
});
