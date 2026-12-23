// A message shown by one line in the feed (item 447, web/message-preview.mjs): the author's own words, never a
// quoted line read as theirs and never cut at a colon. The native reading checks (tests/stack_native.mjs, "reading
// stacks a folded message's row shows its author's own words …") read the row on the real page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentTitle, dossierPreview, foldedMessagePreview, messagePreview, messagePreviewParts } from '../web/message-preview.mjs';
import { clock } from '../web/times.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { dossierPage } from '../web/notebook-dossiers.mjs';
import { dossierTitle } from '../web/outline-dossiers.mjs';

// Tony's reply that item 447 was raised on: a quoted line, a bare quote line, a blank line, then his own words.
const TONY = '> - Release 69, 1:06 AM: moving messages/dossiers below More...\n>\n\nbank this - not a request but lets discuss:\n\nWhat if a dossier put aside said why?';

test('wordless picture titles follow the reader’s calendar while their folds show the picture count', context => {
  const sent = new Date(2026, 11, 12, 7, 9).getTime();
  const now = context.mock.method(clock, 'now', () => new Date(2026, 11, 12, 23, 59).getTime());
  const picture = { id: 'image', name: 'map.png', content_type: 'image/png' };
  const item = { body: ' \n ', attachments: [picture],
    title_from: { author_id: 'tony', sender: 'Tony', sent_ms: sent, pictures: 1 } };
  assert.equal(dossierPreview(item), 'Tony, 7:09 AM');
  assert.equal(foldedMessagePreview(item), 'Picture');
  assert.equal(foldedMessagePreview({ ...item, attachments: [picture, picture, picture] }), '3 pictures');
  now.mock.mockImplementation(() => new Date(2026, 11, 13, 0, 1).getTime());
  assert.equal(attachmentTitle({ title_from: item.title_from }), 'Tony, Dec 12, 7:09 AM');
  assert.equal(dossierPreview({ ...item, body: 'Harbor map' }), 'Harbor map');
  assert.equal(dossierPreview({ ...item, removal: { kind: 'retracted' } }), '');
  assert.equal(dossierPreview({ body: '', attachments: [picture, { name: 'notes.txt', content_type: 'text/plain' }] }), 'notes.txt');
});

test('confirming the shown picture title in Rename preserves the automatic title', context => {
  const sent = new Date(2026, 11, 12, 7, 9).getTime();
  context.mock.method(clock, 'now', () => sent);
  const head = { id: 'root', body: '', title_from: { sender: 'Tony', sent_ms: sent, pictures: 1 } };
  const writes = [], focuses = [];
  const feed = {
    rootOf: () => ({ item: head }), actsOf: () => ({}), arrange: () => {},
    focusOn: id => focuses.push(id), act: (...args) => writes.push(args), remember: () => {}, say: () => {},
  };
  StackFeed.prototype.rename.call(feed, { id: 'root', head }, 'Tony, 7:09 AM');
  assert.deepEqual(writes, []);
  assert.deepEqual(focuses, ['root']);
  StackFeed.prototype.rename.call(feed, { id: 'root', head }, 'Harbor map');
  assert.deepEqual(writes, [['stack.name', head, { name: 'Harbor map' }]]);
});

test('Notebook and Outline show one reader-local title for the same picture dossier', async context => {
  const sent = new Date(2026, 11, 12, 7, 9).getTime();
  context.mock.method(clock, 'now', () => new Date(2026, 11, 13, 8, 0).getTime());
  const root = { id: 'root', topic_id: 't1', body: '', stack_position: { root_id: 'root' },
    title_from: { author_id: 'tony', sender: 'Tony Example', sent_ms: sent, pictures: 1 } };
  const notebook = await dossierPage(async () => ({ items: [root], next_cursor: null }), 't1');
  assert.equal(notebook.items[0].title, 'Tony Example, Dec 12, 7:09 AM');
  assert.equal(dossierTitle({ ...root, name: '' }), notebook.items[0].title);
  assert.equal(dossierTitle({ ...root, name: 'Given title' }), 'Given title');
});

test('a reply that begins with a quote shows the author\'s own words after it, colon and all, and nothing of the quote', () => {
  const line = messagePreview({ body: TONY, attachments: [] });
  assert.equal(line, 'bank this - not a request but lets discuss:');
  assert.doesNotMatch(line, /Release 69/);
});

test('a message that is only a quote shows the quoted words inside quote marks, so they read as a quote', () => {
  assert.equal(messagePreview({ body: '> - Release 69, 1:06 AM: moving messages/dossiers below More...\n>' }), '“Release 69, 1:06 AM: moving messages/dossiers below More...”');
  // Inside the quote the same rule reads it: the quoted author's own words before a quote they quoted.
  assert.equal(messagePreview({ body: '> > A quote in a quote\n>\n> and the words around it' }), '“and the words around it”');
  assert.equal(messagePreview({ body: '> > Only a quote in a quote' }), '“Only a quote in a quote”');
  // Own words anywhere after the quote win over it, so the marks never wrap the author's words.
  assert.equal(messagePreview({ body: '> quoted\n\nMine.' }), 'Mine.');
});

test('the author\'s first line is never cut at a colon, a full stop or a semicolon', () => {
  assert.equal(messagePreview({ body: 'Here is the plan: fold the shipped list by release. Then the rail; then the rest.\nSecond line.' }),
    'Here is the plan: fold the shipped list by release. Then the rail; then the rest.');
  assert.equal(messagePreview({ body: 'Reply two, to fold.\nIts second line.' }), 'Reply two, to fold.');
  // Addressing names are the author's words too.
  assert.equal(messagePreview({ body: '@fable, @warp: Fold the shipped list by release.' }), '@fable, @warp: Fold the shipped list by release.');
});

