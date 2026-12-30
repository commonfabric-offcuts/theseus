// A message shown by one line in the feed (item 447, web/message-preview.mjs): the author's own words, never a
// quoted line read as theirs and never cut at a colon. The native reading checks (tests/stack_native.mjs, "reading
// stacks a folded message's row shows its author's own words …") read the row on the real page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentTitle, dossierPreview, foldedMessagePreview, messagePreview } from '../web/message-preview.mjs';
import { clock } from '../web/times.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { dossierPage } from '../web/notebook-dossiers.mjs';
import { dossierTitle } from '../web/outline-dossiers.mjs';

test('2091 withdrawing the opening changes dossier previews only for the asker', async () => {
  const root = { id: 'q', topic_id: 't', body: 'Is the track open?', author_id: 'me', intent: 'ask',
    withdrawal: { by: 'me' }, stack_position: { root_id: 'q' } };
  assert.equal(dossierPreview(root, { viewer: 'me' }), 'Dossier');
  assert.equal(dossierPreview(root, { viewer: 'you' }), root.body);
  assert.equal(dossierPreview({ ...root, withdrawal: null }, { viewer: 'me' }), root.body);
  assert.equal(messagePreview(root), root.body);
  assert.equal(dossierTitle({ body: root.body, own_withdrawn: true }), 'Dossier');
  assert.equal(dossierTitle({ body: root.body, own_withdrawn: true, name: 'Race day' }), 'Race day');
  assert.equal(dossierPreview({ ...root, body: '', attachment_name: 'route.pdf' }, { viewer: 'me' }), 'Dossier');
  const read = async () => ({ items: [root], next_cursor: null });
  assert.equal((await dossierPage(read, 't', null, undefined, 'me')).items[0].title, 'Dossier');
  assert.equal((await dossierPage(read, 't', null, undefined, 'you')).items[0].title, root.body);
});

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

test('1859 a generated card heading shares an address name without initiating a lookup or rewriting code', async t => {
  const { nameTopicsWith } = await import('../web/links.mjs');
  const previous = globalThis.location;
  globalThis.location = new URL('https://example.test/');
  t.after(() => { globalThis.location = previous; nameTopicsWith(() => null); });
  const id = 't-' + 'e'.repeat(32), address = location.origin + '/?topic=' + id;
  const item = { body: 'See ' + address + ' for details.' };
  let finish, heading;
  const pending = new Promise(resolve => { finish = resolve; });
  let title = pending;
  nameTopicsWith(() => assert.fail('the heading started a read'), key => key === id && title);
  const onNamed = () => { heading = dossierPreview(item, { card: true }); };
  assert.equal(dossierPreview(item, { card: true, onNamed }), 'See topic for details.');
  assert.equal(dossierPreview(item), item.body);
  assert.equal(dossierPreview({ body: '`' + address + '`' }, { card: true }), address);
  assert.equal(dossierPreview({ body: '[Pin](' + address + ')' }, { card: true }), '[Pin](' + address + ')');
  title = 'Garden';
  finish(title);
  await pending;
  assert.equal(heading, 'See Garden for details.');
  assert.equal(dossierPreview({ body: 'Ask ' + id }, { card: true }), 'Ask Garden');
});

test('1859 code and an authored target protect only their own spans in a generated heading', async t => {
  const { nameTopicsWith } = await import('../web/links.mjs');
  const previous = globalThis.location;
  globalThis.location = new URL('https://example.test/');
  t.after(() => { globalThis.location = previous; nameTopicsWith(() => null); });
  const id = 't-' + 'e'.repeat(32), address = location.origin + '/?topic=' + id;
  nameTopicsWith(() => assert.fail('a heading must not read'), key => key === id && 'A **garden**');
  const show = body => dossierPreview({ body }, { card: true });
  assert.equal(show('Use `git` then ' + address + ' for **details**.'), 'Use git then A **garden** for details.');
  assert.equal(show('[Pin](' + address + ') and ' + address), '[Pin](' + address + ') and A **garden**');
  assert.equal(show('`' + id + '` then ' + id), id + ' then A **garden**');
  assert.equal(show('`' + address + '\nmore` then ' + address), address);
  assert.equal(dossierPreview({ body: '`git` ' + address, preview: true }, { card: true }), 'git ' + address);
});
