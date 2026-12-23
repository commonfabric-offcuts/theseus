import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { configureCoverActions, coverPeekSpan, coverQuoteSource, coverSheet } from '../web/dossier-cover.mjs';
import { coverRowChoiceText } from '../web/cover-row-choices.mjs';
import { clock } from '../web/times.mjs';
import { formatNodes, parseBlocks, sourcePosition } from '../web/message-format.mjs';

const context={viewer:'viewer-1006',topicId:'topic-1006',rootId:'message-1006',nameOf:x=>x};
const cover={owner:'owner-1006',root_id:'message-1006',revision:1,waiting:[],stands:''};
const raw='Preface\n\n# Today\n\n- **Built** one\n- [Result](https://example.test/result)\n\n### Detail\n\nKeep `bytes`\n\n## Next\n\nNext words\n\n# Parked\n\nParked words';
function fixture(storage=new Map()) {
  const doc=miniDocument(),create=doc.createElement,createText=doc.createTextNode;
  doc.createElement=tag=>{const n=create(tag);n.style={setProperty(){}};
    Object.defineProperties(n,{childNodes:{get:()=>n.children},parentNode:{get:()=>n.parent},ownerDocument:{get:()=>doc}});return n;};
  doc.createTextNode=text=>{const n=createText(text);Object.defineProperty(n,'parentNode',{get:()=>n.parent});return n;};
  const host=doc.byId('host');doc.querySelectorAll=s=>host.querySelectorAll(s);
  doc.defaultView={crypto:webcrypto,localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},addEventListener(){}};
  const paint=(stands=raw,ctx=context,input={})=>{const sheet=coverSheet(doc,{...cover,stands,...input},ctx);host.append(sheet);return sheet;};
  return {doc,host,paint,storage};
}
const sections=sheet=>sheet.querySelector('.cover-stands')?.querySelectorAll('.cover-section') ?? [];
const deep = sheet => sheet.querySelector('.cover-deep-body');
function toggle(sheet, open) {
  if (deep(sheet).hidden === open) sheet.querySelector('.cover-deep-toggle').onclick({ stopPropagation() {} });
  assert.equal(deep(sheet).hidden, !open);
}
const tree=n=>({tag:n.tagName,cl:n.className,text:n.textContent,href:n.href??null,children:n.children.map(x=>typeof x==='string'?x:tree(x))});
const unwrap=n=>n.classList?.contains('cover-section') ? [n.children[0].children[0],...n.children[1].children.flatMap(unwrap)] : [n];

test('the outcome owner can use a cover as an example without double-submitting', () => {
  const requests = [];
  configureCoverActions({ useExample: (...args) => requests.push(args) });
  try {
    const { paint } = fixture(), owner = { ...context, viewer: cover.owner };
    assert.equal(paint(raw, context).querySelector('.cover-example-button'), null);
    assert.equal(paint(raw, { ...owner, readOnly: true }).querySelector('.cover-example-button'), null);
    const sheet = paint(raw, owner);
    const button = sheet.querySelector('.cover-example-button');
    const status = sheet.querySelector('.cover-example').children[1];
    assert.equal(status.getAttribute('role'), 'status');
    const event = { stopPropagation() {} };
    assert.equal(button.textContent, 'Use as example');
    button.onclick(event);
    button.onclick(event);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].slice(0, 3), [context.rootId, context.topicId, button]);
    const callbacks = requests[0][3];
    callbacks.pending();
    assert.equal(button.disabled, true);
    callbacks.committed();
    assert.equal(status.textContent, 'Example tag applied.');
    assert.equal(button.disabled, false);
    button.onclick(event);
    requests[1][3].refused(Error('This dossier is unavailable.'));
    assert.equal(status.textContent, 'This dossier is unavailable.');
    assert.equal(button.disabled, false);
  } finally {
    configureCoverActions(null);
  }
});

test('1006 all sections open; nested levels end at the next same/higher heading without lost words or source positions',()=>{
  const {paint,doc}=fixture(),sheet=paint(),words=sheet.querySelector('.cover-stands'),all=sections(sheet);
  assert.equal(all.length,4);assert.ok(all.every(n=>n.tagName==='DETAILS' && n.open));
  assert.equal(all[0].querySelectorAll('.cover-section').length,2);
  assert.equal(all[2].querySelectorAll('.cover-section').length,0);
  assert.equal(all[3].querySelectorAll('.cover-section').length,0);
  assert.equal(all[1].children[1].text,'Keep bytes');
  const drawn=words.children.flatMap(unwrap),reference=formatNodes(raw,{doc});
  assert.deepEqual(drawn.map(tree),reference.map(tree));
  assert.deepEqual(drawn.map(n=>sourcePosition(n,0)),reference.map(n=>sourcePosition(n,0)));
  assert.equal(words.querySelector('a').href,'https://example.test/result');
});
test('1454 the same viewer and dossier share a live switch while another viewer or dossier starts closed',()=>{
  const {paint,storage}=fixture(),card=paint(),reader=paint();
  toggle(card,true);
  assert.equal(deep(reader).hidden,false);
  assert.equal(deep(paint(raw,context,{revision:2})).hidden,false);
  assert.equal(deep(paint(raw,{...context,viewer:'someone-else'})).hidden,true);
  assert.equal(deep(paint(raw,{...context,rootId:'other'},{root_id:'other'})).hidden,true);
  assert.equal(deep(paint(raw.replace('## Next','## Renamed'))).hidden,false);
  const fresh=fixture(storage);assert.equal(deep(fresh.paint()).hidden,false);
  toggle(card,false);assert.equal(deep(reader).hidden,true);
});
test('1454 repeated headings retain both bodies through unrelated prefix and body refresh',()=>{
  const {paint}=fixture(),input='## Same\n\nFirst\n\n## Same\n\nSecond',sheet=paint(input);
  toggle(sheet,true);
  const again=paint('Intro\n\n'+input+' changed');
  assert.equal(deep(again).hidden,false);
  assert.deepEqual(sections(again).map(n=>n.children[1].text),['First','Second changed']);
});
test('1006 fifth/sixth-level headings nest by their authored level, and empty headings lose no body',()=>{
  const {paint}=fixture(),sheet=paint('##### Parent\n\nBody\n\n###### Child\n\nChild words\n\n##### Next\n\nNext words\n\n# \n\nEmpty heading body');
  const all=sections(sheet);assert.equal(all.length,4);assert.equal(all[0].querySelectorAll('.cover-section').length,1);
  assert.equal(all[1].children[1].text,'Child words');assert.equal(all[2].children[1].text,'Next words');
  assert.equal(all[3].children[1].text,'Empty heading body');assert.ok(all.every(n=>n.tagName==='DETAILS' && n.open));
});
test('1006 refused storage retains in-document preferences; corrupt stored state cannot close arbitrary sections',()=>{
  const {doc,paint}=fixture();
  Object.defineProperty(doc.defaultView,'localStorage',{get(){throw Error('storage denied');}});
  const sheet=paint();toggle(sheet,true);assert.equal(deep(paint()).hidden,false);
  const storage=new Map(),valid=fixture(storage);toggle(valid.paint(),true);
  for(const key of storage.keys())storage.set(key,'{"closed":"not a list"}');
  const restored=fixture(storage).paint();assert.equal(deep(restored).hidden,true);
  assert.ok(sections(restored).every(n=>!n.children[1].hidden));
});
test('1006 a cover with no headings remains exactly963, and complete HTML fences do not enter folding',()=>{
  const {paint,doc}=fixture();
  const plain=paint('Plain\nSecond').querySelector('.cover-stands');
  assert.equal(plain.className,'cover-words cover-stands');assert.equal(plain.children.length,0);assert.equal(plain.textContent,'Plain\nSecond');
  const rich='- **One**\n- Two',words=paint(rich).querySelector('.cover-stands');
  assert.deepEqual(words.children.map(tree),formatNodes(rich,{doc}).map(tree));assert.equal(sections(words).length,0);
  const html=paint('# Literal\n```html\n<button>Run</button>\n```');
  assert.equal(sections(html).length,0);assert.equal(html.querySelector('iframe').getAttribute('sandbox'),'allow-scripts');
});