test('the marks that begin a line, a list\'s dash or number, a task\'s box or a heading\'s #s, and emphasis marks are not words', () => {
  assert.equal(messagePreview({ body: '- Make the rail one line shorter: then the rest\n- Second point' }), 'Make the rail one line shorter: then the rest');
  assert.equal(messagePreview({ body: '\n\n1. **Fold** the shipped list' }), 'Fold the shipped list');
  assert.equal(messagePreview({ body: '- [ ] A task to do' }), 'A task to do');
  assert.equal(messagePreview({ body: '## Plan for Friday ##\nThe words.' }), 'Plan for Friday');
  assert.equal(messagePreview({ body: '---\n\nAfter a rule.' }), 'After a rule.');
  assert.equal(messagePreview({ body: '```js\nconst a = 1;\n```' }), 'const a = 1;');
  // A dash inside the line is the author's.
  assert.equal(messagePreview({ body: 'bank this - not a request' }), 'bank this - not a request');
});

test('dossier and folded previews show a written link’s label and keep a bare URL literal', () => {
  const body = 'See [the _map_](https://example.test/_trails_/(west)).';
  for (const preview of [messagePreview, dossierPreview, foldedMessagePreview]) {
    assert.equal(preview({ body }), 'See the map.');
    assert.equal(preview({ body: '> ' + body }), '“See the map.”');
    assert.equal(preview({ body: 'See https://example.test/_trails_/west' }), 'See https://example.test/_trails_/west');
  }
  assert.deepEqual(messagePreviewParts({ body: '> ' + body }, { folded: true }),
    { text: '“See the map.', suffix: '”', partial: false,
      links: [{ href: 'https://example.test/_trails_/(west)', route: null, written: true, start: 5, end: 12 }] });
});

test('the preview limit applies to the label and the remaining visible words', () => {
  const destination = 'https://example.test/' + 'long-path/'.repeat(25);
  assert.equal(messagePreview({ body: 'See [the map](' + destination + ') after lunch.' }), 'See the map after lunch.');
  const words = 'Route ' + 'north '.repeat(40).trimEnd();
  const label = messagePreview({ body: '[' + words + '](' + destination + ')' });
  assert.equal(label, messagePreview({ body: words }));
  assert.ok(label.length <= 200 && label.endsWith('north…'));
});

test('link syntax inside a code example stays literal in the preview', () => {
  const syntax = '[the map](https://example.test/west)';
  assert.equal(messagePreview({ body: '`' + syntax + '`' }), syntax);
  assert.equal(messagePreview({ body: '```md\n' + syntax + '\n```' }), syntax);
});

test('preview formatting can close after the first line of a block', () => {
  assert.equal(messagePreview({ body: '**First line\nsecond line**' }), 'First line');
  assert.equal(messagePreview({ body: 'See [the harbor\nmap](https://example.test/harbor).' }), 'See the harbor');
  assert.equal(messagePreview({ body: 'Run `echo [a](https://example.test)\nnext`' }),
    'Run echo [a](https://example.test)');
  assert.deepEqual(messagePreviewParts({ body: 'See **the map', preview: true }, { folded: true }),
    { text: 'See **the map', suffix: '', partial: true, links: [] });
});

test('an empty message shows nothing, and one with only attachments says what is attached', () => {
  assert.equal(messagePreview({ body: '', attachments: [] }), '');
  assert.equal(messagePreview({ body: '  \n> \n', attachments: [] }), '');
  assert.equal(messagePreview({}), '');
  assert.equal(messagePreview({ body: '', attachments: [{ id: 'a1', name: 'cabin.png' }, { id: 'a2', name: 'map.pdf' }] }), 'Attached: cabin.png, map.pdf');
  assert.equal(messagePreview({ body: '', attachments: [{ id: 'a1' }] }), 'Attached: a file');
  // Words come before what is attached.
  assert.equal(messagePreview({ body: 'The photo.', attachments: [{ id: 'a1', name: 'cabin.png' }] }), 'The photo.');
});

test('a long line is left for the page\'s ellipsis, and only past 200 characters ends at a word, never longer than a stack\'s name may be', () => {
  const long = 'word '.repeat(30).trim();
  assert.equal(messagePreview({ body: long }), long, 'a line of 149 characters is whole');
  const longer = messagePreview({ body: 'word '.repeat(60) });
  assert.ok(longer.length <= 200 && longer.endsWith('word…'), longer);
  // Spaces fold to one, as a typed name's do, so a name saved unchanged is the same line.
  assert.equal(messagePreview({ body: 'Two\t spaces  here ' }), 'Two spaces here');
});

test('1025 reason replies preview their own words without the historical generated heading',()=>{
 const body='Reply without a quote:\n\n> Entire assignment.\n\nActual answer.';
 assert.equal(messagePreview({body,reply_basis:{reason:'Entire assignment.'},author_kind:'agent',reply_to:'parent'}),'Actual answer.');
 assert.equal(messagePreview({body,reply_basis:null,author_kind:'agent',reply_to:'parent'}),'Actual answer.');
 assert.equal(messagePreview({body,author_kind:'human'}),'Reply without a quote:');
});

test('a generated reply basis alone is never a preview, and authored quote words still are', () => {
  const reply = { author_kind: 'agent', reply_to: 'm-parent', reply_basis: { excerpt: 'The source message.' } };
  const basis = '> The source message.\n\n';
  assert.equal(messagePreview({ ...reply, body: '> The source', preview: true }), '');
  assert.equal(messagePreview({ ...reply, body: basis, attachments: [{ name: 'plan.pdf' }] }), 'Attached: plan.pdf');
  assert.equal(messagePreview({ ...reply, body: basis + '> The writer quotes another source.' }),
    '“The writer quotes another source.”');
});
