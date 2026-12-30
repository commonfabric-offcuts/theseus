// A message's Markdown as cards and the Reader show it (web/message-format.mjs,
// docs/topic-reading.md "Formatted words"), below the browser, on a small
// document that builds real trees: which blocks a message becomes, the cases
// AIM and loom settled before (agent tables without a dash row, tables drawn
// in box lines, task lists, fences, quotes holding blocks), that the Reader's
// passages cover the whole message and map back to its own words, and that a
// hostile message costs work in proportion to its length.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LightTableRows, rowAnchor, tableRowAt } from '../web/light-table-rows.mjs';
import * as format from '../web/message-format.mjs';
import { feedCopyBounds } from '../web/feed-fence-copy.mjs';
import { nameTopicsWith, openLinksWith, wordNodes } from '../web/links.mjs';
import { routeHref } from '../web/topic-navigation.mjs';
import { CardScroll } from '../web/card-scroll.mjs';
import { assertPassagePresentation } from './item_758_oracle.mjs';
import { designMentionRanges } from '../web/at-names.mjs';

// A document whose elements hold child nodes and know their parent, as the browser's do.
class Text {
  constructor(data) { Object.assign(this, { nodeType: 3, nodeName: '#text', data: String(data), parentNode: null, childNodes: [] }); }
  get textContent() { return this.data; }
}
class Element {
  constructor(tag) {
    Object.assign(this, { nodeType: 1, nodeName: tag.toUpperCase(), tagName: tag.toUpperCase(), childNodes: [], parentNode: null, className: '', dataset: {}, attributes: {},
      handlers: {}, href: '', target: '', rel: '', title: '', scrollLeft: 0, scrollWidth: 0, clientWidth: 0, isConnected: true });
    this.style = { props: {}, textAlign: '', setProperty(name, value) { this.props[name] = value; } };
  }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get classList() {
    const names = () => this.className.split(' ').filter(Boolean);
    return { add: (...more) => { this.className = [...new Set([...names(), ...more])].join(' '); },
      remove: name => { this.className = names().filter(n => n !== name).join(' '); },
      toggle: (name, on) => { if (on ?? !names().includes(name)) this.classList.add(name); else this.classList.remove(name); },
      contains: name => names().includes(name) };
  }
  append(...nodes) { for (let node of nodes) { if (typeof node === 'string') node = new Text(node); node.parentNode = this; this.childNodes.push(node); } }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
  replaceChild(node, old) { this.childNodes[this.childNodes.indexOf(old)] = node; node.parentNode = this; old.parentNode = null; }
  addEventListener(name, fn) { (this.handlers[name] ??= []).push(fn); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  get textContent() { return this.childNodes.map(child => child.textContent).join(''); }
  set textContent(value) { this.childNodes = []; if (String(value)) this.append(new Text(value)); }
  get ownerDocument() { return doc; }
}
// A node's place among its parent's, and words put just before or after it, as the browser's ChildNode does.
for (const Kind of [Text, Element]) {
  Object.defineProperty(Kind.prototype, 'nextSibling', { get() { const kids = this.parentNode?.childNodes ?? []; return kids[kids.indexOf(this) + 1] ?? null; } });
  const put = (node, nodes, offset) => {
    const parent = node.parentNode, kids = parent.childNodes;
    kids.splice(kids.indexOf(node) + offset, 0, ...nodes);
    for (const added of nodes) added.parentNode = parent;
  };
  Kind.prototype.after = function (...nodes) { put(this, nodes, 1); };
  Kind.prototype.before = function (...nodes) { put(this, nodes, 0); };
}
const doc = { createElementNS: (_, tag) => new Element(tag), createElement: tag => new Element(tag), createTextNode: data => new Text(data) };

// Every node under node, in document order.
const walk = (node, out = []) => { out.push(node); for (const child of node.childNodes ?? []) walk(child, out); return out; };
const all = (node, test) => walk(node).filter(n => n.nodeType === 1 && test(n));
const byClass = (node, name) => all(node, n => n.className.split(' ').includes(name));
const byTag = (node, tag) => all(node, n => n.tagName === tag.toUpperCase());
const texts = nodes => nodes.map(n => n.textContent);

test('908 a split link preserves both destinations and exact source ranges', () => {
  const address = 'https://example.test/abcdefghijklmnop';
  for (const source of [`Review [the finished schedule](${address})`, `Review ${address}`]) {
    const [lead, tail] = format.splitInlineAt(doc, format.inlineNodes(source, { doc }), 18, { splitLinks: true });
    const left = lead.at(-1), right = tail[0];
    assert.equal(left.href, address);
    assert.equal(right.href, address);
    assert.equal(left.handlers.click.length, 1);
    assert.equal(right.handlers.click.length, 1);
    const leftText = left.childNodes[0], rightText = right.childNodes[0];
    const start = format.sourcePosition(leftText, 1);
    const end = format.sourcePosition(rightText, 2, true);
    const expected = source.includes('[') ? source.slice(7) : source.slice(8, 20);
    assert.equal(source.slice(start, end), expected);
  }
});
const render = (text, options = {}) => format.formatWords(new Element('span'), text, options);
const kinds = text => format.parseBlocks(text).map(block => block.kind);
const webLinksOf = node => byTag(node, 'a').map(a => a.textContent);

test('1978 the measured title row preserves body offsets, inline marks and the editable newline', () => {
  for (const separator of ['\n', '\r\n', '\n\n']) {
    const source = 'Long card' + separator + 'Line 1 **stays**\nLine 2';
    const field = render(source, {cardTitleLine: true});
    assert.ok(field.classList.contains('deck-title-line'));
    const [title, body] = byClass(field, 'md-p');
    assert.deepEqual(texts([title, body]), ['Long card', 'Line 1 stays\nLine 2']);
    assert.deepEqual(format.sourceSpan(title), {start: 0, end: 9});
    assert.equal(format.sourceSpan(body).start, source.indexOf('Line 1'));
    assert.equal(format.sourcePosition(body.childNodes[0], 0), source.indexOf('Line 1'));
    assert.equal(format.sourcePosition(byTag(body, 'strong')[0].childNodes[0], 1), source.indexOf('stays') + 1);
    format.formatWords(field, 'Just one line', {cardTitleLine: true});
    assert.ok(!field.classList.contains('deck-title-line'));
  }
  const across = render('**Long card\nLine 1**', {cardTitleLine: true});
  assert.ok(!across.classList.contains('deck-title-line'));
  assert.deepEqual(texts(byTag(across, 'strong')), ['Long card\nLine 1']);
  assert.deepEqual(texts(byClass(render('Title\nLine 1'), 'md-p')), ['Title\nLine 1']);
});

test('1978 the measured title keeps the first list marker and body mapped to their source', () => {
  const source = 'Long card\n- Line 1\n- Line 2';
  const field = render(source, {cardTitleLine: true});
  assert.ok(field.classList.contains('deck-title-line'));
  assert.deepEqual(texts(byClass(field, 'md-p')), ['Long card']);
  assert.deepEqual(texts(byClass(field, 'md-item-words')), ['Line 1', 'Line 2']);
  const [marker] = byClass(field, 'md-marker');
  assert.deepEqual(format.sourceSpan(marker), {start: source.indexOf('-'), end: source.indexOf('Line 1')});
  for (const line of byClass(field, 'md-item-words')) {
    assert.equal(format.sourcePosition(line.childNodes[0], 0), source.indexOf(line.textContent));
  }
});

test('1978 Notebook card paragraphs keep blank rows, formatting and source positions', () => {
  const source = 'First line\n\n**Second line**\n\n\nThird line';
  const words = render(source, { preservePlainBreaks: true });
  const paragraphs = byClass(words, 'md-p');
  assert.deepEqual(texts(paragraphs), ['First line', 'Second line', 'Third line']);
  assert.deepEqual(paragraphs.map(paragraph => paragraph.style.props['--deck-blank-lines']), [undefined, '" "', '" \\A  "']);
  assert.deepEqual(paragraphs.map(paragraph => paragraph.style.props['--deck-blank-margin']), [undefined, '1lh', '2lh']);
  assert.deepEqual(texts(byTag(words, 'strong')), ['Second line']);
  assert.equal(format.sourcePosition(paragraphs[2].childNodes[0], 0), source.indexOf('Third'));
  assert.ok(byClass(render(source), 'md-p').every(paragraph => !paragraph.style.props['--deck-blank-lines']));
});

test('designed cards keep multiline Markdown spans around URL-only lines', () => {
  const url = 'https://example.com/story';
  const standalone = 'https://example.org/next';
  for (const [mark, tag] of [['`', 'code'], ['**', 'strong']]) {
    const span = mark + 'start\n' + url + '\nfinish' + mark;
    const expected = byTag(render(span), tag)[0].textContent;
    const { prose, links } = format.formatDesignedWords(span + '\n' + standalone, { doc });
    assert.deepEqual(links.map(link => link.href), [standalone]);
    assert.deepEqual(prose.flatMap(node => texts(byTag(node, tag))), [expected]);
  }
});

test('designed words conceal resolved names without changing quote boundaries', () => {
  const body = '@Cynthia, KAPUT.\r\n@worker: 🌱 Before @cynthia after @unknown.';
  const names = [{ id: 'person-c', name: 'Cynthia' }, { id: 'worker' }];
  const ranges = designMentionRanges(body.replace(/\r\n/g, '\n'), names);
  const { prose } = format.formatDesignedWords(body, { doc, concealed: ranges });
  assert.equal(prose.map(node => node.textContent).join(''), 'KAPUT.\n🌱 Before after @unknown.');
  const nodes = prose.flatMap(node => walk(node)).filter(node => node.nodeType === 3);
  for (const words of ['KAPUT', 'after', '@unknown']) {
    const node = nodes.find(node => node.data.includes(words));
    const from = node.data.indexOf(words);
    const start = format.sourcePosition(node, from);
    const end = format.sourcePosition(node, from + words.length, true);
    assert.equal(start, body.lastIndexOf(words));
    assert.equal(body.slice(start, end), words);
  }
  assert.deepEqual(designMentionRanges('A@worker.example /@worker =@worker @shared @Cynthiaé',
    [...names, { id: 'a', name: 'Shared' }, { id: 'b', name: 'Shared' }]), []);
  const link = '[For @Cynthia](https://example.com/?@worker)';
  const drawn = format.formatDesignedWords(link, { doc, concealed: designMentionRanges(link, names) });
  assert.equal(drawn.links[0].href, 'https://example.com/?@worker');
  assert.equal(drawn.links[0].title, 'For');
});

test('designed words retain authored Markdown and quote a formatted word without a concealed prefix', () => {
  const names = [{ id: 'cynthia' }];
  const draw = body => format.formatDesignedWords(body, { doc, concealed: designMentionRanges(body, names) }).prose[0];
  const source = '**@cynthia KAPUT**';
  const formatted = draw(source);
  const text = byTag(formatted, 'strong')[0].childNodes[0];
  assert.equal(text.data, 'KAPUT');
  assert.equal(source.slice(format.sourcePosition(text, 0), format.sourcePosition(text, text.data.length, true)), 'KAPUT');

  const prose = draw('@cynthia # Heading');
  assert.equal(prose.classList.contains('md-p'), true);
  assert.equal(prose.textContent, '# Heading');
});

test('designed words omit punctuation stranded by formatted leading names', () => {
  const names = [{ id: 'cynthia' }];
  const draw = body => format.formatDesignedWords(body, { doc, concealed: designMentionRanges(body, names) }).prose;
  for (const punctuation of [',', ':']) {
    const source = `**@cynthia${punctuation} KAPUT**`;
    const bold = byTag(draw(source)[0], 'strong')[0];
    assert.equal(bold.textContent, 'KAPUT');
    const words = bold.childNodes[0];
    const start = format.sourcePosition(words, 0);
    const end = format.sourcePosition(words, words.data.length, true);
    assert.equal(start, source.indexOf('KAPUT'));
    assert.equal(source.slice(start, end), 'KAPUT');
  }
  const source = 'Before **@cynthia: keep this**\n> **@cynthia**, **KAPUT**\n> : Still written.';
  const visible = draw(source).map(block => block.textContent).join('\n');
  assert.equal(visible, 'Before : keep this\nKAPUT\n: Still written.');
});

test('78 table Light keeps exact Markdown row spans and copies rendered cells', () => {
  const header = '| Area | Owner |', first = '| **North** | A \\| B |', second = '| South | |', third = '| East | Mei |';
  const source = ['🌱 Prior words.', '', header, '| --- | --- |', first, second, third, '', 'After.'].join('\n');
  for (const drawing of [render, value => { const host = new Element('span'); format.drawPassages(host, value, doc); return host; }]) {
    const host = drawing(source);
    const table = byTag(host,'table')[0], [, a, b, c] = byTag(table,'tr');
    host.querySelectorAll = selector => byClass(host, selector.slice(1));
    table.rows = byTag(table,'tr');
    for (const row of table.rows) row.cells = row.childNodes;
    host.contains = node => walk(host).includes(node);
    assert.equal(tableRowAt(host, { closest: () => table.rows[0] }), null, 'header is never a Light hit');
    const chosen = tableRowAt(host, { closest: () => a });
    assert.equal(source.slice(chosen.start, chosen.end), first);
    const light = new LightTableRows();
    light.paint(host, chosen);
    assert.equal(light.copied(), 'North\tA | B');
    assert.deepEqual(table.rows.filter(row => row.classList.contains('light-table-row')), [a]);

    const end = format.tableSourceSpan(b).end;
    const from = chosen.start;
    assert.deepEqual(rowAnchor(host, { start: from + 3, end: end - 2 }, { start: 0, end: source.length }),
      { start: from, end });
    light.paint(host, { start: from, end });
    assert.equal(source.slice(from, end), first + '\n' + second);
    assert.equal(light.copied(), 'North\tA | B\nSouth\t');
    assert.deepEqual(table.rows.filter(row => row.classList.contains('light-table-row')), [a,b]);
    light.paint(host, { start: source.indexOf(header), end });
    assert.equal(table.rows[0].classList.contains('light-table-row'), false, 'header stays unlit when source spans it');
    light.paint(host, format.tableSourceSpan(c));
    assert.deepEqual(table.rows.filter(row => row.classList.contains('light-table-row')), [c]);
    light.clear();
    assert.equal(light.copied(), null);
    assert.equal(table.rows.some(row => row.classList.contains('light-table-row')), false);
  }
});

test('78 TSV keeps the empty positions covered by a short row’s padding cell', () => {
  const host = render('| A | B | C | D |\n| --- | --- | --- | --- |\n| North |');
  const table = byTag(host, 'table')[0], body = byTag(table, 'tbody')[0], row = byTag(body, 'tr')[0];
  host.querySelectorAll = () => [table];
  table.rows = [row]; row.cells = row.childNodes;
  const light = new LightTableRows();
  light.paint(host, format.tableSourceSpan(row));
  assert.equal(light.copied(), 'North\t\t\t');
});
test('item 758 native presentation oracle reads the actual quote renderer in feed and Reader', () => {
  const reason = 'This is a status update about the whole assignment.';
  for (const [kind, body] of [
    ['quoted', '>   **Keep these words** 🪴\n\nThe corrected reply is in the same dossier.'],
    ['exception', 'Reply without a quote:\n\n> ' + reason + '\n\nThis answer concerns the surrounding work.']]) {
    for (const surface of ['feed', 'Reader']) {
      const host = new Element('span');
      if (surface === 'feed') format.formatWords(host, body);
      else format.drawPassages(host, body, doc);
      assertPassagePresentation({ raw: format.drawnText(host), text: host.textContent,
        quoteCount: byClass(host, 'md-quote').length, quote: byClass(host, 'md-quote')[0]?.textContent,
        bold: byTag(host, 'strong')[0]?.textContent }, body, kind, reason);
    }
  }
});

// AIM's fixture (tests/test_aim_ui.py BOX_TABLE): a table a terminal drew.
const BOX_TABLE = `Where each lane lives

  ┌──────────────┬───────┬──────────────────────┐
  │     Lane     │ Owner │        State         │
  ├──────────────┼───────┼──────────────────────┤
  │ Weaver: the  │ warp  │ Landed (#877, #883). │
  │ Moment       │       │ See @gpt6.           │
  └──────────────┴───────┴──────────────────────┘

and prose after it, with https://a.example/880 in it`;

test('a table drawn with box lines is kept as drawn, in its own monospace block', () => {
  const host = render(BOX_TABLE);
  const [box, ...more] = byClass(host, 'md-box');
  assert.ok(box, 'the drawn table is a block of its own');
  assert.equal(more.length, 0);
  assert.ok(box.className.includes('md-pre'), 'shown as code is: monospace, scrolling sideways');
  const lines = box.textContent.split('\n');
  assert.equal(lines.length, 6);
  assert.ok(lines[0].startsWith('┌') && lines.at(-1).startsWith('└'), 'the indent it was pasted with is taken off');
  assert.equal(new Set(lines.map(line => line.length)).size, 1, 'every line keeps its width, so the columns stay under each other');
  assert.ok(box.textContent.includes('(#877, #883)'));
  assert.equal(byTag(box, 'a').length, 0, 'nothing in it becomes a link');
  assert.deepEqual(texts(byClass(host, 'md-p')), ['Where each lane lives', 'and prose after it, with https://a.example/880 in it']);
  assert.equal(byTag(byClass(host, 'md-p')[1], 'a').length, 1, 'the words after it still have their link');
  // One stray line with a bar in it, or two, is not a table.
  for (const text of ['│ a note with a bar\nand a second line', '│ one\n│ two\nthree']) assert.equal(byClass(render(text), 'md-box').length, 0, text);
});

const ROLL_CALL = 'ROLL CALL, 15:57Z. Agent | my request | their response | status | schedule\n\n' +
  'gpt6 | (a) land Weaver PR 951 on your judgment; (b) host half of the menu | (a) #951 clean, CI green; (b) no reply yet | (a) ready; (b) open | (a) today; (b) I chase at 16:30Z\n\n' +
  'fable | prompt-side meaning of the three verbs | meanings posted | done, continuous | prompt block lands the day the schema does\n\n' +
  'og | nothing asked | nothing heard | not on the list | none\n\nThat is everyone.';

test('a table an agent writes as rows of bars, with no dash row, is a table; narrower or uneven rows are not', () => {
  const host = render(ROLL_CALL);
  const [table] = byTag(host, 'table');
  assert.ok(table, 'the rows became a table');
  assert.deepEqual(texts(byTag(table, 'th')), ['ROLL CALL, 15:57Z. Agent', 'my request', 'their response', 'status', 'schedule']);
  const rows = byTag(byTag(table, 'tbody')[0], 'tr');
  assert.equal(rows.length, 3);
  assert.equal(byTag(rows[0], 'td').length, 5);
  assert.ok(rows[0].textContent.includes('PR 951'));
  assert.ok(!table.textContent.includes('|'), 'no bars are left in the table');
  assert.deepEqual(texts(byClass(host, 'md-p')), ['That is everyone.']);
  assert.deepEqual(kinds('Costs:\na | b | c\nd | e | f'), ['paragraph', 'table'], 'rows straight after a line of words start a table');
  // Not tables: one bar per line, however many lines; two rows of different widths; a single row.
  for (const text of ['this | that\nand this | that\nagain | more', 'a | b | c\n\nd | e', 'only | one | row', 'a | b | c\n\n\nd | e | f'])
    assert.equal(byTag(render(text), 'table').length, 0, text);
  // An excerpt's cut last row stays as words.
  const cut = render('a | b | c\nd | e | f\ng | h | i', { partial: true });
  assert.equal(byTag(byTag(cut, 'tbody')[0], 'tr').length, 1);
  assert.deepEqual(texts(byClass(cut, 'md-p')), ['g | h | i']);
});

test('a table with a dash row keeps its alignment and pads a short row, and a bar in a sentence, a rule or a fenced table is no table', () => {
  const host = render('Costs:\n\n| Lane | Owner | State |\n|:-----|:-----:|------:|\n| Weaver | warp | Landed #877 |\n| Service | gpt6 |\n\nafter');
  const [table] = byTag(host, 'table');
  assert.deepEqual(texts(byTag(table, 'th')), ['Lane', 'Owner', 'State']);
  const rows = byTag(byTag(table, 'tbody')[0], 'tr');
  assert.equal(rows.length, 2);
  assert.deepEqual(byTag(rows[1], 'td').map(td => [td.textContent, td.colSpan ?? 1]), [['Service', 1], ['gpt6', 1], ['', 1]], 'a short row is padded, not shifted');
  assert.deepEqual(byTag(table, 'th').map(th => th.style.textAlign), ['left', 'center', 'right']);
  assert.ok(!table.textContent.includes('|'));
  assert.deepEqual(texts(byClass(host, 'md-p')), ['Costs:', 'after']);
  for (const text of ['this | that, no dashes under it', 'a line\n---\nanother', '```\n| a | b |\n|---|---|\n| 1 | 2 |\n```'])
    assert.equal(byTag(render(text), 'table').length, 0, text);
  const short = render('| L | C | R |\n|:--|:-:|--:|\n| 1 | 2 | 3 |');
  assert.ok(!texts(byTag(short, 'td')).includes(':--'), 'a short dash row is not a row of data');
});

// Every cell a table draws, and how many columns a row reaches across.
const cellCount = host => byTag(host, 'td').length + byTag(host, 'th').length;
const reach = row => row.childNodes.reduce((sum, cell) => sum + (cell.colSpan ?? 1), 0);

test('a table draws the cells it was written with and one empty cell to its edge for a short row, so what it draws grows with its length', () => {
  const shapes = {
    'a long row under a narrow head': n => '| a |\n|---|\n|' + 'x|'.repeat(n) + '\n' + '|y|\n'.repeat(n),
    'a wide head over short rows': n => '|' + 'h|'.repeat(n) + '\n|' + '-|'.repeat(n) + '\n' + '|y|\n'.repeat(n),
  };
  for (const [name, make] of Object.entries(shapes)) {
    for (const n of [100, 200]) {
      const text = make(n), host = render(text), [table] = byTag(host, 'table');
      assert.ok(table, name);
      assert.ok(cellCount(host) <= text.length, `${name}: ${cellCount(host)} cells for ${text.length} characters`);
      const rows = byTag(table, 'tr'), width = Math.max(...rows.map(reach));
      assert.ok(width >= n, `${name}: the table is as wide as its widest row`);
      for (const row of rows) assert.equal(reach(row), width, `${name}: every row reaches the table's far edge`);
    }
  }
  // A full row draws no filler, and a filler keeps its column's alignment.
  const host = render('| a | b | c |\n|---|:-:|--:|\n| 1 | 2 | 3 |\n| 4 |');
  const [full, short] = byTag(byTag(host, 'tbody')[0], 'tr');
  assert.deepEqual(byTag(full, 'td').map(td => [td.textContent, td.colSpan ?? 1]), [['1', 1], ['2', 1], ['3', 1]]);
  assert.deepEqual(byTag(short, 'td').map(td => [td.textContent, td.colSpan ?? 1, td.style.textAlign]), [['4', 1, ''], ['', 2, 'center']]);
});

test('~~words~~ are struck through, and a run that does not close stays words', () => {
  const host = render('~~gone~~ text and ~~ not this~~ or ~~open');
  assert.deepEqual(texts(byTag(host, 's')), ['gone']);
  assert.equal(host.textContent, 'gone text and ~~ not this~~ or ~~open');
});

test('task items show an open or a ticked box, lists nest by indent, and each item keeps its own number or bullet', () => {
  const host = render('- a\n- b\n  - b1\n  - b2\n- c\n\n1. one\n2. two\n\n- [ ] open\n- [x] done\n- [X] also done');
  const items = byClass(host, 'md-item');
  assert.deepEqual(items.map(item => [byClass(item, 'md-marker')[0].textContent, byClass(item, 'md-item-words')[0].textContent]),
    [['•', 'a'], ['•', 'b'], ['•', 'b1'], ['•', 'b2'], ['•', 'c'], ['1.', 'one'], ['2.', 'two'], ['☐', 'open'], ['☑', 'done'], ['☑', 'also done']]);
  assert.deepEqual(items.map(item => item.style.props['--md-depth']), ['0', '0', '1', '1', '0', '0', '0', '0', '0', '0']);
  assert.deepEqual(items.filter(item => item.classList.contains('md-done')).map(item => item.textContent), ['☑done', '☑also done']);
  assert.equal(all(host, n => n.tagName === 'INPUT').length, 0, 'a glyph, not a control: a card is a button');
  // A list that mixes bullets and numbers keeps both.
  const mixed = render('- a\n  1. one\n  2. two\n- b\n3) three');
  assert.deepEqual(texts(byClass(mixed, 'md-marker')), ['•', '1.', '2.', '•', '3)']);
  const numbered = render('1. x\n- y');
  assert.deepEqual(texts(byClass(numbered, 'md-marker')), ['1.', '•'], 'a bullet under a number is a bullet');
  assert.deepEqual(texts(byClass(render('- [ ]no space\n- [y] other'), 'md-item-words')), ['[ ]no space', '[y] other'], 'only "[ ] " and "[x] " make a task');
});

test('a fence closes only on its own marker, as long or longer, with nothing after it, and keeps its language', () => {
  const lang = byClass(render('```js\nlet a = 1 <b>\n```'), 'md-pre');
  assert.deepEqual([lang.length, lang[0].dataset.lang, lang[0].textContent], [1, 'js', 'let a = 1 <b>']);
  assert.equal(all(lang[0], n => n.tagName === 'B').length, 0, 'markup in code is words');
  const cases = [
    ['```\nx\n```js\ny\n```', 'x\n```js\ny'],
    ['~~~\na\n```\nb\n~~~', 'a\n```\nb'],
    ['````\na\n```\nb\n````', 'a\n```\nb'],
    ['```\na\n  ```  \nafter', 'a'],
    ['```\nno end', 'no end'],
  ];
  for (const [text, code] of cases) assert.equal(byClass(render(text), 'md-pre')[0]?.textContent, code, text);
  assert.deepEqual(kinds('```\na\n  ```  \nafter'), ['code', 'paragraph']);
  assert.deepEqual(byClass(render('```\na\n```\n```\nb\n```'), 'md-pre').map(n => n.textContent), ['a', 'b'], 'two fences, two blocks');
  const inline = render('use ```code``` here');
  assert.deepEqual([kinds('```code``` here\nmore'), texts(byClass(inline, 'md-code'))], [['paragraph'], ['code']], 'backticks with a backtick after them on the line are inline code, not a fence');
  assert.deepEqual(byClass(render('```py title\nx\n```'), 'md-pre').map(n => n.dataset.lang), ['py'], 'the first word of the info is the language');
});

test('a quote holds blocks, a quote in a quote nests, and nesting stops at nine', () => {
  const host = render('> - a\n> - b\n>\n> # h\n> **bold**');
  const [quote] = byClass(host, 'md-quote');
  assert.deepEqual(texts(byClass(quote, 'md-item-words')), ['a', 'b']);
  assert.deepEqual(texts(byClass(quote, 'md-heading')), ['h']);
  assert.deepEqual(texts(byTag(quote, 'strong')), ['bold']);
  const nested = render('> outer\n> > inner\n> > more');
  assert.deepEqual(byClass(nested, 'md-quote').map(q => q.textContent), ['outerinner\nmore', 'inner\nmore']);
  const deep = render('> '.repeat(3000) + 'deep');
  assert.equal(byClass(deep, 'md-quote').length, 9);
  assert.ok(deep.textContent.endsWith('deep'));
  // loom's mixed case: code with a language, a quote with emphasis, a rule and a table.
  const mixed = render('```py\nx = 1 <b>\n```\n\n> quoted *thing*\n> more\n\n---\n\n| a | b |\n|---|---|\n| 1 | **2** |\n');
  assert.deepEqual(byClass(mixed, 'md-pre').map(n => [n.dataset.lang, n.textContent]), [['py', 'x = 1 <b>']]);
  assert.deepEqual(texts(byTag(byClass(mixed, 'md-quote')[0], 'em')), ['thing']);
  assert.equal(byClass(mixed, 'md-rule').length, 1);
  assert.deepEqual([texts(byTag(mixed, 'th')), texts(byTag(byTag(mixed, 'td')[1], 'strong'))], [['a', 'b'], ['2']]);
});

test('a backslash before any ASCII punctuation shows it as written, as CommonMark reads escapes, and before anything else stays', () => {
  const cases = [
    ['\\*not italic\\*', '*not italic*'],
    ['a \\_b\\_ c', 'a _b_ c'],
    ['\\`x\\`', '`x`'],
    ['\\~~x~~', '~~x~~'],
    ['\\[x](https://a.example)', '[x](https://a.example)'],
    ['a \\q b \\\\ c', 'a \\q b \\ c'],
    ['\\d+\\.\\d and \\!', '\\d+.\\d and !'],
    ['\\# \\> \\$ \\@ \\{ \\}', '# > $ @ { }'],
    ['\\é \\日 \\1', '\\é \\日 \\1'],
  ];
  for (const [text, shown] of cases) {
    const host = render(text);
    assert.equal(host.textContent, shown, text);
    assert.equal(all(host, n => ['EM', 'STRONG', 'S', 'CODE'].includes(n.tagName)).length, 0, text + ' makes no mark');
  }
  assert.deepEqual(texts(byTag(render('\\*a* *b*'), 'em')), ['b']);
});

test('lines ending in CR LF read as lines: tables, lists and words carry no CR', () => {
  const host = render('| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n- x\r\n- y\r\n\r\nline one\r\nline two');
  assert.deepEqual([texts(byTag(host, 'th')), texts(byTag(host, 'td'))], [['a', 'b'], ['1', '2']]);
  assert.deepEqual(texts(byClass(host, 'md-item-words')), ['x', 'y']);
  assert.deepEqual(texts(byClass(host, 'md-p')), ['line one\nline two']);
  assert.ok(!host.textContent.includes('\r'));
});

test('only http and https become links, and nothing in a message becomes markup', () => {
  const text = '[x](javascript:alert(1)) [y](data:text/html,hi) <script>alert(1)</script> [ok](https://ok.example/a_b)';
  const host = render(text);
  const links = byTag(host, 'a');
  assert.deepEqual(links.map(a => [a.textContent, a.href]), [['ok', 'https://ok.example/a_b']]);
  assert.equal(host.textContent, '[x](javascript:alert(1)) [y](data:text/html,hi) <script>alert(1)</script> ok');
  assert.equal(all(host, n => n.tagName === 'SCRIPT').length, 0);
  // A link's address is never read as emphasis, but emphasis may hold a link.
  assert.equal(byTag(render('see https://a.example/x_y_z and'), 'em').length, 0);
  const italic = render('see _https://b.example/c_d_ now');
  assert.deepEqual([texts(byTag(italic, 'em')), byTag(italic, 'a').map(a => a.href)], [['https://b.example/c_d'], ['https://b.example/c_d']], 'italics hold the address, its own _ inside it');
  // A mark that would open inside an address and close after it does not cut the link.
  for (const text of ['see https://a.example/_x and y_ z', 'see https://a.example/**x and** z', 'see https://a.example/~~x and~~ z', 'see https://a.example/[x](https://b.example/y) z']) {
    const host = render(text);
    assert.deepEqual([webLinksOf(host), all(host, n => ['EM', 'STRONG', 'S'].includes(n.tagName)).length, host.textContent], [[text.split(' ')[1]], 0, text], text);
  }
  const held = render('**see https://a.example/x**');
  assert.deepEqual([texts(byTag(held, 'strong')), texts(byTag(byTag(held, 'strong')[0], 'a'))], [['see https://a.example/x'], ['https://a.example/x']]);
  // Every mark holds an address written straight before its closer, on a card and in the Reader alike.
  for (const [mark, tag] of [['**', 'strong'], ['__', 'strong'], ['~~', 's'], ['*', 'em'], ['_', 'em']]) {
    const text = `${mark}see https://a.example/x${mark} now`;
    for (const [where, host] of [['card', render(text)], ['Reader', passages(text)]]) {
      const held = byTag(host, tag);
      assert.deepEqual([texts(held), byTag(host, 'a').map(a => [a.textContent, a.href]), host.textContent.replace(/\s+$/, '')],
        [['see https://a.example/x'], [['https://a.example/x', 'https://a.example/x']], 'see https://a.example/x now'], `${where}: ${text}`);
    }
  }
});

// What a line draws, on a card and in the Reader alike: marks with their
// words, and links with their words and where they go.
const lineOf = host => [all(host, n => ['EM', 'STRONG', 'S', 'CODE'].includes(n.tagName)).map(n => `${n.tagName.toLowerCase()}:${n.textContent}`),
  byTag(host, 'a').map(a => [a.textContent, a.href]), host.textContent.replace(/\s+$/, '')];
const bothWays = (text, expected) => {
  for (const [where, host] of [['card', render(text)], ['Reader', passages(text)]]) assert.deepEqual(lineOf(host), expected, `${where}: ${text}`);
};

test('an escape is read before an address, so an escaped mark next to an address is the mark, never part of the address', () => {
  // The address ends where the escape starts, as an address never holds an escape's backslash.
  bothWays('see https://a.example/my\\_page now', [[], [['https://a.example/my', 'https://a.example/my']], 'see https://a.example/my_page now']);
  bothWays('_see https://a.example/x\\_ now_', [['em:see https://a.example/x_ now'], [['https://a.example/x', 'https://a.example/x']], 'see https://a.example/x_ now']);
  bothWays('*see https://a.example/x\\* now*', [['em:see https://a.example/x* now'], [['https://a.example/x', 'https://a.example/x']], 'see https://a.example/x* now']);
  bothWays('~~see https://a.example/x\\~~ now~~', [['s:see https://a.example/x~~ now'], [['https://a.example/x', 'https://a.example/x']], 'see https://a.example/x~~ now']);
  // A backslash before a letter is no escape, and stays the address's own.
  assert.deepEqual(lineOf(render('see https://a.example/a\\b now')), [[], [['https://a.example/a\\b', 'https://a.example/a/b']], 'see https://a.example/a\\b now']);
});

test('in a [named](link)\'s target an escaped bracket is the bracket as written: it neither opens nor closes the target', () => {
  // \) and \( are in the target, and the target ends at the first unescaped ) that closes it.
  bothWays('[a](https://a.example/x\\)y) after', [[], [['a', 'https://a.example/x)y']], 'a after']);
  bothWays('[a](https://a.example/x\\(y) after', [[], [['a', 'https://a.example/x(y']], 'a after']);
  // An escaped backslash escapes nothing after it, so the ) after it closes the target.
  bothWays('[a](https://a.example/x\\\\)y)', [[], [['a', 'https://a.example/x/']], 'ay)']);
  // A target whose only ) is escaped, or whose brackets an escaped ) leaves open, is no named link.
  bothWays('[a](https://m.example/\\)a', [[], [['https://m.example/', 'https://m.example/']], '[a](https://m.example/)a']);
  bothWays('[a](https://a.example/(x\\)y) after', [[], [['https://a.example/(x', 'https://a.example/(x']], '[a](https://a.example/(x)y) after']);
  // A backslash before a space escapes nothing: the space still ends the target.
  bothWays('[a](https://a.example/b\\ c)', [[], [['https://a.example/b\\', 'https://a.example/b/']], '[a](https://a.example/b\\ c)']);
});

test('whether a [ opens a link is read before any address inside it, so an address there holds brackets unless the [ is a link', () => {
  // A [ that opens a link: its words are a link's words, brackets and all, with no address in them.
  bothWays('[a https://a.example/x[b] c](https://d.example/)', [[], [['a https://a.example/x[b] c', 'https://d.example/']], 'a https://a.example/x[b] c']);
  bothWays('[see https://a.example/q?ids[]=1 now](https://d.example/)', [[], [['see https://a.example/q?ids[]=1 now', 'https://d.example/']], 'see https://a.example/q?ids[]=1 now']);
  // A [ that never becomes a link is words, and an address after it holds brackets as it does anywhere else.
  bothWays('[see https://a.example/q?ids[]=1 now] tail', [[], [['https://a.example/q?ids[]=1', 'https://a.example/q?ids[]=1']], '[see https://a.example/q?ids[]=1 now] tail']);
  bothWays('[draft: see https://a.example/q?ids[]=1 and more', [[], [['https://a.example/q?ids[]=1', 'https://a.example/q?ids[]=1']], '[draft: see https://a.example/q?ids[]=1 and more']);
  bothWays('see https://a.example/q?ids[]=1 now', [[], [['https://a.example/q?ids[]=1', 'https://a.example/q?ids[]=1']], 'see https://a.example/q?ids[]=1 now']);
  // A [ that is words changes nothing after it: the address reads as it does without the [.
  const V = 'https://a.example/v1[final](https://b.example/v2)';
  for (const text of [`[draft see ${V}`, `draft see ${V}`]) bothWays(text, [[], [[V, V]], text]);
  const X = 'https://a.example/x,[b](https://c.example/)';
  bothWays('(see [notes https://a.example/x,[b](https://c.example/))', [[], [[X, X]], '(see [notes https://a.example/x,[b](https://c.example/))']);
  bothWays('(see [http://[::1]:8080/x])', [[], [['http://[::1]:8080/x', 'http://[::1]:8080/x']], '(see [http://[::1]:8080/x])']);
  bothWays('[x [a](https://a.example/) https://b.example/q?ids[]=1 now',
    [[], [['a', 'https://a.example/'], ['https://b.example/q?ids[]=1', 'https://b.example/q?ids[]=1']], '[x a https://b.example/q?ids[]=1 now']);
  // A [ around a link is no link (links never hold links), whatever follows its ].
  bothWays('[a [b](https://b.example/) c](https://c.example/)',
    [[], [['b', 'https://b.example/'], ['https://c.example/', 'https://c.example/']], '[a b c](https://c.example/)']);
  // A [ ] with no words opens no link: the address after it is a bare one.
  bothWays('[](https://a.example/) x', [[], [['https://a.example/', 'https://a.example/']], '[](https://a.example/) x']);
  bothWays('[a [b [c](https://c.example/) d] e](https://e.example/)',
    [[], [['c', 'https://c.example/'], ['https://e.example/', 'https://e.example/']], '[a [b c d] e](https://e.example/)']);
  // The ] that closes a [ is found past escaped brackets and code, which bind tighter than brackets.
  bothWays('[a \\] b](https://d.example/)', [[], [['a ] b', 'https://d.example/']], 'a ] b']);
  bothWays('[a `]` b](https://d.example/)', [['code:]'], [['a ] b', 'https://d.example/']], 'a ] b']);
  bothWays('[a `b](https://d.example/) c`', [['code:b](https://d.example/) c'], [], '[a b](https://d.example/) c']);
});

test('underscores inside a word, in any script, open and close nothing, and stars still do', () => {
  for (const text of ['rename card__header and card__body', 'set MAX__A and MAX__B', 'my__var__name', 'café_menu_ is open', '日本_テスト_ です', 'snake_case_name here'])
    bothWays(text, [[], [], text]);
  // Standing as a word of its own, the same marks open and close.
  bothWays('call __init__ here', [['strong:init'], [], 'call init here']);
  bothWays('café*menu* is open', [['em:menu'], [], 'cafémenu is open']);
  bothWays('_café_ and __über__', [['em:café', 'strong:über'], [], 'café and über']);
});

// A line's words as HTML: elements by tag, a link with where it goes.
const html = text => {
  const visit = node => (node.nodeType === 3 ? node.data.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    : `<${node.tagName.toLowerCase()}${node.tagName === 'A' ? ` href="${node.href}"` : ''}>${node.childNodes.map(visit).join('')}</${node.tagName.toLowerCase()}>`);
  return format.inlineNodes(text, { doc }).map(visit).join('');
};

test('marks open and close by CommonMark\'s rules for runs, and addresses end by GFM\'s', () => {
  const A = 'https://a.example/x';
  for (const [text, drawn] of [
    // Where a run may open: by the whitespace and punctuation on either side.
    ['*foo bar*', '<em>foo bar</em>'],
    ['a * foo bar*', 'a * foo bar*'],
    ['a*"foo"*', 'a*"foo"*'],
    ['5*6*78', '5<em>6</em>78'],
    ['*foo*bar', '<em>foo</em>bar'],
    ['foo-_(bar)_', 'foo-<em>(bar)</em>'],
    // A symbol is punctuation too (CommonMark 0.31), so a star between € and a letter closes nothing.
    ['*$*alpha and *€*bravo', '*$*alpha and *€*bravo'],
    // _ opens and closes nothing inside a word, in any script.
    ['5_6_78', '5_6_78'],
    ['пристаням_стремятся_', 'пристаням_стремятся_'],
    ['_foo_bar_baz_', '<em>foo_bar_baz</em>'],
    ['__foo__bar', '__foo__bar'],
    ['**foo**bar', '<strong>foo</strong>bar'],
    // The rule of three, and what is left of a run that closed one mark opening the next.
    ['*foo**bar**baz*', '<em>foo<strong>bar</strong>baz</em>'],
    ['*foo**bar*', '<em>foo**bar</em>'],
    ['foo***bar***baz', 'foo<em><strong>bar</strong></em>baz'],
    ['foo******bar*********baz', 'foo<strong><strong><strong>bar</strong></strong></strong>***baz'],
    ['*b***c*', '<em>b</em>*<em>c</em>'],
    ['**a***b***', '<strong>a</strong><em>b</em>**'],
    ['**foo *bar* baz**', '<strong>foo <em>bar</em> baz</strong>'],
    // Code and links take their place first; marks never cut them.
    ['*foo`*`', '*foo<code>*</code>'],
    [`[not a \`link](${A}\`)`, `[not a <code>link](${A}</code>)`],
    [`*a [b*](${A})`, `*a <a href="${A}">b*</a>`],
    [`[a *b* \`c\`](${A})`, `<a href="${A}">a <em>b</em> <code>c</code></a>`],
    [`[a\\_b](${A})`, `<a href="${A}">a_b</a>`],
    [`[a [b] c](${A})`, `<a href="${A}">a [b] c</a>`],
    // Links never hold links: the inner one closes first, and the outer brackets are words.
    [`[a [b](${A}) c](https://a.example/y)`, `[a <a href="${A}">b</a> c](<a href="https://a.example/y">https://a.example/y</a>)`],
    [`[see ${A}](https://b.example/y)`, `<a href="https://b.example/y">see ${A}</a>`],
    [`[see ${A} now](https://b.example/y)`, `<a href="https://b.example/y">see ${A} now</a>`],
    [`[see ${A}] now`, `[see <a href="${A}">${A}</a>] now`],
    // ~~ is two tildes exactly.
    ['~~a~~ ~~~b~~~ ~c~ ~~ d~~ ~~~~e~~~~', '<s>a</s> ~~~b~~~ ~c~ ~~ d~~ ~~~~e~~~~'],
    // Code: a run closes only on a run of its own length; one space off each end.
    ['``a`b`` and ` `` `', '<code>a`b</code> and <code>``</code>'],
    ['\\`a` and \\\\*b*', '`a` and \\<em>b</em>'],
    // An address keeps what it opened and leaves sentence punctuation, marks and an unopened bracket out.
    [`(see ${A}.) and ${A}_(y)_, ok`, `(see <a href="${A}">${A}</a>.) and <a href="${A}_(y)">${A}_(y)</a>_, ok`],
    [`_${A}_ **${A}** ~~${A}~~`, `<em><a href="${A}">${A}</a></em> <strong><a href="${A}">${A}</a></strong> <s><a href="${A}">${A}</a></s>`],
    [`${A}\\_y and ${A}\\\\`, `<a href="${A}">${A}</a>_y and <a href="${A}">${A}</a>\\`],
  ]) assert.equal(html(text), drawn, text);
});

// A message with every kind of block, and inline marks in each.
const EVERYTHING = '\n# Title with **bold**\r\n\r\nFirst sentence with *em* and `code`. Second at https://a.example/x?y=1 here. Third [named](https://b.example/z).\n\n' +
  '- [ ] a task with ~~gone~~ words\n- an item\n  carried on\n  1. a number\n\n> quoted **line**\n> > deeper\n\n```js\nlet a = 1;\n```\n\n' +
  BOX_TABLE + '\n\n| L | R |\n|:-|-:|\n| a \\| b | **c** |\n| short |\n\nx | y | z\n1 | 2 | 3\n\n---\n\nThe \\*end\\*.';

// The Reader's passages (drawPassages) and where each boundary in their text falls in the source.
function passages(body, options) {
  const host = new Element('div');
  format.drawPassages(host, body, doc, options);
  return host;
}
const positions = (host, body) => {
  const out = [];
  for (const node of walk(host)) {
    if (node.nodeType !== 3) continue;
    const marker = (() => { for (let at = node.parentNode; at; at = at.parentNode) if (at.className?.includes('md-marker')) return true; return false; })();
    const tail = node.parentNode?.parentNode === host && node === node.parentNode.childNodes.at(-1) && !node.data.trim() && node.parentNode.childNodes.length > 1;
    for (let k = 0; k <= node.data.length; k++) out.push({ node, k, at: format.sourcePosition(node, k), glyph: marker || tail });
  }
  return out;
};

test('a [named](link) goes to its target as written, brackets, quote marks and end punctuation in it, and shows the author\'s words', async t => {
  for (const [text, href, shown] of [
    ['[Markdown](https://en.wikipedia.org/wiki/Markdown_(disambiguation)) after', 'https://en.wikipedia.org/wiki/Markdown_(disambiguation)', 'Markdown after'],
    ["[x](https://a.example/it's) after", "https://a.example/it's", 'x after'],
    ['[x](https://a.example/p.) after', 'https://a.example/p.', 'x after'],
    ['[x](https://a.example/q?a=1,b;c!) after', 'https://a.example/q?a=1,b;c!', 'x after'],
    ['[x](https://a.example/(a)(b)) after', 'https://a.example/(a)(b)', 'x after'],
    ['([x](https://a.example/y)) after', 'https://a.example/y', '(x) after'],
  ]) {
    const host = render(text);
    assert.deepEqual([byTag(host, 'a').map(a => [a.textContent, a.href]), host.textContent], [[[shown.replace(/[()]| after/g, ''), href]], shown], text);
  }
  // A target whose brackets do not close, or with a space in it, is no named link: its address is drawn as any is.
  for (const text of ['[x](https://a.example/(b) after', '[x](https://a.example/b c)', '[x](http:a.example)', '[x](HTTP:a.example)'])
    assert.ok(!byTag(render(text), 'a').some(a => a.textContent === 'x'), text);
  // A named link to one of this Theseus's topics keeps the author's words, whether the name is known or still being read.
  const previous = globalThis.location;
  globalThis.location = new URL('https://theseus.example:5211/?topic=t1');
  const T1 = 't-' + '1'.repeat(32), T2 = 't-' + '2'.repeat(32), read = Promise.resolve('Launch plan');
  nameTopicsWith(id => (id === T1 ? 'Launch copy' : read));
  t.after(() => { globalThis.location = previous; nameTopicsWith(() => null); });
  const host = render(`see [the copy](https://theseus.example:5211/?topic=${T1}) and [the notes](https://theseus.example:5211/?topic=${T2})`);
  await read; await null;
  assert.deepEqual(byTag(host, 'a').map(a => [a.textContent, a.href, a.target]), [['the copy', `?topic=${T1}`, ''], ['the notes', `?topic=${T2}`, '']]);
});

test('the Reader\'s passages cover the whole message, with no gap or overlap, and every character maps back to its own source', () => {
  for (const body of [EVERYTHING, 'Plain words. Two sentences.', 'One', '\n\nleading blank lines\n\n', '- a\n- b', '```\nopen fence', ROLL_CALL, 'See [the *new* `plan`](https://a.example/x) now.']) {
    const host = passages(body);
    const spans = host.childNodes.map(node => [Number(node.dataset.start), Number(node.dataset.end)]);
    assert.ok(spans.length > 0, JSON.stringify(body));
    assert.equal(spans[0][0], 0, 'from the first character');
    assert.equal(spans.at(-1)[1], body.length, 'to the last');
    spans.forEach(([start, end], n) => { assert.ok(start < end, 'no empty passage'); if (n) assert.equal(start, spans[n - 1][1], 'no gap or overlap'); });
    const marks = positions(host, body);
    let last = 0;
    for (const { node, k, at, glyph } of marks) {
      assert.equal(typeof at, 'number', `a position for ${JSON.stringify(node.data)} at ${k}`);
      assert.ok(at >= last, `positions run forward: ${JSON.stringify(node.data)} at ${k} is ${at}, after ${last}`);
      last = at;
      let passage = node; while (passage.parentNode !== host) passage = passage.parentNode;
      assert.ok(at >= Number(passage.dataset.start) && at <= Number(passage.dataset.end), 'inside its own passage');
      // A [named](link) is quoted whole: its words are somewhere in what it maps to.
      const link = (() => { for (let at = node.parentNode; at; at = at.parentNode) if (at.tagName === 'A') return at; return null; })();
      if (link) { if (k === 0) assert.ok(body.slice(at, format.sourcePosition(node, node.data.length, true)).includes(node.data), `the link ${node.data} maps to its source`); }
      else if (k < node.data.length && !glyph) {
        const next = format.sourcePosition(node, k + 1);
        assert.ok(body.slice(at, next).includes(node.data[k]), `${JSON.stringify(node.data[k])} of ${JSON.stringify(node.data)} comes from ${JSON.stringify(body.slice(at, next))}`);
      }
    }
  }
  assert.deepEqual(passages('').childNodes, [], 'no words, no passages');
});

// A card's words are blocks, not passages (web/feed-passages.mjs): what lights on a card is the Reader's passages,
// read from passageSpans and found among the card's own nodes by rangeOf, so a passage lit on a card covers the
// same characters as that passage in the Reader, and quotes the same words.
test('a card lights the Reader\'s own passages: passageSpans are the Reader\'s, and each, found among a card\'s blocks, runs over exactly its own characters', () => {
  // The browser's walker over text nodes and its ranges, as rangeOf asks the card's document for them.
  doc.createTreeWalker = root => { const texts = walk(root).filter(node => node.nodeType === 3); let at = -1; return { nextNode: () => texts[++at] ?? null }; };
  doc.createRange = () => ({ setStart(node, k) { this.start = [node, k]; }, setEnd(node, k) { this.end = [node, k]; }, get collapsed() { return this.start[0] === this.end[0] && this.start[1] === this.end[1]; } });
  try {
    for (const body of ['Words before the passage. The lit passage is these words. Words after it.', EVERYTHING, 'A short message\nwith a second line, *as written*.',
      'See [the *new* `plan`](https://a.example/x) now. And after.', '- [ ] a task\n- an item with **bold** words\n\n> a quote here']) {
      const spans = format.passageSpans(body, doc);
      assert.deepEqual(spans, passages(body).childNodes.map(node => ({ start: Number(node.dataset.start), end: Number(node.dataset.end) })), `the Reader's passages: ${JSON.stringify(body)}`);
      const card = render(body);
      assert.equal(format.drawnText(card), body, 'the card knows the words it drew');
      for (const { start, end } of spans) {
        const range = format.rangeOf(card, start, end), words = body.slice(start, end);
        if (!words.trim()) continue;
        assert.ok(range, `the passage ${JSON.stringify(words)} is drawn on the card`);
        const from = format.sourcePosition(...range.start), to = format.sourcePosition(...range.end, true);
        assert.ok(from >= start && to <= end, `${JSON.stringify(words)}: the card's range stays inside the passage (${from}–${to} in ${start}–${end})`);
        // What the card leaves undrawn of the passage is markup and spacing, never a word of it.
        assert.equal(body.slice(start, from).replace(/[\s#>*`|:-]|\[ \]|\d+[.)]/g, ''), '', `nothing of ${JSON.stringify(words)} is left out before it`);
        assert.equal(body.slice(to, end).replace(/[\s#>*`|:~_-]|```\w*/g, ''), '', `nothing of ${JSON.stringify(words)} is left out after it`);
      }
    }
    // The middle sentence of three, on its card: exactly its own characters.
    const three = 'Words before the passage. The lit passage is these words. Words after it.', card = render(three);
    const middle = format.passageSpans(three, doc)[1], range = format.rangeOf(card, middle.start, middle.end);
    assert.equal(three.slice(format.sourcePosition(...range.start), format.sourcePosition(...range.end, true)), 'The lit passage is these words. ');
    assert.equal(format.rangeOf(card, three.length, three.length + 4), null, 'past its words, nothing is drawn');
  } finally { delete doc.createTreeWalker; delete doc.createRange; }
});

// A drawing of nodes as words and elements, without the blocks and passages that hold them.
const drawing = host => {
  const out = [];
  const visit = node => {
    if (node.nodeType === 3) { if (typeof out.at(-1) === 'string') out[out.length - 1] += node.data; else out.push(node.data); return; }
    const held = node.tagName === 'SPAN' && (!node.className || node.className.includes('md-p'));
    if (!held) out.push(`<${node.tagName.toLowerCase()}${node.href ? ' ' + node.href : ''}>`);
    for (const child of node.childNodes) visit(child);
    if (!held) out.push(`</${node.tagName.toLowerCase()}>`);
  };
  for (const child of host.childNodes) visit(child);
  return out.join('');
};

test('the Reader draws a paragraph as its card does: a sentence end inside a link, code or a mark cuts none of them', () => {
  for (const body of [
    '[Why? See here](https://a.example/x) after',
    '[Step one. Then two](https://a.example/x) after. And more.',
    "Read [x](https://a.example/a'b!Next) now",
    'Run `Stop. Go` now. Then more.',
    '**Stop. Go** now. Then *Wait. Here* too.',
    'First https://a.example/x. Then [b](https://b.example/y). Last.',
    '**a [b**](https://a.example/x) c. Then more.',
  ]) {
    const card = drawing(render(body)), reader = passages(body);
    assert.equal(drawing(reader), card, body);
    assert.ok(!reader.textContent.includes(']('), `${body}: no Markdown of a link is left in the Reader`);
  }
  // A paragraph's sentences are still its passages.
  assert.deepEqual(passages('One [a](https://a.example/x). Two `b`. Three **c**.').childNodes.map(node => node.textContent), ['One a. ', 'Two b. ', 'Three c.']);
});

test('a mark never opens or closes inside a link, code or an escaped mark, and holds them whole', () => {
  const cases = [
    ['**a [b**](https://a.example/x) c', [], [['b**', 'https://a.example/x']]],
    ['*see `a*b` here*', ['em:see a*b here'], []],
    ['_a [b_](https://a.example/x)_', ['em:a b_'], [['b_', 'https://a.example/x']]],
    ['~~gone [x](https://a.example/y)~~', ['s:gone x'], [['x', 'https://a.example/y']]],
    ['*a \\* b*', ['em:a * b'], []],
    // Marks inside marks still open and close at the edges of what holds them.
    ['__*a* b__', ['strong:a b', 'em:a'], []],
    ['__*a*__', ['strong:a', 'em:a'], []],
    ['_a **b_ c**', ['em:a **b'], []],
    // Code runs over a line end within a paragraph, as CommonMark reads it.
    ['a `b\nc` d', ['code:b c'], []],
  ];
  for (const [text, marks, links] of cases) {
    const host = render(text);
    const got = [all(host, n => ['EM', 'STRONG', 'S', 'CODE'].includes(n.tagName)).map(n => `${n.tagName.toLowerCase()}:${n.textContent}`).filter(mark => !mark.startsWith('code:') || text.includes('\n')),
      byTag(host, 'a').map(a => [a.textContent, a.href])];
    assert.deepEqual(got, [marks, links], text);
  }
  assert.deepEqual(texts(byTag(render('*see `a*b` here* and `x\ny` z'), 'code')), ['a*b', 'x y'], 'code holds its marks, and its line end is a space');
  assert.deepEqual(texts(byTag(render('`` `a` `` and ` b ` and `  `'), 'code')), ['`a`', 'b', '  '], 'one space comes off each end of code that has one at both, unless it is all spaces');
  // An excerpt may have cut an address at its end: it stays words there, and is a link anywhere else.
  assert.deepEqual(webLinksOf(render('**see** https://a.example/x and https://a.example/y', { partial: true })), ['https://a.example/x']);
});

test('a selection maps back to the author\'s own words: marks it covers whole, a link whole, a table as written', () => {
  const body = 'Some **bold** words and a [link](https://a.example/x) here.\n\n- [ ] task one\n- item *two*\n\n| a | b |\n|---|---|\n| 1 | 2 |';
  const host = passages(body);
  const textOf = words => walk(host).find(n => n.nodeType === 3 && n.data === words);
  const quote = (from, fromAt, to, toAt) => body.slice(format.sourcePosition(from, fromAt), format.sourcePosition(to, toAt, true));
  const bold = textOf('bold');
  assert.equal(quote(bold, 0, bold, 4), '**bold**', 'a whole bold word keeps its marks');
  assert.equal(quote(bold, 1, bold, 3), 'ol', 'part of it is its letters');
  assert.equal(quote(textOf('Some '), 0, textOf(' words and a '), 6), 'Some **bold** words');
  const link = byTag(host, 'a')[0];
  assert.equal(quote(link.childNodes[0], 1, textOf(' here.'), 5), '[link](https://a.example/x) here', 'a link a selection partly covers is taken whole');
  // So is one whose words have marks, from any word inside it.
  const marked = 'Read [the *new* plan](https://a.example/y) today.', inMarked = passages(marked);
  const word = walk(inMarked).find(n => n.nodeType === 3 && n.data === 'new');
  assert.equal(marked.slice(format.sourcePosition(word, 1), format.sourcePosition(walk(inMarked).find(n => n.nodeType === 3 && n.data === ' today.'), 6, true)), '[the *new* plan](https://a.example/y) today');
  assert.equal(marked.slice(format.sourcePosition(walk(inMarked).find(n => n.nodeType === 3 && n.data === 'Read '), 0), format.sourcePosition(word, 2, true)), 'Read [the *new* plan](https://a.example/y)');
  assert.equal(quote(textOf(' words and a '), 1, link.childNodes[0], 2), 'words and a [link](https://a.example/x)');
  const marker = byClass(host, 'md-marker')[0].childNodes[0];
  assert.equal(quote(marker, 0, textOf('task one'), 8), '- [ ] task one', 'from the box, the item as written');
  assert.equal(quote(textOf('two'), 0, textOf('two'), 3), '*two*');
  const cells = byClass(host, 'md-cell');
  assert.equal(quote(cells[0].childNodes[0], 0, cells.at(-1).childNodes[0], 1), '| a | b |\n|---|---|\n| 1 | 2 |', 'the whole table, as written');
  assert.equal(quote(cells[1].childNodes[0], 0, cells[2].childNodes[0], 1), 'b |\n|---|---|\n| 1');
  // Boundaries between nodes, as a selection of whole elements gives them.
  const strong = byTag(host, 'strong')[0];
  assert.equal(body.slice(format.sourcePosition(strong.parentNode, strong.parentNode.childNodes.indexOf(strong)), format.sourcePosition(strong.parentNode, strong.parentNode.childNodes.indexOf(strong) + 1, true)), '**bold**');
  assert.equal(format.sourcePosition(new Text('elsewhere'), 0), null, 'a node the message did not draw is nowhere in it');
});

// Inputs that cost quadratic time in a naive reader of Markdown (loom's
// tests/page_pane/test_markdown.py hostile inputs, and ours).
const HOSTILE = {
  'unclosed bold': n => '**a '.repeat(n),
  'unclosed struck': n => '~~a '.repeat(n),
  'unclosed italics': n => '*a '.repeat(n),
  'unclosed underscores': n => '_a '.repeat(n),
  // Runs of one kind that close nothing, after runs of another that open nothing: each search for an opener stops where the last one did.
  'stars before underscores': n => '*a_ '.repeat(n),
  'stars and underscores both ways': n => '*a_ _b* '.repeat(n),
  'escapes beside addresses': n => 'https://a.example/x\\_'.repeat(n),
  'link words with marks': n => '[a *b* `c`](https://a.example/x) '.repeat(n),
  backticks: n => '`'.repeat(n),
  'backtick runs': n => Array.from({ length: n }, (_, k) => '`'.repeat(1 + (k % 7)) + 'a ').join(''),
  brackets: n => '['.repeat(n),
  'link openers': n => '[a](https://'.repeat(n),
  // Whether each [ opens a link is found once, in one pass, however brackets nest or stay open around addresses.
  'unclosed brackets before addresses': n => '[see https://a.example/q?ids[]=1 '.repeat(n),
  'nested brackets around addresses, closed at the end': n => '[a https://a.example/q?x[]=1 '.repeat(n) + ']'.repeat(n) + '(https://d.example/)',
  'nested brackets closed by targets': n => '[a ['.repeat(n) + '](https://d.example/)'.repeat(2 * n),
  'links inside many open brackets': n => '['.repeat(n) + '[a](https://a.example/) '.repeat(n),
  'a link whose target holds links': n => '[a](https://a.example/'.repeat(n) + ')'.repeat(n),
  'quote markers': n => '> '.repeat(n),
  'closing brackets after an address': n => 'https://a.example/' + ')'.repeat(n),
  'addresses and topic ids': n => ('https://a.example/x t-' + 'a'.repeat(32) + ' ').repeat(n),
  'heading with a long gap': n => '# a' + ' '.repeat(n) + 'b',
  'dash row with a long gap': n => '| a | b |\n|-' + ' '.repeat(n) + 'x',
  backslashes: n => '\\'.repeat(n),
  bars: n => 'a | b | c\n'.repeat(n),
  sentences: n => 'One https://a.example/x. '.repeat(n),
  'link targets with brackets': n => '[a](https://a.example/(b)'.repeat(n),
  'brackets sharing a target that is no address': n => '['.repeat(n) + '](https://' + 'a'.repeat(n) + '%)',
  'targets that are no address, one inside another': n => '[a](https://%'.repeat(n / 4) + ')'.repeat(n / 4),
  'a long row under a narrow head': n => '| a |\n|---|\n|' + 'x|'.repeat(n) + '\n' + '|y|\n'.repeat(n),
  'a wide head over short rows': n => '|' + 'h|'.repeat(n) + '\n|' + '-|'.repeat(n) + '\n' + '|y|\n'.repeat(n),
};

// Reading addresses is the costliest step there is, so it is also counted
// apart from the work meter, at the browser's own URL: characters handed to it.
function countingAddresses(t) {
  const Real = globalThis.URL, count = { read: 0 };
  globalThis.URL = class extends Real { constructor(address, base) { count.read += String(address).length; super(address, base); } };
  t.after(() => { globalThis.URL = Real; });
  return count;
}

test('a hostile message costs work in proportion to its length', t => {
  const addresses = countingAddresses(t);
  for (const [name, make] of Object.entries(HOSTILE)) {
    const work = [], read = [];
    for (const n of [4000, 8000]) {
      const text = make(n), cards = { steps: 0 }, reader = { steps: 0 };
      addresses.read = 0;
      format.formatNodes(text, { doc, meter: cards });
      passages(text, { meter: reader });
      for (const meter of [cards, reader]) assert.ok(meter.steps > 0 && meter.steps <= 40 * text.length, `${name}: ${meter.steps} steps for ${text.length} characters`);
      assert.ok(addresses.read <= 4 * text.length, `${name}: ${addresses.read} characters read as addresses for ${text.length}`);
      work.push(cards.steps + reader.steps); read.push(addresses.read);
    }
    assert.ok(work[1] <= 2.2 * work[0], `${name}: twice the length costs ${work[1] / work[0]} times the work`);
    assert.ok(read[1] <= 2.2 * Math.max(read[0], 1), `${name}: twice the length reads ${read[1] / read[0]} times the addresses`);
  }
  // Nothing in the unclosed runs formats: the words are as written.
  for (const name of ['unclosed bold', 'unclosed struck', 'brackets', 'link openers']) assert.equal(render(HOSTILE[name](50)).textContent, HOSTILE[name](50), name);
});

test('a table that runs wider than its box fades at the edge it scrolls toward, on scroll and on resize, with no timer', t => {
  const observed = [], unobserved = [], timers = [];
  let notify;
  const previous = { ResizeObserver: globalThis.ResizeObserver, setTimeout: globalThis.setTimeout, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.ResizeObserver = class { constructor(fn) { notify = fn; } observe(node) { observed.push(node); } unobserve(node) { unobserved.push(node); } };
  globalThis.setTimeout = (...args) => { timers.push(args); return 0; };
  globalThis.requestAnimationFrame = (...args) => { timers.push(args); return 0; };
  t.after(() => Object.assign(globalThis, previous));
  const host = render('| a | b |\n|---|---|\n| 1 | 2 |\n\n┌─┐\n│x│\n└─┘');
  const [wrap] = byClass(host, 'md-table-wrap'), [box] = byClass(host, 'md-box');
  assert.ok(observed.includes(wrap) && observed.includes(byTag(wrap, 'table')[0]), 'the box and what it holds are watched for size');
  assert.ok(observed.includes(box), 'a drawn table too');
  const edges = node => ['md-more-left', 'md-more-right'].filter(name => node.classList.contains(name));
  Object.assign(wrap, { clientWidth: 300, scrollWidth: 300 });
  notify([{ target: wrap }]);
  assert.deepEqual(edges(wrap), [], 'a table that fits does not fade');
  Object.assign(wrap, { clientWidth: 300, scrollWidth: 900 });
  notify([{ target: byTag(wrap, 'table')[0] }]);
  assert.deepEqual(edges(wrap), ['md-more-right'], 'wider than its box: the right edge fades');
  wrap.scrollLeft = 200;
  for (const fn of wrap.handlers.scroll) fn({});
  assert.deepEqual(edges(wrap), ['md-more-left', 'md-more-right'], 'scrolled part way: both edges');
  wrap.scrollLeft = 600;
  for (const fn of wrap.handlers.scroll) fn({});
  assert.deepEqual(edges(wrap), ['md-more-left'], 'scrolled to the end: the left edge only');
  wrap.isConnected = false;
  notify([{ target: wrap }]);
  assert.ok(unobserved.includes(wrap), 'a table no longer on the page is let go');
  assert.deepEqual(timers, [], 'no timer or frame is asked for');
});

// Every kind of link to one of this Theseus's places opens here, as it did
// before a message's words were formatted (docs/links.md): in every block
// formatting draws, on a card and in the Reader alike, written as an address,
// as a [named](link) or as a topic's bare id. A click hands the page's opener
// the place and keeps the browser from following the link; a click with a
// modifier is left to the browser; and no click reaches the card or passage
// around it. A link elsewhere opens in a new tab and never the opener.
test('every kind of in-app link opens here from every block formatting draws, on a card and in the Reader', t => {
  const O = 'https://theseus.example:5211', T1 = 't-' + 'a'.repeat(32), previous = globalThis.location;
  globalThis.location = new URL(O + '/?topic=t1');
  const opened = [];
  openLinksWith((route, title) => opened.push(route));
  nameTopicsWith(id => (id === T1 ? 'Launch copy' : null));
  t.after(() => { globalThis.location = previous; openLinksWith(null); nameTopicsWith(() => null); });
  const PLACES = [
    ['a topic', '/?topic=t1', { kind: 'topic', id: 't1' }],
    ['a message', '/?topic=t1&message=m-1', { kind: 'topic', id: 't1', message: 'm-1' }],
    ["a topic's Notebook page as it stands", '/?topic=t1&page=n-1', { kind: 'topic', id: 't1', page: 'n-1' }],
    ["a topic's Notebook page at a revision", '/?topic=t1&page=n-1&revision=2', { kind: 'topic', id: 't1', page: 'n-1', revision: '2' }],
    ["an outcome's Notebook page as it stands", '/?workspace=w1&page=notebook-linked-plan', { kind: 'workspace', id: 'w1', page: 'notebook-linked-plan' }],
    ["an outcome's Notebook page at a revision", '/?workspace=w1&page=n-2&revision=1', { kind: 'workspace', id: 'w1', page: 'n-2', revision: '1' }],
    ['an outcome', '/?workspace=w1', { kind: 'workspace', id: 'w1' }],
    ["an outcome's conversation", '/?conversation=w1', { kind: 'conversation', id: 'w1' }],
    ["an outcome's pipeline", '/?pipeline=w1', { kind: 'pipeline', id: 'w1' }],
    ['a pipeline item', '/?pipeline=w1&item=24', { kind: 'item', id: 'w1', item: '24' }],
  ];
  const LINKS = [
    ...PLACES.map(([what, path, route]) => [`${what}, by its address`, O + path, route]),
    ...PLACES.map(([what, path, route]) => [`${what}, as a [named](link)`, `[the place](${O + path})`, route]),
    ["a topic's bare id", T1, { kind: 'topic', id: T1 }],
  ];
  const ELSEWHERE = 'https://elsewhere.example/x';
  // Each block formatting draws, with the link in it, and how to find that block's node: in the
  // Reader a paragraph is drawn as its sentences, each a passage of its own.
  const inside = (node, test) => { for (let at = node.parentNode; at; at = at.parentNode) if (test(at)) return true; return false; };
  const has = name => node => node.className?.split?.(' ').includes(name);
  const BLOCKS = [
    ['a paragraph', link => `The plan: ${link} as it stands, or ${ELSEWHERE} elsewhere.`, node => has('md-p')(node) || (node.tagName === 'SPAN' && !node.className && 'start' in node.dataset)],
    ['a list item', link => `- first\n- the plan: ${link} as it stands, or ${ELSEWHERE} elsewhere`, has('md-item-words')],
    ['a numbered item', link => `1. the plan: ${link} as it stands, or ${ELSEWHERE} elsewhere`, has('md-item-words')],
    ['a task item', link => `- [ ] the plan: ${link} as it stands, or ${ELSEWHERE} elsewhere`, has('md-item-words')],
    ['a heading', link => `## The plan: ${link} as it stands, or ${ELSEWHERE} elsewhere`, has('md-heading')],
    ['a table cell', link => `| what | where |\n| --- | --- |\n| plan | ${link} as it stands, or ${ELSEWHERE} elsewhere |`, node => node.tagName === 'TD'],
    ["an agent's table cell", link => `what | where | when\nplan | ${link} as it stands, or ${ELSEWHERE} elsewhere | now`, node => node.tagName === 'TD'],
    ['a quote', link => `> The plan: ${link} as it stands, or ${ELSEWHERE} elsewhere.`, has('md-quote')],
    ['a quote past nine deep, whose words are one paragraph', link => `${'> '.repeat(10)}The plan: ${link} as it stands, or ${ELSEWHERE} elsewhere.`, has('md-quote')],
    ['a list in a quote', link => `> - the plan: ${link} as it stands, or ${ELSEWHERE} elsewhere`, node => has('md-item-words')(node) && inside(node, has('md-quote'))],
    ['bold words', link => `**The plan: ${link} as it stands, or ${ELSEWHERE} elsewhere.**`, node => node.tagName === 'STRONG'],
  ];
  const press = (a, fields = {}) => {
    const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, stopped: false, prevented: false,
      stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; }, ...fields };
    for (const fn of a.handlers.click ?? []) fn(event);
    return event;
  };
  for (const [what, link, route] of LINKS) {
    // As the link was drawn before its words were formatted, where it can be: the place its anchor opened.
    const plain = link.startsWith('[') ? null : wordNodes(link, { doc }).find(node => node.tagName === 'A');
    if (plain) { opened.length = 0; press(plain); assert.deepEqual(opened, [route], `${what}: unformatted, it opens ${JSON.stringify(route)}`); }
    for (const [block, write, held] of BLOCKS) {
      for (const [where, host] of [['card', render(write(link))], ['Reader', passages(write(link))]]) {
        const at = `${what}, in ${block}, in the ${where}`;
        const anchors = byTag(host, 'a');
        assert.equal(anchors.length, 2, `${at}: the link and the address elsewhere are links`);
        const [a, away] = anchors;
        assert.ok(inside(a, held) && inside(away, held), `${at}: drawn in its block`);
        assert.deepEqual([a.href, a.target, a.rel], [routeHref(route), '', ''], `${at}: a link to this Theseus's place, opened here`);
        assert.deepEqual([away.href, away.target, away.rel], [ELSEWHERE, '_blank', 'noopener noreferrer'], `${at}: elsewhere opens in a new tab`);
        opened.length = 0;
        const click = press(a);
        assert.deepEqual(opened, [route], `${at}: a click opens the place here`);
        assert.deepEqual([click.prevented, click.stopped], [true, true], `${at}: the browser does not follow it, and the card or passage around it is not pressed`);
        opened.length = 0;
        const modified = press(a, { metaKey: true }), other = press(away);
        assert.deepEqual(opened, [], `${at}: a click with a modifier, or on a link elsewhere, opens nothing here`);
        assert.deepEqual([modified.prevented, modified.stopped, other.prevented, other.stopped], [false, true, false, true], `${at}: the browser follows those, and nothing around them is pressed`);
      }
    }
  }
});

// The Reader draws a page's or a message's plain words as they were written,
// whitespace at the end aside, as a Notebook page's link opens it.
test('the Reader draws plain words as written, whitespace at the end aside, and its passages still cover all of them', () => {
  for (const body of ['Ship on Monday.\nDan reviews the notes.\n', 'The linked page, revised.', 'First line\nsecond line\n\nA new paragraph. Two sentences.\n\n', 'One\n']) {
    const host = passages(body);
    assert.equal(host.textContent, body.trimEnd(), JSON.stringify(body));
    assert.deepEqual([host.childNodes[0].dataset.start, host.childNodes.at(-1).dataset.end], ['0', String(body.length)], JSON.stringify(body));
  }
});

test('fence copy is opt-in, preserves payload and quote mapping, and excludes inline code and box tables', () => {
  const body = '> ~~~~ text\r\n> \t  α <tag> & `literal`  \r\n> \r\n> end\r\n> ~~~~\r\n\r\nAfter `inline`.';
  assert.equal(byClass(render(body), 'fence-copy').length, 0);
  const host = render(body, { copyFences: true });
  const buttons = byClass(host, 'fence-copy');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, '', 'control labels never enter selection or notebook cursor mapping');
  assert.equal(byClass(host, 'md-pre')[0].textContent, '\t  α <tag> & `literal`  \n\nend');
  assert.equal(host.textContent, render(body).textContent);
  const code = byClass(host, 'md-pre')[0], text = code.childNodes[0];
  const oldCode = byClass(render(body), 'md-pre')[0];
  for (let n = 0; n <= text.data.length; n++) {
    for (const end of [false, true]) assert.equal(format.sourcePosition(text, n, end), format.sourcePosition(oldCode.childNodes[0], n, end));
  }
  assert.equal(byClass(render(BOX_TABLE, { copyFences: true }), 'fence-copy').length, 0);
});

test('a Copy button inside inline code leaves both backticks in the quoted range', () => {
  const body = 'Before `exact words` after.';
  const host = doc.createElement('article');
  host.querySelectorAll = selector => byClass(host, selector.slice(1));
  format.drawPassages(host, body, doc, { copyFences: true });
  const code = byClass(host, 'md-code')[0], words = code.childNodes[0];
  assert.equal(byClass(code, 'inline-code-copy').length, 1);
  const start = format.sourcePosition(words, 0);
  const end = format.sourcePosition(words, words.data.length, true);
  assert.equal(body.slice(start, end), '`exact words`');
});

test('linked code has Copy outside its link and keeps one atomic source range', () => {
  const href = 'https://example.test/task';
  const label = '[Run `npm test` and `npm lint`](' + href + ')';
  const body = 'Before ' + label + ' after.';
  for (const editableCode of [false, true]) {
    const host = render(body, { copyFences: true, editableCode });
    const [link] = byTag(host, 'a'), codes = byClass(link, 'md-code');
    assert.equal(link.href, href);
    assert.deepEqual(texts(codes), ['npm test', 'npm lint']);
    assert.ok(codes.every(code => code.classList.contains('inline-code-linked') && !code.handlers.click));
    assert.equal(byTag(link, 'button').length, 0);
    const buttons = byClass(host, 'inline-code-copy');
    assert.equal(buttons.length, 2);
    assert.ok(buttons.every(button => button.attributes['aria-label'] === 'Copy' &&
      button.dataset.linkedCode === '' && button.parentNode === link.nextSibling));
    for (const code of codes) {
      const words = code.childNodes[0];
      assert.equal(body.slice(format.sourcePosition(words, 1), format.sourcePosition(words, 2, true)), label);
    }
    assert.equal(format.sourcePosition(link.nextSibling, 0), body.indexOf(label) + label.length);
  }
});

test('a linked Copy overlay fits inside the preview without covering its code when a side is free', () => {
  const clip = { top: 30, bottom: 100, left: 0, right: 160 };
  const button = { dataset: { linkedCode: '' } };
  const style = { width: '20px', height: '20px', direction: 'ltr', overflowY: 'hidden' };
  const edge = { getBoundingClientRect: () => clip };
  let words = { top: 31, bottom: 47, left: 100, right: 135, width: 35, height: 16 };
  const code = {
    classList: { contains: name => name === 'md-code' },
    ownerDocument: { defaultView: { getComputedStyle: () => style } },
    closest: () => edge,
    getClientRects: () => [words],
  };
  assert.deepEqual(feedCopyBounds(code, button), { left: 135, right: 155, top: 30, bottom: 50 });
  words = { ...words, left: 125, right: 160 };
  assert.deepEqual(feedCopyBounds(code, button), { left: 140, right: 160, top: 47, bottom: 67 });
  words = { ...words, top: 60, bottom: 76 };
  assert.deepEqual(feedCopyBounds(code, button), { left: 140, right: 160, top: 40, bottom: 60 });
});

test('only a terminated closing line proves a fence complete in an excerpt, including quoted fences', () => {
  for (const marker of ['```', '~~~~']) {
    for (const quote of ['', '> ']) {
      const lines = [marker, 'one', marker].map(line => quote + line).join('\n');
      assert.equal(byClass(render(lines, { partial: true, copyFences: true }), 'fence-copy').length, 0, 'last delimiter may be a truncated non-closing line');
      assert.equal(byClass(render(lines + '\n', { partial: true, copyFences: true }), 'fence-copy').length, 1);
      assert.equal(byClass(render(lines, { copyFences: true }), 'fence-copy').length, 1);
      assert.equal(byClass(render(quote + marker + '\n' + quote + 'one', { partial: true, copyFences: true }), 'fence-copy').length, 0);
      assert.equal(byClass(render(quote + marker + '\n' + quote + 'one', { copyFences: true }), 'fence-copy').length, 1);
    }
  }
  assert.equal(byClass(render('```\n```', { copyFences: true }), 'fence-copy').length, 1, 'empty fence');
});


test('a URL written directly after a fence opener stays visible and copyable, including in a quote', () => {
  const url = 'https://discord.com/channels/123/456/789';
  for (const prefix of ['', '> ']) {
    const body = [prefix + '```' + url, prefix + '```'].join('\n');
    const host = render(body, { copyFences: true });
    assert.equal(byClass(host, 'md-pre')[0].textContent, url);
    assert.equal(byClass(host, 'fence-copy').length, 1);
  }
  assert.equal(byClass(render('```javascript\nconst x = 1;\n```'), 'md-pre')[0].textContent, 'const x = 1;');
});

test('fenced text stays visible and copyable in all four newline arrangements', () => {
  for (const payload of ['hixie https://discord.com/channels/123/456/789', 'two words', 'hixie', 'say `hi` aloud']) {
    for (const marker of ['```', '~~~~']) for (const first of ['', '\n']) for (const last of ['', '\n']) {
      for (const quote of ['', '> ']) for (const eol of ['\n', '\r\n']) {
        const raw = marker + first + payload + last + marker;
        const body = raw.split('\n').map(line => quote + line).join(eol);
        const host = render(body, { copyFences: true }), blocks = format.parseBlocks(body);
        const code = byClass(host, 'md-pre')[0];
        assert.equal(code?.textContent, payload, JSON.stringify(body));
        assert.equal(byClass(host, 'fence-copy').length, 1, JSON.stringify(body));
        assert.equal(host.textContent, payload, 'neither delimiter nor control labels enter copied text');
        const block = quote ? blocks[0].blocks[0] : blocks[0];
        for (let k = 0; k < payload.length; k++) assert.equal(body[block.words.pos(k)], payload[k], 'each character retains its source position');
        const text = code.childNodes[0];
        assert.equal(format.sourcePosition(text, 0), 0, 'whole selection includes opening fence/quote');
        assert.equal(format.sourcePosition(text, payload.length, true), body.length, 'whole selection includes closing fence');
        assert.equal(byClass(render(body, { copyFences: true, partial: true }), 'fence-copy').length, 0, 'an excerpt may cut the closing line');
        assert.equal(byClass(render(body + eol, { copyFences: true, partial: true }), 'fence-copy').length, 1, 'terminated closer proves completeness');
      }
    }
  }
});

test('compact fence boundaries preserve whitespace, language info, longer delimiters and following prose', () => {
  const cases = [
    ['```  two words  ```\nafter', '  two words  ', ''],
    ['```\n  two words  ```\nafter', '  two words  ', ''],
    ['```py title\nx```\nafter', 'x', 'py'],
    ['```\nsee ```x``` done```\nafter', 'see ```x``` done', ''],
    ['~~~py ~~~ extra\ncode\n~~~\nafter', 'code', 'py'],
    ['```python\n```', 'python', ''],
    ['```python\n\n```', '', 'python'],
    ['```hixie https://example.com\nmore\n```', 'hixie https://example.com\nmore', ''],
    ['```say `hi` https://example.com\nmore\n```', 'say `hi` https://example.com\nmore', ''],
    ['````two ``` literal````', 'two ``` literal', ''],
    ['````\ntwo```\nend````', 'two```\nend', ''],
    ['~~~\ntwo```\nend~~~', 'two```\nend', ''],
    ['```\ntwo```suffix\nend```', 'two```suffix\nend', ''],
  ];
  for (const [body, expected, lang] of cases) {
    const host = render(body, { copyFences: true });
    const block = byClass(host, 'md-pre')[0];
    assert.equal(block?.textContent, expected, body);
    assert.equal(block.dataset.lang ?? '', lang, body);
    if (body.endsWith('\nafter')) assert.deepEqual(texts(byClass(host, 'md-p')), ['after']);
  }
  for (const body of ['```code``` here\nmore', 'before ```code```', '`code`', '``code``']) {
    assert.equal(byClass(render(body, { copyFences: true }), 'fence-copy').length, 0, body);
  }
});

test('two inline pairs stay inline and a pasted pair inside a fence stays literal', () => {
  const pair = '```npm i```';
  const inline = render(pair + ' then ```npm test```', { copyFences: true });
  assert.equal(byClass(inline, 'fence-copy').length, 0);
  assert.equal(inline.textContent, 'npm i then npm test');
  const paste = 'user: ' + pair + '\nnext line';
  const message = render('Pasted:\n\n```\n' + paste + '\n```\n\nThat is all.', { copyFences: true });
  assert.deepEqual(texts(byClass(message, 'md-pre')), [paste]);
  assert.deepEqual(texts(byClass(message, 'md-p')), ['Pasted:', 'That is all.']);
});

// Words a person had read that its agent author's edit took away (item 614, docs/message-edit.md): struck through
// where they stood, on the card (formatWords) and in the Reader (drawPassages), in a <del> placed at that one place, so
// every position the drawn words know is as it was and nothing a selection or a quote reads holds the struck words.
test('struck words sit where they stood, spaced from the words beside them, and leave every position as it was', () => {
  const struckOf = host => byClass(host, 'struck-words').map(node => [node.tagName, node.textContent]);
  for (const [body, cuts, shown] of [
    ['Built on release 86, the checks are green.', [{ at: 17, words: '85' }], 'Built on release 85 86, the checks are green.'],
    ['New words here', [{ at: 0, words: 'Old' }], 'Old New words here'],
    ['ship it', [{ at: 7, words: 'now' }], 'ship it now'],
    ['uno two tres', [{ at: 0, words: 'one' }, { at: 8, words: 'three' }], 'one uno two three tres'],
    ['**Release 86** is out', [{ at: 10, words: '85' }], 'Release 85 86 is out'],
    ['- first\n- release 86 lands', [{ at: 18, words: '85' }], '•first•release 85 86 lands'],
  ]) {
    const plain = render(body), card = render(body, { struck: cuts });
    assert.deepEqual(struckOf(plain), [], `nothing struck without cuts: ${body}`);
    assert.equal(card.textContent, shown, `the card: ${body}`);
    assert.deepEqual(struckOf(card), cuts.map(cut => ['DEL', cut.words]));
    assert.equal(format.drawnText(card), body, 'the card still drew the new words');
    // Every character of the new words maps where it did before the strike, and the struck words map to their one place.
    const places = host => walk(host).filter(node => node.nodeType === 3 && !byClass(host, 'struck-words').some(del => del.childNodes.includes(node)) && node.data.trim())
      .flatMap(node => [...node.data].map((_, k) => format.sourcePosition(node, k)));
    assert.deepEqual(places(card).filter((_, k, all) => all.indexOf(_) === k), places(plain).filter((_, k, all) => all.indexOf(_) === k), `positions: ${body}`);
    for (const [k, del] of byClass(card, 'struck-words').entries()) {
      const at = [...cuts].sort((a, b) => b.at - a.at).reverse()[k].at;
      assert.equal(format.sourcePosition(del.childNodes[0], 1), at, 'the struck words are at their one place');
      assert.equal(del.attributes['aria-description'], 'Words you read before the author changed them');
    }
    // The Reader's passages cover the same spans with or without the strike.
    const reader = passages(body, { struck: cuts }), before = passages(body);
    assert.deepEqual(reader.childNodes.map(node => [node.dataset.start, node.dataset.end]), before.childNodes.map(node => [node.dataset.start, node.dataset.end]));
    assert.deepEqual(struckOf(reader), cuts.map(cut => ['DEL', cut.words]), `the Reader: ${body}`);
  }
});

test('a quote over struck words takes the new words only', () => {
  doc.createTreeWalker = root => { const texts = walk(root).filter(node => node.nodeType === 3); let at = -1; return { nextNode: () => texts[++at] ?? null }; };
  doc.createRange = () => ({ setStart(node, k) { this.start = [node, k]; }, setEnd(node, k) { this.end = [node, k]; }, get collapsed() { return this.start[0] === this.end[0] && this.start[1] === this.end[1]; } });
  try {
    const body = 'Built on release 86, the checks are green.', card = render(body, { struck: [{ at: 17, words: '85' }] });
    const range = format.rangeOf(card, 0, body.length);
    assert.equal(body.slice(format.sourcePosition(...range.start), format.sourcePosition(...range.end, true)), body);
    assert.ok(!byClass(card, 'struck-words')[0].childNodes.includes(range.start[0]), 'the range starts in the new words');
  } finally { delete doc.createTreeWalker; delete doc.createRange; }
});

// A card cut off at its excerpt reads on in place (web/card-scroll.mjs): lit, it becomes a box holding the whole
// message, and Show full grows it to the whole. Either way the words drawn are the whole message's, so the struck
// words are the whole message's too, from its source (docs/message-edit.md, "Words struck through"): the excerpt's
// struck words alone would leave a change past the excerpt drawn whole.
test('a card read on in place, or shown full, strikes what the whole message took away, and nothing for a reader who had not read it', async () => {
  const excerpt = 'Built on release 86, the checks', whole = 'Built on release 86, the checks are green. Ends on 86.';
  const cuts = [{ at: 17, words: '85' }, { at: whole.length - 3, words: '85' }], struckWhole = 'Built on release 85 86, the checks are green. Ends on 85 86.';
  const cardOf = () => {
    const card = new Element('div'), preview = new Element('span'), cue = new Element('span');
    preview.className = 'message-preview'; cue.className = 'message-preview-cue';
    card.append(preview, cue);
    format.formatWords(preview, excerpt, { partial: true, copyFences: 'feed', revision: 2, struck: [cuts[0]] });
    Object.assign(card, { scrollTop: 0, scrollHeight: 300, clientHeight: 150, getBoundingClientRect: () => ({ top: 0, height: 150 }),
      querySelector: selector => ({ ':scope > .message-preview': preview, ':scope > .message-preview-cue': cue })[selector] ?? null });
    preview.getBoundingClientRect = () => ({ top: 10, height: 100 });
    return { card, preview };
  };
  const visible = node => node.nodeType === 3 ? node.data : node.classList?.contains('sr-only') ? '' : node.childNodes.map(visible).join('');
  const struckOf = host => byClass(host, 'struck-words').map(visible);
  const sourceFor = struck => ({ source_ref: { kind: 'message', id: 'm' }, body: whole, revision: 2, struck });
  const cut = { id: 'm', preview: true, body: excerpt, revision: 2, struck: { revision: 1, cuts: [cuts[0]] } };
  for (const [name, struck, shown, words] of [['had read it', { revision: 1, cuts }, struckWhole, ['85', '85']], ['had not read it', null, whole, []]]) {
    // Lit: the whole message, read from its source, in a box that scrolls in place.
    const lit = cardOf();
    assert.equal(await new CardScroll({ read: async () => sourceFor(struck) }).expand(lit.card, cut), true, name);
    assert.equal(lit.card.dataset.whole, 'shown', name);
    assert.deepEqual([visible(lit.preview), struckOf(lit.preview)], [shown, words], `lit, ${name}`);
    assert.equal(format.drawnText(lit.preview), whole, `lit, ${name}: the new words are what is drawn`);
    // Show full on the cut-off card: the same.
    const full = cardOf();
    assert.equal(await new CardScroll({ read: async () => sourceFor(struck) }).showFull(full.card, cut), true, name);
    assert.deepEqual([visible(full.preview), struckOf(full.preview)], [shown, words], `shown full, ${name}`);
    // Show full on a card that holds its whole message (no excerpt): its own item's struck words, with no read.
    const tall = cardOf();
    const own = new CardScroll({ read: async () => { throw Error('a whole card is not read again'); } });
    assert.equal(await own.showFull(tall.card, { id: 'm', preview: false, body: whole, revision: 2, struck }), true, name);
    assert.deepEqual([visible(tall.preview), struckOf(tall.preview)], [shown, words], `a whole card shown full, ${name}`);
  }
});

test('867 Notebook hidden lines preserve Reader source offsets and do not hide ordinary message examples',()=>{
 const line='<!-- theseus-card: {"id":"c-11111111111111111111111111111111","aliases":[],"color":"blue"} -->';
 for(const newline of ['\n','\r\n']){
  const body=['## First','',line,'','Before words.','','## Second','','After words.'].join(newline);
  const host=passages(body,{notebook:true});assert.doesNotMatch(host.textContent,/theseus-card|aliases/);
  for(const word of ['Before words.','After words.']){
   const node=walk(host).find(n=>n.nodeType===3&&n.data.includes(word));assert.ok(node);
   const start=format.sourcePosition(node,node.data.indexOf(word)),end=format.sourcePosition(node,node.data.indexOf(word)+word.length,true);
   assert.equal(body.slice(start,end),word);
  }
  assert.match(passages(body).textContent,/theseus-card/);
  assert.equal(passages(line,{notebook:true}).textContent,'');
 }
});

test('962 a Notebook literal title retains its marks and link text while joining the card source', () => {
  const title = '**Literal** [label](https://example.test/)', heading = '## ' + title;
  const label = format.literalWords(new Element('span'), title, 4);
  const body = render('Body paragraph.', { revision: 4 }), row = new Element('li');
  row.append(label, body);
  format.composeFormattedWords(row, heading + '\n\nBody paragraph.', 4,
    [{ node: label, offset: 3, start: 0, end: heading.length }, { node: body, offset: heading.length + 2 }]);
  assert.equal(label.textContent, title);
  assert.deepEqual(webLinksOf(label), []);
  assert.equal(byTag(label, 'strong').length, 0);
  assert.equal(format.sourcePosition(label.childNodes[0], 0), 0);
  assert.equal(format.sourcePosition(label.childNodes[0], title.length, true), heading.length);
  assert.equal(format.drawnRevision(row), 4);
});

for(const historical of [false,true])test(`1025 ${historical?'historical':'new'} reason gets one reply mark, exact reason/prose and source offsets`,()=>{
 const reason='The whole assignment. 🪴',own='These are **my words**.';
 const body=(historical?'Reply without a quote:\n\n':'')+'> '+reason+'\n\n'+own;
 for(const reader of [false,true]){
  const host=new Element('span'),options={replyBasis:{reason},agentReply:true};
  if(reader)format.drawPassages(host,body,doc,options);else format.formatWords(host,body,options);
  const marks=byClass(host,'reply-basis-mark');assert.equal(marks.length,1);
  assert.equal(marks[0].attributes.role,'img');assert.equal(marks[0].attributes['aria-label'],'Reply without a quote: '+reason);assert.equal(marks[0].title,'');
  assert.equal(byClass(host,'md-quote')[0].textContent,reason);assert.doesNotMatch(host.textContent,/Reply without a quote:/);assert.equal(format.drawnText(host),body);
  const text=walk(host).find(n=>n.nodeType===3&&n.data.includes('These are'));
  const start=format.sourcePosition(text,0),end=format.sourcePosition(text,'These are '.length,true);assert.equal(body.slice(start,end),'These are ');
 }
});
test('1025 ordinary prose, Notebook examples and quoted replies retain their words without a reason mark',()=>{
 for(const [body,options] of [
  ['Reply without a quote:\n\n> Example\n\nOwn words.',{}],
  ['Reply without a quote: literal words.',{replyBasis:null,agentReply:false}],
  ['Example:\n\nReply without a quote:\n\n> Example',{replyBasis:null,agentReply:true}],
  ['> Quoted source.\n\nOwn answer.',{replyBasis:{excerpt:'Quoted source.'},agentReply:true}],
 ]){const host=render(body,options);assert.equal(byClass(host,'reply-basis-mark').length,0);assert.equal(format.drawnText(host),body);assert.ok(host.textContent.includes(body.includes('Quoted source.')?'Quoted source.':'Reply without a quote:'));}
});

test('1025 historical fallback retains reason and full-source selection boundary without current basis metadata',()=>{
 const body='Reply without a quote:\n\n> Historical reason.\n\nOwn words.';
 for(const reader of [false,true]){const host=new Element('span');if(reader)format.drawPassages(host,body,doc,{replyBasis:null,agentReply:true});else format.formatWords(host,body,{replyBasis:null,agentReply:true});
 const marker=byClass(host,'reply-basis-mark')[0];assert.ok(marker);assert.equal(marker.attributes['aria-label'],'Reply without a quote: Historical reason.');assert.equal(format.sourcePosition(host,0),0);assert.equal(format.sourcePosition(marker,0),0);assert.equal(format.drawnText(host),body);}
});

test('1025 reading on, showing full and preference redraw retain the source reason and exact raw words', async()=>{
 const body='Reply without a quote:\n\n> Exact source reason.\n\nOwn answer.',basis={reason:'Exact source reason.'};
 for(const mode of ['expand','showFull']){
  const card=new Element('div'),preview=new Element('span'),cue=new Element('span');preview.className='message-preview';cue.className='message-preview-cue';card.append(preview,cue);
  Object.assign(card,{scrollTop:0,scrollHeight:300,clientHeight:150,getBoundingClientRect:()=>({top:0,height:150}),querySelector:selector=>({':scope > .message-preview':preview,':scope > .message-preview-cue':cue})[selector]??null});preview.getBoundingClientRect=()=>({top:10,height:100});
  const scroll=new CardScroll({read:async()=>({source_ref:{kind:'message',id:'m'},body,revision:2,reply_basis:basis})});
  assert.equal(await scroll[mode](card,{id:'m',preview:true,body:'Cut excerpt',author_kind:'agent',reply_to:'parent',reply_basis:{reason:'Stale excerpt reason.'}}),true);
  assert.equal(byClass(preview,'reply-basis-mark')[0].attributes['aria-label'],'Reply without a quote: Exact source reason.');assert.equal(format.drawnText(preview),body);
  format.redrawMessageWords(preview,[]);assert.equal(byClass(preview,'reply-basis-mark').length,1);assert.doesNotMatch(preview.textContent,/Reply without a quote:/);assert.equal(format.drawnText(preview),body);
  scroll.forget('m');assert.equal(scroll.bases.has('m'),false);
 }
});

test('cover fragment parsing identifies linked cells and preserves Markdown source ranges', () => {
  const source = [
    '🌱 Evidence',
    '',
    '| Item | Evidence |',
    '| --- | --- |',
    '| 29 gaps | [12 of 29 **gaps**](#the-29-gaps) |',
    '| Sources | **[Linked \\| notes](<#notes-%E2%9C%93>)** and [map](#map) |',
    '',
    '## The 29 gaps',
  ].join('\r\n');
  const parsed = format.parseBlocks(source, { coverFragments: true });
  const table = parsed.find(block => block.kind === 'table');
  assert.deepEqual(table.rows.map(row => row.fragmentLinks.map(cell => cell.map(link => ({
    ...link, source: source.slice(link.start, link.end),
  })))), [
    [[], [{ fragment: 'the-29-gaps', label: '12 of 29 **gaps**',
      start: source.indexOf('[12'), end: source.indexOf('gaps) |') + 'gaps)'.length,
      source: '[12 of 29 **gaps**](#the-29-gaps)' }]],
    [[], [
      { fragment: 'notes-%E2%9C%93', label: 'Linked | notes', start: source.indexOf('[Linked'),
        end: source.indexOf('>)**') + 2, source: '[Linked \\| notes](<#notes-%E2%9C%93>)' },
      { fragment: 'map', label: 'map', start: source.indexOf('[map]'),
        end: source.indexOf('[map]') + '[map](#map)'.length, source: '[map](#map)' },
    ]],
  ]);
  const ordinary = format.parseBlocks(source).find(block => block.kind === 'table');
  assert.ok(ordinary.rows.every(row => !Object.hasOwn(row, 'fragmentLinks')));
  assert.deepEqual(webLinksOf(render(source)), []);
  assert.match(render(source).textContent, /\[12 of 29 gaps\]\(#the-29-gaps\)/);
});

test('cover fragment parsing follows the Markdown link boundaries', () => {
  const source = [
    '| Evidence | Notes |',
    '| --- | --- |',
    '| \\[escaped](#hidden) and \x60[sample](#code)\x60 | [bare hash](#) |',
    '| [outside](https://example.test/#page) | [no heading](<#has a space>) |',
    '| [outer [inside](#inner)](#outer) | [town](#café) |',
    '',
    '[paragraph](#outside-table)',
  ].join('\n');
  const blocks = format.parseBlocks(source, { coverFragments: true });
  assert.deepEqual(blocks[0].rows.map(row => row.fragmentLinks.map(cell => cell.map(link => link.fragment))),
    [[[], []], [[], []], [['inner'], ['café']]]);
  assert.equal(Object.hasOwn(blocks.at(-1), 'fragmentLinks'), false);
  assert.deepEqual(webLinksOf(render(source)), ['outside']);
});

test('rendered carets round-trip through the source map without borrowing quote delimiters', () => {
  doc.createRange = () => ({
    setStart(node, k) { this.start = [node, k]; }, setEnd(node, k) { this.end = [node, k]; },
    get collapsed() { return this.start[0] === this.end[0] && this.start[1] === this.end[1]; }
  });
  try {
    for (const [body, words] of [
      ['**bold** and *more*', 'bold'], ['**bold** and *more*', 'more'],
      ['# Header\n\n- sample', 'Header'], ['# Header\n\n- sample', 'sample'],
      ['> line with `code`', 'code'], ['an 😀 emoji', 'an 😀 emoji'], ['> first\n> second', 'second'],
      ['Head | Side\n---|---\nBlue | Gold', 'Gold'],
      ['```text\r\nline\r\n```', 'line'],
    ]) {
      const host = render(body), from = body.indexOf(words);
      for (let at = from; at <= from + words.length; at++) {
        const range = format.caretRangeOf(host, at);
        assert.ok(range.collapsed);
        assert.equal(format.caretPosition(...range.start), at, body + ' at ' + at);
      }
    }
    const body = 'Try [the **new** plan](https://example.org) now', host = render(body);
    const link = byTag(host, 'a')[0], {start, end} = format.atomicLinkSpan(link);
    assert.equal(body.slice(start, end), '[the **new** plan](https://example.org)');
    for (let at = start; at <= end; at++) {
      const range = format.caretRangeOf(host, at);
      assert.ok(range.collapsed);
      assert.ok(!walk(link).includes(range.start[0]));
      assert.equal(format.sourcePosition(...range.start), at === end ? end : start);
    }
    const empty = render('');
    assert.deepEqual(format.caretRangeOf(empty, 0).start, [empty, 0]);
  } finally { delete doc.createRange; }
});

test('bare IDs batch across cards, paint only after resolution and quote the written spelling', async t => {
  const links = await import('../web/links.mjs');
  const before = globalThis.location;
  globalThis.location = new URL('https://example.test/?topic=t1');
  t.after(() => { globalThis.location = before; links.resolveIdsWith(null); openLinksWith(null); });
  const queries = [], opened = [];
  const names = ['Arrival plan', 'Harbor', 'Berths', 'Guide', 'Pier', 'Tides', 'Message in Harbor'];
  const ids = ['m', 't', 'n', 'wiki', 'kp', 'k', 'm'].map((p, i) => p + '-' + String(i + 1).repeat(8));
  const full = ids.map(id => id + 'f'.repeat(24)), topic = '?topic=' + full[1];
  const urls = [topic + '&message=' + full[0], topic, '?workspace=w1&page=' + full[2],
    topic + '&wiki=' + full[3], topic + '&wiki=' + full[3] + '&page=' + full[4],
    topic + '#act=wiki-fact&choice=' + full[5], topic + '&message=' + full[6]];
  const items = ids.map((id, i) => ({ id, title: names[i], full_id: full[i], link: urls[i] }));
  openLinksWith(route => opened.push(routeHref(route)));
  let answer;
  links.resolveIdsWith(batch => { queries.push(batch); return new Promise(resolve => { answer = resolve; }); });
  const body = 'Use (' + ids.join(', ') + ') and m-deadbeef.';
  const host = passages(body), other = render('Trip notes\n\n' + ids[0], { editablePlain: true });
  const hidden = render('`m-aaaaaaaa` [t-eeeeeeee](?topic=named)\n\n```\nkp-ffffffff\n```');
  assert.equal(host.textContent, body);
  assert.equal(byTag(host, 'a').length, 0);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(queries, [[...ids, 'm-deadbeef']]);
  answer(items);
  await new Promise(resolve => setTimeout(resolve, 0));
  const anchors = byTag(host, 'a');
  assert.deepEqual(anchors.map(a => a.title), ids);
  assert.deepEqual(anchors.map(a => a.textContent), names);
  assert.equal(byTag(other, 'a')[0].title, ids[0]);
  assert.equal(byTag(hidden, 'a').length, 1);
  assert.ok(host.textContent.endsWith('and m-deadbeef.'));
  for (const [i, a] of anchors.entries()) {
    assert.equal(a.href, urls[i]);
    const text = a.childNodes[0];
    const from = format.sourcePosition(text, 1), to = format.sourcePosition(text, 2, true);
    assert.equal(format.copyDrawnPassage(host, from, to), ids[i]);
    for (const click of a.handlers.click) click({ button: 0, stopPropagation() {}, preventDefault() {} });
  }
  assert.deepEqual(opened, urls);
  assert.deepEqual(byTag(passages(body), 'a').map(a => a.title), ids);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(queries.length, 1, 'even an omitted ID is cached');
});

test('ID lookups cap each batch at 50 and retry transient errors without a stale page repaint', async t => {
  const links = await import('../web/links.mjs');
  t.after(() => links.resolveIdsWith(null));
  const ids = Array.from({length: 103}, (_, i) => 'm-' + i.toString(16).padStart(8, '0'));
  const seen = [];
  links.resolveIdsWith(async batch => {
    seen.push(batch);
    if (seen.length === 1) throw Error('offline');
    return [];
  });
  const body = ids.concat(ids).join(' ');
  const host = render(body);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(seen.map(batch => batch.length), [50, 50, 3]);
  assert.deepEqual(seen.flat(), ids);
  assert.equal(host.textContent, body);
  render(body);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(seen[3], ids.slice(0, 50));
  let finish;
  links.resolveIdsWith(() => new Promise(resolve => { finish = resolve; }));
  const old = render(ids[0]);
  await new Promise(resolve => setTimeout(resolve, 0));
  links.resolveIdsWith(null);
  finish([{id: ids[0], title:'From a prior page', link:'?topic=t1'}]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(old.textContent, ids[0]);
});

test('a late ID answer preserves active selection and the offset of a composed card', async t => {
  const links = await import('../web/links.mjs');
  const before = globalThis.location;
  globalThis.location = new URL('https://example.test/?topic=t1');
  t.after(() => {
    globalThis.location = before;
    links.resolveIdsWith(null);
    delete doc.getSelection; delete doc.addEventListener;
  });
  const id = 'm-12345678', prefix = '## Crossing\n\n', body = 'Go to ' + id + ' now.';
  let resume, selected;
  doc.getSelection = () => ({ isCollapsed: !selected, containsNode: node => node === selected });
  doc.addEventListener = (type, fn) => { assert.equal(type, 'selectionchange'); resume = fn; };
  links.resolveIdsWith(async () => [{ id, title: 'Arrival plan', link: '?topic=t1&message=' + id }]);
  const card = new Element('span'), words = render(body);
  card.append(words);
  format.composeFormattedWords(card, prefix + body, 1, [{ node: words, offset: prefix.length }]);
  selected = walk(words).find(n => n.data === id);
  assert.ok(selected);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(words.textContent, body);
  selected = null; resume();
  const name = byTag(words, 'a')[0].childNodes[0];
  assert.equal(name.data, 'Arrival plan');
  const start = format.sourcePosition(name, 1), end = format.sourcePosition(name, 2, true);
  assert.equal(format.copyDrawnPassage(card, start, end), id);
});

test('changing readers cancels the old batch and forgets cached names and omitted IDs', async t => {
  const links = await import('../web/links.mjs');
  const before = globalThis.location;
  globalThis.location = new URL('https://example.test/?topic=t1');
  t.after(() => { globalThis.location = before; links.resolveIdsWith(null); });
  const ids = Array.from({ length: 55 }, (_, i) => 'm-' + i.toString(16).padStart(8, '0'));
  const row = (id, title) => ({ id, title, link: '?topic=t1&message=' + id });
  const seen = [];
  let complete, signal;
  links.resolveIdsWith(async (batch, current) => {
    seen.push(batch);
    if (seen.length === 1) return [row(ids[0], 'Earlier reader')];
    signal = current;
    return new Promise(resolve => { complete = resolve; });
  });
  const initial = render(ids.slice(0, 2).join(' '));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(initial.textContent, 'Earlier reader ' + ids[1]);
  const pending = render(ids.slice(2).join(' '));
  await new Promise(resolve => setTimeout(resolve, 0));
  const fresh = [];
  links.resolveIdsWith(async batch => { fresh.push(...batch); return [row(ids[1], 'Later reader')]; });
  assert.equal(signal.aborted, true);
  const current = render([ids[0], ids[1], ids[2], ids.at(-1)].join(' '));
  complete([row(ids[2], 'Expired answer')]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(seen.map(batch => batch.length), [2, 50]);
  assert.deepEqual(fresh, [ids[0], ids[1], ids[2], ids.at(-1)]);
  assert.equal(pending.textContent, ids.slice(2).join(' '));
  assert.equal(current.textContent, [ids[0], 'Later reader', ids[2], ids.at(-1)].join(' '));
});

test('the reader uses the batch limit supplied by Core', async t => {
  const links = await import('../web/links.mjs');
  t.after(() => links.resolveIdsWith(null));
  const calls = [];
  links.resolveIdsWith(async ids => { calls.push(ids); return []; }, null, 2);
  render('m-11111111 m-22222222 m-11111111 m-33333333');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, [['m-11111111', 'm-22222222'], ['m-33333333']]);
});

test('2063 Notebook titles still format code without enabling Ask links', () => {
  const title = 'Visit `Pier 7` with [notes](https://example.test/)';
  const words = format.literalWords(new Element('p'), title, 1, { fences: true });
  assert.equal(words.textContent, 'Visit Pier 7 with [notes](https://example.test/)');
  assert.equal(byTag(words, 'code')[0].textContent, 'Pier 7');
  assert.deepEqual(webLinksOf(words), []);
});

test('1695 Team Ask titles can show inline code while other marks and destinations stay literal', () => {
  const title = '**Keep** `a_b` and [notes](https://example.test/)';
  const words = format.literalWords(new Element('p'), title, 1, { inlineCode: true });
  assert.equal(words.textContent, '**Keep** a_b and [notes](https://example.test/)');
  assert.equal(byTag(words, 'code')[0].textContent, 'a_b');
  assert.equal(byTag(words, 'strong').length, 0);
  assert.deepEqual(webLinksOf(words), []);
  assert.equal(format.sourcePosition(byTag(words, 'code')[0].childNodes[0], 1), title.indexOf('a_b') + 1);
  const fence = format.literalWords(new Element('p'), '~~~\nTitle\n~~~', 1, { inlineCode: true });
  assert.equal(fence.textContent, '~~~\nTitle\n~~~');
});

test('1697 selecting final Ask code after CRLFs includes both delimiters in the original text', () => {
  for (const prefix of ['A\r\nB\r\n', '🚢\r\n~~~\r\n`example`\r\n~~~\r\n']) {
    const source = prefix + '`Pier 7`';
    const question = format.literalWords(new Element('p'), source, 4, { inlineCode: true });
    assert.equal(question.textContent, prefix.replaceAll('\r\n', '\n') + 'Pier 7');
    const [code] = byTag(question, 'code');
    const text = code.childNodes[0];
    const start = format.sourcePosition(text, 0);
    const end = format.sourcePosition(text, text.data.length, true);
    assert.equal(start, prefix.length);
    assert.equal(end, source.length);
    assert.deepEqual(format.sourceSpan(question), { start: 0, end });
    assert.equal(format.drawnText(question), source);
    assert.equal(format.copyDrawnPassage(question, start, end), '`Pier 7`');
  }
});

test('1859 cards label internal addresses immediately and use the complete late name without changing the source', async t => {
  const before = globalThis.location;
  globalThis.location = new URL('https://example.test/');
  t.after(() => { globalThis.location = before; nameTopicsWith(() => null); });
  const known = 't-' + 'a'.repeat(32), other = 't-' + 'b'.repeat(32), page = '?topic=' + other;
  const address = location.origin + '/' + page;
  const title = 'The whole garden planting schedule and all of the shifts for the autumn harvest';
  let finish;
  const read = new Promise(resolve => { finish = resolve; });
  nameTopicsWith(id => id === known ? 'Planning' : read);
  const body = 'Visit ' + address + ' or ' + location.origin + '/?topic=' + known + '. ' +
    '[The plan](' + address + ') ' + address + '&message=m1 https://elsewhere.test/';
  const card = render(body, { copyFences: 'feed' });
  const raw = render(address), table = render('| Link | More |\n| --- | --- |\n| ' + address + ' | Later |', { copyFences: 'feed' });
  assert.equal(raw.textContent, address);
  assert.deepEqual(webLinksOf(card), ['topic', 'Planning', 'The plan', 'message', 'https://elsewhere.test/']);
  assert.deepEqual(webLinksOf(table), ['topic']);
  const anchor = byTag(card, 'a')[0];
  const selected = () => {
    const text = anchor.childNodes[0];
    return body.slice(format.sourcePosition(text, 1), format.sourcePosition(text, 2, true));
  };
  assert.equal(selected(), address);
  assert.equal(anchor.href, page);
  finish(title);
  await read;
  assert.deepEqual(webLinksOf(card), [title, 'Planning', 'The plan', 'Message in ' + title, 'https://elsewhere.test/']);
  assert.equal(byTag(card, 'a')[0], anchor);
  assert.equal(selected(), address);
  assert.deepEqual(webLinksOf(table), [title]);
  nameTopicsWith(async () => { throw Error('offline'); });
  const failed = render(address, { copyFences: 'feed' });
  await Promise.resolve();
  assert.deepEqual(webLinksOf(failed), ['topic']);
  assert.equal(byTag(failed, 'a')[0].href, page);
});

test('1859 a listed full ID starts as plain text and requires a readable result before linking, even under selection', async t => {
  const links = await import('../web/links.mjs'), before = globalThis.location;
  globalThis.location = new URL('https://example.test/');
  t.after(() => {
    globalThis.location = before;
    delete doc.getSelection; delete doc.addEventListener;
    links.resolveIdsWith(null); nameTopicsWith(() => null);
  });
  const id = 't-' + 'a'.repeat(32), denied = 't-' + 'b'.repeat(32), prefix = id.slice(0, 10);
  const source = 'Visit ' + id + ' or ' + denied + ' or ' + prefix + '.';
  let answer, selected = true, resume;
  const reads = [];
  links.resolveIdsWith(batch => { reads.push(batch); return new Promise(resolve => { answer = resolve; }); });
  nameTopicsWith(() => assert.fail('bare IDs must not start a topic read'), value => value === id ? 'Planning' : 'Garden');
  const card = render(source, { copyFences: 'feed', editablePlain: true });
  assert.equal(card.textContent, 'Visit Planning or Garden or ' + prefix + '.');
  assert.deepEqual(webLinksOf(card), []);
  const name = walk(card).find(node => node.data === 'Planning');
  const original = text => source.slice(format.sourcePosition(text, 1), format.sourcePosition(text, 2, true));
  assert.equal(original(name), id);
  doc.getSelection = () => ({ isCollapsed: !selected, containsNode: node => node === name.parentNode });
  doc.addEventListener = (type, fn) => { assert.equal(type, 'selectionchange'); resume = fn; };
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(reads, [[id, denied, prefix]]);
  answer([{ id, title: 'Planning', link: '?topic=' + id }]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(card.textContent, 'Visit Planning or ' + denied + ' or ' + prefix + '.');
  assert.deepEqual(webLinksOf(card), []);
  const literal = walk(card).find(node => node.data === denied);
  assert.equal(format.sourcePosition(literal, 3), source.indexOf(denied) + 3);
  selected = false;
  resume();
  assert.deepEqual(webLinksOf(card), ['Planning']);
  assert.equal(original(byTag(card, 'a')[0].childNodes[0]), id);
  const repeat = render(source, { copyFences: 'feed' });
  assert.equal(card.textContent, repeat.textContent);
  assert.deepEqual(webLinksOf(repeat), ['Planning']);
  assert.equal(reads.length, 1);
});

test('1859 simultaneous names hold the reading point once, with a height floor only until the column resizes', async t => {
  const before = globalThis.location, observer = globalThis.ResizeObserver;
  globalThis.location = new URL('https://example.test/');
  t.after(() => { globalThis.location = before; globalThis.ResizeObserver = observer; nameTopicsWith(() => null); });
  let finish, holds = 0, width = 320, resize, watching;
  const read = new Promise(resolve => { finish = resolve; });
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(el) { watching = el; }
    disconnect() { watching = null; }
  };
  nameTopicsWith(() => read, () => null, draw => { holds++; draw(); });
  const address = 'https://example.test/?topic=t-' + 'c'.repeat(32);
  const card = render(address + ' and ' + address, { copyFences: 'feed' }), block = card.children[0];
  block.closest = () => block;
  for (const a of byTag(card, 'a')) a.parentElement = block;
  block.getBoundingClientRect = () => ({ width, height: block.textContent === 'topic and topic' ? 54 : 27 });
  block.style.removeProperty = key => { assert.equal(key, 'min-height'); delete block.style.minHeight; };
  finish('A');
  await read; await Promise.resolve();
  assert.equal(holds, 1);
  assert.equal(block.textContent, 'A and A');
  assert.equal(watching, block);
  resize();
  assert.equal(block.style.minHeight, '54px');
  width = 640;
  resize();
  assert.equal(watching, null);
  assert.equal(block.style.minHeight, undefined);
});

test('1859 a failed check leaves a listed name plain and the next card retries', async t => {
  const links = await import('../web/links.mjs');
  const previous = globalThis.location;
  globalThis.location = new URL('https://example.test/');
  t.after(() => { globalThis.location = previous; links.resolveIdsWith(null); nameTopicsWith(() => null); });
  const id = 't-' + 'f'.repeat(32);
  nameTopicsWith(() => 'Garden', () => 'Garden');
  const card = () => render(id, { copyFences: 'feed' });
  assert.deepEqual(webLinksOf(card()), [], 'no lookup owner');
  let checks = 0;
  links.resolveIdsWith(async () => {
    if (!checks++) throw Error('offline');
    return [{ id, title: 'Garden', link: '?topic=' + id }];
  });
  const first = card();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(first.textContent, 'Garden');
  assert.deepEqual(webLinksOf(first), []);
  const again = card();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(webLinksOf(again), ['Garden']);
  assert.equal(checks, 2);
});

test('1859 only automatic card names require source Copy without text display rules', async t => {
  const before = globalThis.location;
  globalThis.location = new URL('https://example.test/');
  t.after(() => { globalThis.location = before; nameTopicsWith(() => null); });
  const address = location.origin + '/?topic=t-' + 'a'.repeat(32);
  let finish;
  const read = new Promise(resolve => { finish = resolve; });
  nameTopicsWith(() => read);
  const card = render(address + ' [Manual](' + address + ') https://elsewhere.test/', { copyFences: 'feed' });
  const [pending, authored, external] = byTag(card, 'a');
  card.querySelectorAll = query => {
    assert.equal(query, '[data-source-label]');
    return all(card, node => node.dataset.sourceLabel !== undefined);
  };
  const needs = target => format.needsSourceCopy(card, { intersectsNode: node => node === target });
  assert.equal(format.hasTextDisplayRules(card), false);
  assert.equal(needs(pending), true);
  assert.equal(pending.dataset.sourceLabel, address);
  assert.equal(needs(authored), false);
  assert.equal(needs(external), false);
  finish('Garden');
  await read;
  assert.equal(needs(pending), true);
  assert.equal(pending.dataset.sourceLabel, 'Garden');
});

test('1859 an omitted ID loses its retained name in both heading and card with one shared read', async t => {
  const { resolveIdsWith } = await import('../web/links.mjs');
  const { dossierPreview } = await import('../web/message-preview.mjs');
  const id = 't-' + 'c'.repeat(32), item = { body: 'Meet at ' + id + '.' };
  const reads = [];
  t.after(() => { resolveIdsWith(null); nameTopicsWith(() => null); });
  nameTopicsWith(() => assert.fail('no topic lookup'), () => 'Garden');
  resolveIdsWith(async ids => { reads.push(ids); return []; });
  const preview = onNamed => dossierPreview(item, { card: true, onNamed });
  let latest;
  assert.equal(preview(() => { latest = preview(); }), 'Meet at Garden.');
  const card = render(item.body, { copyFences: 'feed' });
  assert.equal(card.textContent, 'Meet at Garden.');
  const label = walk(card).find(node => node.data === 'Garden').parentNode;
  assert.equal(label.dataset.sourceLabel, id);
  assert.equal(label.dataset.confirmedHref, undefined);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(card.textContent, item.body);
  assert.equal(latest, item.body);
  assert.equal(preview(), item.body);
  assert.deepEqual(reads, [[id]]);
});