// Check the expected values against the parser input available to each painter.
function assertShapeSource(shape, parsed, expected, openWait) {
  const [first, body = first] = parsed;
  if (expected.heading) {
    assert.equal(first.words.text, expected.heading + (shape === 'bars' ? ' {bars}' : ''));
  }
  if (shape === 'checks') {
    assert.ok(body.items.every(item => item.task));
    assert.equal(`${body.items.filter(item => item.task === 'done').length} of ${body.items.length}`, expected.progress);
    return;
  }

  const rows = body.rows.map(row => row.cells.map(cell => cell.text));
  if (shape === 'track') {
    const headers = body.head.cells.map(cell => cell.text);
    const step = headers.indexOf('Step'), state = headers.indexOf('State');
    assert.ok(step >= 0 && state >= 0);
    assert.deepEqual(rows.filter(row => row[state] === 'now').map(row => row[step]), [expected.current]);
  } else if (shape === 'strip') {
    assert.equal(body.head.cells[0].text, 'Slot');
    assert.deepEqual(rows.map(([slot, ...cells]) => ({ slot, text: cells.join(' · ') })), expected.boxes);
    assert.equal(openWait.text, expected.last_box);
    assert.equal(expected.echo, 'when: strip, ' + rows.map(([slot]) => slot).join(' · '));
  } else {
    assert.equal(body.head.cells.length, 2);
    assert.equal(rows.length, expected.count);
    const bar = ([label, number]) => ({ label, number: Number(number) });
    assert.deepEqual(bar(rows[0]), expected.first);
    assert.deepEqual(bar(rows.at(-1)), expected.last);
    assert.equal(expected.echo, `${expected.heading.toLowerCase()}: bars, ${rows.length}`);
  }
}

// Shape expectations are shared with the CLI. Exercise the current renderer
// with the same inputs that the shape-specific renderers will use.
for (const shape of ['checks', 'track', 'strip', 'bars']) {
  const { cases } = JSON.parse(readFileSync(new URL(`./cover_shapes/${shape}.json`, import.meta.url), 'utf8'));
  for (const example of cases) {
    test(`cover shape fixture ${shape}: ${example.name}`, () => {
      const { doc, paint } = fixture();
      const { field, blocks, open_wait: openWait } = example;
      const markdown = example.markdown.join('\n');
      const waiting = openWait ? [{ actor_id: context.viewer, ...openWait }] : [];
      const parsed = parseBlocks(markdown);
      assert.deepEqual(parsed.map(block => block.kind), blocks);
      if (example.shape) assertShapeSource(shape, parsed, example.shape, openWait);

      const sheet = field === 'stands'
        ? paint(markdown, context, { waiting })
        : paint('', context, { waiting, sections: [{ key: field, text: markdown }] });
      const rendered = field === 'stands'
        ? sheet.querySelector('.cover-stands').children.flatMap(unwrap)
        : sheet.querySelector('.cover-structured-section').querySelector('.cover-section-body').children;
      const reference = formatNodes(markdown, { doc });
      if (!example.shape) {
        assert.deepEqual(rendered.map(tree), reference.map(tree));
      }
      if (shape === 'bars' && example.shape) {
        const chart = sheet.querySelector('[data-cover-shape=bars]');
        const marks = chart.querySelectorAll('.cover-bar-column');
        assert.equal(marks.length, example.shape.count);
        assert.equal(sheet.querySelector('.cover-shape-progress'), null);
        assert.equal(chart.tagName, 'OL');
        assert.equal(sheet.querySelector('.md-heading').text, example.shape.heading);
        const rows = parsed.at(-1).rows;
        const readout = row => row.cells.map(cell => cell.text.trim()).join(' · ');
        assert.equal(marks[0].querySelectorAll('.md-cell').map(node => node.text).join(' · '), readout(rows[0]));
        assert.equal(marks.at(-1).querySelectorAll('.md-cell').map(node => node.text).join(' · '), readout(rows.at(-1)));
        const ends = cells => {
          const first = cells[0].childNodes[0], last = cells.at(-1).childNodes.at(-1);
          return [sourcePosition(first, 0), sourcePosition(last, last.data.length, true)];
        };
        const source = reference.at(-1).querySelector('tbody').children[0].querySelectorAll('.md-cell');
        assert.deepEqual(ends(marks[0].querySelectorAll('.md-cell')), ends(source));
      }
      if (shape === 'strip') {
        const strip = sheet.querySelector('[data-cover-shape=strip]');
        assert.equal(Boolean(strip), Boolean(example.shape));
        if (example.shape) {
          const boxes = strip.children.map(box => ({
            slot: box.querySelector('.cover-slot-label').text,
            text: box.querySelector('.cover-slot-detail').text,
          }));
          assert.deepEqual(boxes, example.shape.boxes);
          const rowBounds = rows => rows.map(row => {
            const cells = row.querySelectorAll('.md-cell');
            const first = cells[0].childNodes[0], last = cells.at(-1).childNodes.at(-1);
            return [sourcePosition(first, 0), sourcePosition(last, last.data.length, true)];
          });
          const originalRows = reference.at(-1).querySelector('tbody').children;
          assert.deepEqual(rowBounds(strip.children), rowBounds(originalRows));
          assert.equal(sheet.querySelector('.cover-reader-waits')?.querySelector('.cover-wait-question')?.text, example.shape.last_box);
          assert.equal(strip.querySelector('.cover-wait'), null);
          assert.equal(sheet.querySelector('.cover-structured-section').open, true);
        }
      }
      if (shape === 'checks' || shape === 'track') {
        const blocksWithShape = rendered.filter(node => node.dataset.coverShape);
        assert.deepEqual(blocksWithShape.map(node => node.dataset.coverShape), example.shape ? [shape] : []);
        if (example.shape?.heading && field !== 'stands') {
          const named = sheet.querySelector('.cover-structured-section');
          assert.ok(named.querySelector('.md-heading').text.startsWith(example.shape.heading));
          assert.equal(named.open, false);
          assert.equal(named.querySelector('summary').text, 'What');
        }
        if (example.shape && shape === 'checks') {
          assert.equal(sheet.querySelector('.cover-shape-progress'), null);
          const marks = blocksWithShape[0].querySelectorAll('.md-marker').map(mark => mark.text);
          assert.deepEqual(marks, parsed.at(-1).items.map(item => item.task === 'done' ? '✓' : '○'));
          assert.deepEqual(blocksWithShape[0].querySelectorAll('.md-item-words').map(tree), reference.at(-1).querySelectorAll('.md-item-words').map(tree));
        }
        if (example.shape && shape === 'track') {
          assert.equal(blocksWithShape[0].tagName, 'OL');
          const steps = blocksWithShape[0].querySelectorAll('li');
          const current = steps.filter(step => step.getAttribute('aria-current') === 'step');
          assert.deepEqual(current.map(step => step.querySelector('.cover-track-name').text), [example.shape.current]);
          assert.equal(sheet.querySelector('.cover-shape-progress'), null);
          if (field === 'how') assert.equal(sheet.querySelector('.cover-now-step').text, example.shape.current);
          const wordsAndOffsets = cells => cells.map(cell => [cell.text, sourcePosition(cell, 0)]);
          const original = reference.at(-1).querySelector('tbody').querySelectorAll('.md-cell');
          assert.deepEqual(wordsAndOffsets(blocksWithShape[0].querySelectorAll('.md-cell')), wordsAndOffsets(original));
        }
      }
      if (openWait) assert.equal(sheet.querySelector('.cover-wait').querySelector('.cover-words').text, openWait.text);
    });
  }
}

test('the wait block refreshes beside the authored strip and keeps other readers’ waits', () => {
  const { doc, paint } = fixture();
  const sections = [{ key: 'when', text: '| Slot | Work |\n| --- | --- |\n| Now | [Review](https://example.test/review) |' }];
  const mine = { actor_id: context.viewer, text: 'Choose a date', default: 'Friday' };
  const other = { actor_id: 'another-reader', text: 'Send their notes', default: 'Monday' };
  const sheet = paint('', context, { sections, waiting: [mine, other] });
  const strip = sheet.querySelector('.cover-slot-strip');
  const authoredBox = strip.children[0];
  const authoredLink = authoredBox.querySelector('a');
  assert.equal(authoredLink.href, 'https://example.test/review');
  const assertRetainedWords = () => {
    const retained = sheet.querySelector('.cover-slot-strip');
    assert.equal(retained, strip);
    assert.equal(retained.children[0], authoredBox);
    assert.equal(retained.querySelector('a'), authoredLink);
    assert.equal(retained.children.length, 1);
  };
  const waitWords = () => sheet.querySelector('.cover-reader-waits')?.querySelector('.cover-wait-question')?.text;
  assert.equal(waitWords(), mine.text);
  assert.deepEqual(deep(sheet).querySelectorAll(':scope > .cover-wait').map(row => row.querySelector('.cover-words').text), [other.text]);
  const changed = coverSheet(doc, { ...cover, sections, waiting: [{ ...mine, text: 'Choose a later date' }, other] }, context, sheet);
  assert.equal(changed, sheet);
  assert.equal(waitWords(), 'Choose a later date');
  assertRetainedWords();
  coverSheet(doc, { ...cover, sections, waiting: [other] }, context, sheet);
  assert.equal(waitWords(), undefined);
  assert.equal(deep(sheet).querySelectorAll(':scope > .cover-wait').length, 1);
  assertRetainedWords();
});

test('opening and folding a strip leaves the same wait after the opening paragraph', () => {
  const { doc, paint } = fixture();
  const stands = 'Opening **words**.\n\nThe following paragraph.';
  const sections = [{ key: 'what', text: '| Slot | Work |\n| --- | --- |\n| Now | Review |\n| Next | Ship |' }];
  const mine = { actor_id: context.viewer, text: 'Choose a date', default: 'Friday', message_id: 'source' };
  const sheet = paint(stands, context, { sections, waiting: [mine] });
  const section = sheet.querySelector('.cover-structured-section');
  const strip = section.querySelector('.cover-slot-strip');
  const area = sheet.querySelector('.cover-reader-waits');
  const row = area.querySelector('.cover-wait');
  const reply = row.querySelector('.cover-wait-reply');
  assert.match(reply.href, /message=source/);
  assert.equal(area.parentNode, sheet);
  assert.equal(sheet.querySelector('.cover-brief').text, 'Opening words.');
  assert.match(deep(sheet).querySelector('.cover-stands').text, /The following paragraph\./);
  for (const open of [false, true]) {
    toggle(sheet, open);
    assert.equal(strip.children.length, 2);
    assert.equal(strip.querySelector('.cover-wait'), null);
    const updated = coverSheet(doc, { ...cover, stands, sections, waiting: [mine] }, context, sheet);
    assert.equal(updated.querySelector('.cover-reader-waits'), area);
    assert.equal(area.querySelector('.cover-wait'), row);
    assert.equal(row.querySelector('.cover-wait-reply'), reply);
  }
});

test('a retained section cannot move or reattach a removed wait', () => {
  const { doc, paint } = fixture();
  const stands = 'Opening **words**.';
  const strip = { key: 'what', text: '| Slot | Work |\n| --- | --- |\n| Now | Review |\n| Next | Ship |' };
  const wait = { actor_id: context.viewer, text: 'Choose a date', default: 'Friday' };
  const sheet = paint(stands, context, { sections: [strip], waiting: [wait] });
  const section = sheet.querySelector('.cover-structured-section');
  coverSheet(doc, { ...cover, stands, sections: [strip], waiting: [] }, context, sheet);
  assert.equal(sheet.querySelector('.cover-structured-section'), section);
  toggle(sheet, false);
  toggle(sheet, true);
  assert.equal(sheet.querySelector('.cover-reader-waits'), null);
  assert.equal(section.querySelector('.cover-wait'), null);
});

test('a named field without a progress badge preserves the complete authored heading quote', () => {
  const { doc, paint } = fixture();
  const samples = [
    ['## Readiness ###', '- [x] Draft written\n- [ ] Tests pending'],
    ['## Release path ###', '| Step | State |\n| --- | --- |\n| Draft | done |\n| Review | now |'],
  ];
  for (const [heading, body] of samples) {
    const text = heading + '\n\n' + body;
    const sheet = paint('', context, { sections: [{ key: 'what', text }] });
    const row = sheet.querySelector('.cover-section-body');
    const authored = row.querySelector('.md-heading');
    assert.equal(row.querySelector('.cover-shape-progress'), null);
    const last = authored.childNodes.at(-1);
    assert.equal(sourcePosition(authored, authored.childNodes.length, true), heading.length);
    assert.equal(sourcePosition(last, last.data.length, true), heading.length);
  }
});

test('a marked table with a nonnumeric value retains its ordinary cover rendering', () => {
  const { paint } = fixture();
  const sheet = paint('## Counts {bars}\n\n| Release | Hours |\n| --- | --- |\n| Draft | Pending |');
  assert.ok(sheet.querySelector('.md-table'));
  assert.equal(sheet.querySelector('[data-cover-shape=bars]'), null);
  assert.equal(sheet.querySelector('.md-heading').text, 'Counts {bars}');
});

test('a single wait link moves before the options and its plain label keeps the authored source', () => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    if (tag !== 'a') return node;
    let text = '';
    Object.defineProperties(node, {
      textContent: { get: () => text + node.children.map(child => child.text).join(''),
        set: value => { node.replaceChildren(); text = value; } },
      text: { get: () => node.textContent },
    });
    return node;
  };
  const wait = { ask_id: 'linked-wait', actor_id: context.viewer, can_choose: false, options: ['Continue'], default: 'Continue' };
  const text = 'Check the [draft](https://example.test/draft).';
  const withLink = paint('', context, { waiting: [{ ...wait, text }] });
  const coverWait = withLink.querySelector('.cover-wait');
  const words = coverWait.querySelector('.cover-words');
  assert.equal(words.text, 'Check the draft.');
  assert.equal(words.querySelector('a'), null);
  const label = words.querySelector('span').childNodes[0];
  assert.equal(text.slice(sourcePosition(label, 1), sourcePosition(label, 4, true)), '[draft](https://example.test/draft)');
  const link = coverWait.querySelector('.ask-choice-group').children[0];
  assert.equal(link.href, 'https://example.test/draft');
  assert.equal(link.text, 'draft ↗');
  assert.equal(coverWait.querySelector('.ask-choice-label').text, 'Continue');
  const multiple = paint('', context, {
    waiting: [{ ...wait, text: 'Check the [draft](https://example.test/draft) and [notes](https://example.test/notes).' }],
  });
  assert.equal(multiple.querySelector('.cover-wait-link'), null);
});

test('Accept is available only to the owner of a proposed payload', () => {
  const { paint } = fixture();
  const payload = { kind: 'preview', text: 'The draft', message_id: 'payload-message' };
  const accept = sheet => sheet.querySelector('.cover-payload-acceptance').querySelector('button.cover-answer');
  configureCoverActions({ accept() {}, ask() {} });
  try {
    const owner = { ...context, viewer: cover.owner };
    assert.equal(accept(paint('', owner, { payload })).text, '👍 Accept');
    assert.equal(accept(paint('', context, { payload })), null);
    assert.equal(accept(paint('', { ...owner, readOnly: true }, { payload })), null);
    assert.equal(accept(paint('', owner, { payload: { ...payload, done: { how: 'thumb', by: owner.viewer } } })), null);
  } finally {
    configureCoverActions(null);
  }
});

test('the Ask field quotes the visible wait’s stored index and stays mounted on cover refresh', () => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const excerpt = '🌱 Open the [draft](https://example.test/draft).';
  const waiting = [{ text: '\n  ' + excerpt + '\nMore words.' }, { text: 'Another visible wait.' }];
  const calls = [], privateReplies = [];
  configureCoverActions({ writeAsk: (...args) => calls.push(args), privateReply: (...args) => privateReplies.push(args) });
  try {
    const input = { writer: 'keeper', waiting, quote_wait_indices: [2, 4] };
    const sheet = paint('', context, input);
    const field = sheet.querySelector('.cover-ask-field');
    assert.equal(field.tagName, 'TEXTAREA');
    const [controls, target] = calls[0];
    assert.equal(controls.field, field);
    assert.equal(controls.composer.hidden, true);
    assert.deepEqual(target, {
      id: context.rootId, topicId: context.topicId, keeper: 'keeper',
      quote: { source: { kind: 'cover', id: context.rootId, revision: cover.revision, part: 'wait.2' },
        excerpt, section: 'Waiting', start: 3, end: 3 + Array.from(excerpt).length },
    });
    const same = coverSheet(doc, { ...cover, ...input, revision: 2, writer: 'next-keeper' }, context, sheet);
    assert.equal(same.querySelector('.cover-ask-field'), field);
    assert.equal(calls[1][1].keeper, 'next-keeper');
    assert.equal(calls[1][1].quote.source.revision, 2);
    assert.equal(paint('', { ...context, readOnly: true }, input).querySelector('.cover-ask'), null);
    const privateSheet = paint('', { ...context, privateRoot: true }, input);
    assert.equal(privateSheet.querySelector('.cover-ask-field'), null);
    const reply = privateSheet.querySelector('.cover-ask').children[0];
    assert.equal(reply.textContent, 'Reply privately');
    reply.onclick({ stopPropagation() {} });
    assert.deepEqual(privateReplies, [[context.rootId, context.topicId, reply, target.quote]]);
  } finally {
    configureCoverActions(null);
  }
});

test('Settled actions quote their own authored passage from the current cover revision', () => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const settled = '🌱 Water weekly.\n\n- Keep **the north beds**.\n- Leave the gate open.\n  - Until dusk.\n\n> A note.';
  const fields = [{ key: 'where', text: 'Garden' }, { key: 'settled', text: settled }, { key: 'log', text: 'Drawn' }];
  const input = { sections: fields, by: 'first-editor', at_ms: 1_000 };
  const calls = [];
  configureCoverActions({ makeRule: (...args) => calls.push(args) });
  try {
    const sheet = paint('', context, input);
    const buttons = sheet.querySelectorAll('.cover-settled-rule');
    assert.equal(buttons.length, 3);
    assert.ok(sheet.querySelector('.cover-settled-credit').text.includes('first-editor'));
    assert.ok(sheet.querySelector('.md-quote'));
    const same = coverSheet(doc, { ...cover, ...input, revision: 2, by: 'next-editor', at_ms: 2_000 }, context, sheet);
    assert.equal(same.querySelectorAll('.cover-settled-rule')[1], buttons[1]);
    assert.ok(same.querySelector('.cover-settled-credit').text.includes('next-editor'));
    buttons[1].onclick({ stopPropagation() {} });
    const excerpt = '- Keep **the north beds**.';
    const start = Array.from(settled.slice(0, settled.indexOf(excerpt))).length;
    assert.deepEqual(calls, [[context.rootId, context.topicId, buttons[1], {
      source: { kind: 'cover', id: context.rootId, revision: 2, part: 'section.settled' },
      excerpt, section: 'Settled', start, end: start + Array.from(excerpt).length,
    }]]);
    assert.equal(paint('', { ...context, readOnly: true }, input).querySelector('.cover-settled-rule'), null);
  } finally {
    configureCoverActions(null);
  }
});

test('literal checkmark decisions split physical lines and keep their individual quote offsets', () => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const excerpts = ['✓ 🌱 Keep **the north beds**.', '✓ Close the gate at dusk.'];
  const text = excerpts.join('  \r\n');
  const calls = [];
  configureCoverActions({ makeRule: (...args) => calls.push(args) });
  try {
    const sheet = paint('', context, { sections: [{ key: 'settled', text }] });
    const rows = sheet.querySelectorAll('.cover-settled-paragraph');
    assert.equal(sheet.querySelector('.cover-section-count'), null);
    assert.deepEqual(rows.map(row => row.querySelector('.md-p').text),
      ['🌱 Keep the north beds.', 'Close the gate at dusk.']);
    for (const row of rows) row.querySelector('.cover-settled-rule').onclick({ stopPropagation() {} });
    assert.deepEqual(calls.map(call => call[3]), excerpts.map(excerpt => {
      const start = Array.from(text.slice(0, text.indexOf(excerpt))).length;
      return {
        source: { kind: 'cover', id: context.rootId, revision: cover.revision, part: 'section.settled' },
        excerpt, section: 'Settled', start, end: start + Array.from(excerpt).length,
      };
    }));
  } finally {
    configureCoverActions(null);
  }
});

test('linked item stages update in place and retain the authored source', () => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const text = '🌱 **item:407** then item:408. Use `item:407` in the example.';
  const fields = [{ key: 'what', text }];
  const item = { number: 407, state: 'Build', workspace_id: 'outcome', title: 'Test the route' };
  const open = { ...cover, sections: fields, stands: '', items: [item] };
  const sheet = paint('', context, open);
  const body = sheet.querySelector('.cover-section-body');
  const badges = body.querySelectorAll('.cover-bound-stage');
  assert.equal(badges.length, 2, 'inline code stays literal');
  const [linked, unlinked] = badges;
  assert.equal(linked.text, '◉ Build');
  assert.equal(linked.hidden, false);
  assert.equal(unlinked.text, '');
  assert.equal(unlinked.hidden, true);
  assert.equal(body.querySelector('code').text, 'item:407');
  const authored = body.querySelector('strong').childNodes[0];
  assert.equal(text.slice(sourcePosition(authored, 1), sourcePosition(authored, authored.data.length - 1, true)), 'tem:40');
  const quote = () => text.slice(sourcePosition(authored, 0), sourcePosition(authored, authored.data.length, true));
  assert.equal(quote(), '**item:407**', 'the visible badge leaves both bold delimiters in the selected quote');

  const live = { ...open, items: [{ ...item, state: 'Live · release 315' }] };
  assert.equal(coverSheet(doc, live, context, sheet), sheet);
  assert.equal(sheet.querySelector('.cover-section-body'), body);
  assert.equal(body.querySelector('.cover-bound-stage'), linked);
  assert.equal(body.querySelector('strong').childNodes[0], authored);
  assert.equal(linked.text, '◉ Live · release 315');

  const ambiguous = { ...live, items: [item, { ...item, workspace_id: 'another-outcome' }] };
  coverSheet(doc, ambiguous, context, sheet);
  assert.equal(linked.hidden, true);
  assert.equal(linked.text, '');
  assert.equal(body.querySelector('strong').childNodes[0], authored);
  assert.equal(quote(), '**item:407**', 'hiding the badge keeps the full bold quote');
});

test('a cover table fragment opens its exact evidence below the row with the chart intact', () => {
  const { paint } = fixture();
  const markdown = [
    '| Work | Evidence |',
    '| --- | --- |',
    '| Inspect | Before [12 of 29 **gaps**](#gap-evidence) after |',
    '| File | [Unmatched](#missing) |',
    '',
    '## Gap evidence {bars}',
    '',
    '| Finding | Count |',
    '| --- | --- |',
    '| Missing | 12 |',
    '| Verified | 17 |',
    '',
    '## Next step',
    '',
    'Call the survey team.',
  ].join('\n');
  for (const field of ['stands', 'what']) {
    const sheet = field === 'stands' ? paint(markdown) : paint('', context, { sections: [{ key: field, text: markdown }] });
    const table = sheet.querySelector('.md-table');
    const rows = table.querySelector('tbody').children;
    assert.equal(rows.length, 3);
    const [asking, evidence, following] = rows;
    const button = asking.querySelector('.cover-evidence-toggle');
    assert.equal(button.text, '12 of 29 gaps');
    assert.equal(button.querySelector('strong').text, 'gaps');
    assert.equal(asking.children[1].text, 'Before 12 of 29 gaps after');
    assert.equal(following.children[1].text, '[Unmatched](#missing)');
    assert.equal(evidence.hidden, true);
    assert.equal(evidence.children[0].id, button.getAttribute('aria-controls'));
    assert.equal(evidence.children[0].colSpan, 2);
    assert.equal(evidence.querySelector('[data-cover-shape=bars]').children.length, 2);
    assert.equal(sheet.querySelectorAll('[data-cover-shape=bars]').length, 1);
    const start = sourcePosition(button, 0), end = sourcePosition(button, button.children.length, true);
    assert.equal(markdown.slice(start, end), '[12 of 29 **gaps**](#gap-evidence)');
    const press = { stopPropagation() {} };
    button.onclick(press);
    assert.equal(evidence.hidden, false);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    button.onclick(press);
    assert.equal(evidence.hidden, true);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
  }
});

test('a cover keeps literal references when a heading is duplicated or in another field', () => {
  const { paint } = fixture();
  const table = '| Work | Evidence |\n| --- | --- |\n| Inspect | [Notes](#notes) |';
  const duplicate = table + '\n\n## Notes\n\nEast.\n\n## Notes\n\nWest.';
  const unclear = paint(duplicate);
  assert.equal(unclear.querySelector('.cover-evidence-toggle'), null);
  assert.match(unclear.querySelector('.md-table').text, /\[Notes\]\(#notes\)/);
  const separate = paint('', context, { sections: [{ key: 'what', text: table }, { key: 'how', text: '## Notes\n\nEast.' }] });
  assert.equal(separate.querySelector('.cover-evidence-toggle'), null);
});
const rowChoiceWait = {
  actor_id: context.viewer, ask_id: 'newest-ask', ask_seq: 20, revision: 1,
  text: 'Choose what to do with the trail work.', options: [], default: null,
};

test('1454 the current Ask points into Deep dive and leaves the reader’s choice intact', () => {
  configureCoverActions({ sendChoices() {} });
  try {
    const { doc, paint, storage } = fixture();
    const text = '| Work | Do |\n| --- | --- |\n| Inspect | Keep / Later |\n| Note | Recorded |';
    const waits = [rowChoiceWait, { ...rowChoiceWait, ask_id: 'old-ask', ask_seq: 4 }];
    const data = { ...cover, sections: [{ key: 'what', text }], waiting: waits };
    const sheet = paint('', context, data);
    const field = sheet.querySelector('.cover-structured-section');
    const summary = field.children[0];
    assert.equal(deep(sheet).hidden, true);
    const cue = sheet.querySelectorAll('.cover-wait')[1].querySelector('button.cover-choice-destination');
    assert.equal(cue.textContent, 'Choose in What ›');
    assert.equal(cue.getAttribute('aria-controls'), deep(sheet).id);
    assert.ok(sheet.children.indexOf(sheet.querySelector('.cover-reader-waits')) < sheet.children.indexOf(deep(sheet)));
    assert.equal(sheet.querySelectorAll('.cover-wait')[0].querySelector('.cover-wait-reply').text, 'Reply');
    const answer = sheet.querySelector('.cover-row-choice');
    assert.equal(field.open, true);
    assert.equal(summary.querySelector('.cover-choice-count').textContent, '· 1 row to choose');
    field.open = false;
    assert.equal(coverSheet(doc, data, context, sheet), sheet);
    assert.equal(field.open, false, 'a repaint respects a toggle before the native event');
    field.listeners.toggle();
    const saved = [...storage];
    let scrolled = false;
    answer.scrollIntoView = () => { scrolled = true; };
    cue.onclick({ stopPropagation() {} });
    assert.equal(doc.activeElement, answer);
    assert.equal(scrolled, true);
    assert.equal(field.open, true);
    field.listeners.toggle();
    assert.deepEqual([...storage], saved);
    assert.equal(deep(sheet).hidden, false);
    assert.equal(coverSheet(doc, data, context, sheet), sheet);
    assert.equal(deep(sheet).hidden, false);
    assert.equal(summary.querySelector('.cover-choice-count').textContent, '· 1 row to choose');
    const restored = fixture(storage).paint('', context, data);
    assert.equal(deep(restored).hidden, true);
    assert.equal(restored.querySelector('.cover-structured-section').open, false);
    assert.match(restored.querySelectorAll('.cover-wait')[1].text, /Choose in What ›/);
    assert.equal(coverSheet(doc, { ...data, waiting: [] }, context, sheet), sheet);
    assert.equal(deep(sheet).hidden, false);
    assert.equal(summary.querySelector('.cover-choice-count'), null);
    toggle(sheet, false);
    assert.equal(coverSheet(doc, data, context, sheet), sheet);
    assert.equal(deep(sheet).hidden, true);
    assert.match(summary.text, /1 row to choose/);
    assert.equal(field.open, false);
    assert.deepEqual([...storage], saved);
    const uncertain = [{ ...rowChoiceWait, ask_seq: undefined }, waits[1]];
    assert.equal(coverSheet(doc, { ...data, waiting: uncertain }, context, sheet), sheet);
    assert.equal(summary.querySelector('.cover-choice-count'), null);
    assert.ok(sheet.querySelector('.cover-row-choice-group').hidden);
  } finally {
    configureCoverActions(null);
  }
});

test('a row can keep its Do choices while its separate evidence folds beneath it', () => {
  configureCoverActions({ sendChoices() {} });
  try {
    const { paint } = fixture();
    const section = { key: 'what', text: [
      '| Work | Do | Evidence |',
      '| --- | --- | --- |',
      '| Inspect | Keep / Delete | [Report](#report) |',
      '| Confirm | Keep / [See](#notes) | Pending |',
      '',
      '## Report',
      '',
      'Details.',
      '',
      '## Notes',
      '',
      'Choice context.',
    ].join('\n') };
    const sheet = paint('', context, { sections: [section], waiting: [rowChoiceWait] });
    const toggles = sheet.querySelectorAll('.cover-evidence-toggle');
    assert.equal(toggles.length, 1);
    const choices = sheet.querySelectorAll('.cover-row-choice-group');
    assert.deepEqual(choices.map(group => group.getAttribute('aria-label')), ['Row 1', 'Row 2']);
    toggles[0].onclick({ stopPropagation() {} });
    assert.equal(sheet.querySelector('.cover-evidence-row').hidden, false);
    assert.deepEqual(choices.map(group => group.hidden), [false, false]);
  } finally {
    configureCoverActions(null);
  }
});

test('a cover option beginning with @ stays in the reply words', () => {
  assert.equal(coverRowChoiceText(new Map([[1, '@trail-team']])), '“@trail-team” row 1.');
});
const rowChoiceFixtures = JSON.parse(readFileSync(new URL('./cover_shapes/row-choices.json', import.meta.url), 'utf8')).cases;
for (const example of rowChoiceFixtures) {
  test(`cover row choices: ${example.name}`, () => {
    configureCoverActions({ sendChoices() {} });
    try {
      const { paint } = fixture();
      const section = { key: 'what', text: example.markdown.join('\n') };
      const groups = sheet => sheet.querySelectorAll('.cover-row-choice-group').filter(group => !group.hidden);
      const sheet = paint('', context, { sections: [section], waiting: [rowChoiceWait] });
      assert.deepEqual(groups(sheet).map(group => ({
        number: Number(group.getAttribute('aria-label').split(' ')[1]),
        labels: group.children.map(button => button.textContent),
      })), example.rows);
      const other = { ...rowChoiceWait, actor_id: 'someone-else' };
      for (const [viewer, waiting] of [[context, []], [context, [other]], [{ ...context, readOnly: true }, [rowChoiceWait]]]) {
        const plain = paint('', viewer, { sections: [section], waiting });
        assert.equal(groups(plain).length, 0);
        assert.ok(plain.querySelectorAll('.cover-row-choice-words').every(words => !words.hidden));
      }
    } finally {
      configureCoverActions(null);
    }
  });
}

test('cover choices keep the current selection and use the newest Ask once per click', async () => {
  let finish;
  const calls = [];
  configureCoverActions({ sendChoices: (...args) => { calls.push(args); return new Promise(resolve => { finish = resolve; }); } });
  try {
    const { doc, paint } = fixture();
    const section = { key: 'what', text: rowChoiceFixtures[0].markdown.join('\n') };
    const older = { ...rowChoiceWait, ask_id: 'older-ask', ask_seq: 10 };
    const open = { ...cover, sections: [section], waiting: [rowChoiceWait, older] };
    const sheet = paint('', context, open);
    assert.equal(sheet.querySelector('.cover-choice-count').text, '· 2 rows to choose');
    const [first, third] = sheet.querySelectorAll('.cover-row-choice-group');
    const table = sheet.querySelector('.cover-row-choice-table');
    const send = table.querySelector('.cover-answer');
    const preview = table.querySelector('.cover-row-choice-preview');
    const event = { stopPropagation() {} };
    assert.equal(send.disabled, true);
    assert.equal(preview.textContent, '');
    third.children[0].onclick(event);
    first.children[2].onclick(event);
    first.children[0].onclick(event);
    assert.equal(first.children[2].getAttribute('aria-pressed'), 'false');
    assert.equal(first.children[0].getAttribute('aria-pressed'), 'true');
    assert.equal(preview.textContent, 'Posts “Move row 1, Keep row 3.” as your reply.');
    const sending = send.onclick(event);
    await send.onclick(event);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].wait.ask_id, rowChoiceWait.ask_id);
    assert.equal(calls[0][1], 'Move row 1, Keep row 3.');
    assert.equal(calls[0][3](), true);
    const recent = { ...rowChoiceWait, ask_id: 'later-ask', ask_seq: 30 };
    assert.equal(coverSheet(doc, { ...open, waiting: [recent] }, context, sheet), sheet);
    assert.equal(calls[0][3](), false);
    finish();
    await sending;
    assert.equal(first.children[0].disabled, false);
    assert.equal(first.children[0].getAttribute('aria-pressed'), 'false');
    assert.equal(send.disabled, true);
    assert.equal(preview.textContent, '');
  } finally {
    configureCoverActions(null);
  }
});


test('a cover table stays open when a read removes the wait during its send', async () => {
  let finish;
  configureCoverActions({ sendChoices: () => new Promise(resolve => { finish = resolve; }) });
  try {
    const { doc, paint } = fixture();
    const section = { key: 'what', text: rowChoiceFixtures[0].markdown.join('\n') };
    const open = { ...cover, sections: [section], waiting: [rowChoiceWait] };
    const sheet = paint('', context, open);
    toggle(sheet, true);
    const pick = sheet.querySelector('.cover-row-choice-group').children[0];
    const event = { stopPropagation() {} };
    pick.onclick(event);
    const sending = sheet.querySelector('.cover-answer').onclick(event);
    assert.equal(coverSheet(doc, { ...open, waiting: [] }, context, sheet), sheet);
    assert.equal(deep(sheet).hidden, false);
    assert.equal(pick.getAttribute('aria-pressed'), 'true');
    assert.equal(pick.dataset.answerMark, undefined);
    assert.ok(pick.querySelector('.answer-mark'));
    finish();
    await sending;
    assert.equal(deep(sheet).hidden, false);
  } finally {
    configureCoverActions(null);
  }
});

test('736 an open receipt decision becomes quotable on the first eligible cover write', t => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const now = 1_700_000_000_000;
  const question = { actor_id: context.viewer, ask_id: 'ask-736', revision: 1,
    text: 'Where do the notes go?', options: ['In the notebook'], default: 'In the notebook', can_choose: true };
  const answer = { kind: 'choice', actor_id: context.viewer, reply_id: 'reply-736',
    ordinal: 0, option: question.options[0], at_ms: now };
  const choices = {
    learn() {},
    state() {},
    staleState() {},
    choose(_row, _ordinal, _changed, _group, _afterPaint, committed) {
      committed({ result: { choice: answer } });
    },
  };
  const ctx = { ...context, waitActions: () => ({ choices }) };
  const originalTimer = clock.setTimeout;
  let expire;
  clock.setTimeout = callback => { expire = callback; };
  t.after(() => { clock.setTimeout = originalTimer; });

  const stands = 'The notebook is ready.';
  const sheet = paint(stands, ctx, { at_ms: now, waiting: [question] });
  sheet.querySelector('button.ask-choice-chip').onclick({ stopPropagation() {} });
  assert.match(sheet.querySelector('.cover-wait-receipt').text, /In the notebook/);
  const answered = { ...cover, stands, revision: 2, at_ms: now, answered_choices: [{ ...question, answer }] };
  assert.equal(coverSheet(doc, answered, ctx, sheet), sheet);
  expire();
  toggle(sheet, true);
  const decided = sheet.querySelector('.cover-decided');
  const words = decided.querySelector('.cover-decision-words');
  assert.equal(deep(sheet).hidden, false);
  assert.equal(decided.tagName, 'DETAILS');
  assert.equal(decided.open, false);
  assert.equal(decided.dataset.coverFoldSection, '["decided"]');
  assert.equal(decided.querySelector('.cover-decision-count').text, '1');
  assert.match(decided.querySelector('.cover-section-peek').text, /In the notebook/);
  decided.open = true;
  decided.listeners.toggle();
  assert.equal(coverQuoteSource(words), null);

  assert.equal(coverSheet(doc, { ...answered, revision: 3, at_ms: now + 600_000 }, ctx, sheet), sheet);
  assert.equal(sheet.querySelector('.cover-decided'), decided);
  assert.equal(decided.open, true);
  assert.equal(deep(sheet).hidden, false);
  assert.equal(decided.tagName, 'DETAILS');
  assert.deepEqual(coverQuoteSource(words), { kind: 'cover', id: context.rootId, revision: 3,
    part: 'decision.reply-736' });
  assert.deepEqual(coverPeekSpan(words), { start: 0, end: question.text.length + 3 + answer.option.length });
});

test('1388 When keeps the latest events and Next in source order and expands in place', () => {
  const { paint, doc } = fixture();
  for (const header of ['Time', 'When']) {
    const text = '| ' + header + ' | Event |\n| --- | --- |\n| 08:00 | Start |\n| 09:00 | Draft |\n| 10:00 | Check |\n| 11:00 | Finish |\n| Next | Send |';
    const sections = [{ key: 'when', text }];
    const sheet = paint('', context, { sections });
    const table = sheet.querySelector('[data-cover-shape=timeline]');
    assert.equal(sheet.querySelector('.cover-structured-section').open, true);
    const rows = table.querySelector('tbody').children;
    assert.deepEqual(rows.map(row => row.hidden), [true, true, false, false, false]);
    assert.equal(rows[3].dataset.event, 'latest');
    assert.equal(rows[4].dataset.event, 'next');
    const more = sheet.querySelector('.cover-visual-more');
    assert.equal(more.textContent, '2 more ›');
    more.onclick({ stopPropagation() {} });
    assert.ok(rows.every(row => !row.hidden));
    coverSheet(doc, { ...cover, revision: 2, sections, stands: 'Updated.' }, context, sheet);
    assert.equal(sheet.querySelector('.cover-visual-more'), more);
    assert.equal(more.getAttribute('aria-expanded'), 'true');
    more.onclick({ stopPropagation() {} });
    assert.equal(rows.filter(row => !row.hidden).length, 3);
    assert.equal(paint('', context, { sections: [{ key: 'what', text }] }).querySelector('[data-cover-shape=timeline]'), null);
  }
});

test('1388 What decorates State cells, keeps link offsets and leaves Step and Slot tables alone', () => {
  const { paint } = fixture();
  const status = '| Work | State |\n| --- | --- |\n| Run | [Done](https://example.test/log) |\n| Inspect | Working |\n| Sign | Waiting |\n| Leave | Later |';
  const other = '\n\n| Step | State |\n| --- | --- |\n| Walk | now |\n\n| Slot | Work |\n| --- | --- |\n| Now | Look |';
  const sheet = paint('', context, { sections: [{ key: 'what', text: status + other }] });
  assert.equal(sheet.querySelector('.cover-structured-section').open, true);
  const pills = sheet.querySelectorAll('.cover-state-pill');
  assert.equal(pills.length, 4);
  assert.equal(pills[1].dataset.state, 'working');
  assert.equal(pills[0].querySelector('a').href, 'https://example.test/log');
  assert.equal(sourcePosition(pills[0].querySelector('a').childNodes[0], 0), status.indexOf('[Done]'));
  assert.ok(sheet.querySelector('.cover-track'));
  assert.ok(sheet.querySelector('[data-cover-now]'));
  assert.equal(sheet.querySelector('.cover-visual-more').textContent, '1 more ›');
  assert.equal(paint('', context, { sections: [{ key: 'how', text: status }] }).querySelector('.cover-state-pill'), null);
});

test('1388 bars keep the title and units, mark only over-goal values and fall back on invalid input', () => {
  const { paint } = fixture();
  const draw = (goal, last = '385 ms') => paint('', context, { sections: [{ key: 'what',
    text: '## Cycle time {bars' + goal + '}\n\n| Route | Time (ms) |\n| --- | --- |\n| Inbox | 217 ms |\n| Search | 300 ms |\n| Feed | ' + last + ' |' }] });
  const sheet = draw(' goal=300');
  assert.equal(sheet.querySelector('.cover-structured-section').open, true);
  assert.equal(sheet.querySelector('.md-heading').text, 'Cycle time');
  assert.equal(sheet.querySelector('.cover-bar-goal').textContent, '300 ms goal');
  const marks = sheet.querySelectorAll('.cover-bar-mark');
  assert.deepEqual(marks.map(mark => mark.dataset.overGoal), [undefined, undefined, '']);
  assert.equal(sheet.querySelector('.cover-bar-readout').querySelectorAll('.md-cell')[1].text, '217 ms');
  assert.equal(sheet.querySelector('.cover-visual-more').hidden, true);
  assert.equal(draw('').querySelector('.cover-bar-goal'), null);
  for (const invalid of [draw(' goal=Infinity'), draw(' goal=abc'), draw(' goal=4', '1e999 s'), draw(' goal=300', '1 s')]) {
    assert.equal(invalid.querySelector('.cover-bars-chart'), null);
    assert.ok(invalid.querySelector('.md-table'));
  }
});
