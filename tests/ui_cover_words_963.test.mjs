import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { coverSheet, coverKey, coverPreview, coverSummary } from '../web/dossier-cover.mjs';
import { formatNodes, sourcePosition } from '../web/message-format.mjs';

const context = { viewer:'reader', nameOf:x=>x, topicId:'topic', rootId:'root' };
const cover = { owner:'reader', stands:'', waiting:[], revision:7, by:'writer', at_ms:1795230000000 };
const rich = '- **Built** the first piece\n- Check `exact bytes`\n- Read [the result](https://example.test/result)';
function fixture() {
  const doc=miniDocument(),create=doc.createElement;
  doc.createElement=tag=>{const n=create(tag);n.style={setProperty(){}};return n;};
  return doc;
}
const tree=n=>n.nodeType===3?{text:n.textContent}:{tag:n.tagName,cl:n.className,text:n.textContent,
  href:n.href??n.getAttribute('href'),children:n.children.map(x=>typeof x==='string'?{text:x}:tree(x))};

test('963 a three-line cover list uses message blocks, bold, code and authored links',()=>{
  const doc=fixture(),sheet=coverSheet(doc,{...cover,stands:rich},context),words=sheet.querySelector('.cover-stands');
  assert.equal(words.querySelectorAll('.md-list').length,1);
  assert.equal(words.querySelectorAll('.md-item').length,3);
  assert.equal(words.querySelector('strong').text,'Built');
  assert.equal(words.querySelector('code').text,'exact bytes');
  assert.equal(words.querySelector('a').text,'the result');
  assert.equal(words.querySelector('a').href,'https://example.test/result');
  assert.deepEqual(words.children.map(tree),formatNodes(rich,{doc}).map(tree));
  assert.ok(words.classList.contains('formatted'));
});
test('963 plain LF, blank lines and literal angle brackets retain their original node and class',()=>{
  const doc=fixture();
  for(const stands of ['Plain standing words','First\nSecond','First\n\nSecond','Keep <literal> & "words"']) {
    const sheet=coverSheet(doc,{...cover,stands},context),words=sheet.querySelector('.cover-stands');
    assert.equal(words.text, stands);
    assert.equal(words.children.filter(child => child.nodeType !== 3).length, stands.includes('\n\n') ? 2 : 0);
    assert.equal(words.className,'cover-words cover-stands');
  }
});
test('963 inline-only marks and escapes follow message formatting and unsafe HTML stays text',()=>{
  const doc=fixture();
  for(const stands of ['**Ready** with `code` and https://example.test/',String.raw`Escaped \*marks\*`,'<script>bad()</script> **safe**']) {
    const words=coverSheet(doc,{...cover,stands},context).querySelector('.cover-stands');
    assert.deepEqual(words.children.map(tree),formatNodes(stands,{doc}).map(tree));
    assert.equal(words.querySelectorAll('script').length,0);
  }
});
test('470 a sentence boundary inside bold keeps the formatting and both source positions',()=>{
  const doc=fixture(),stands='👋 **First sentence. Second sentence** with `code`.';
  const words=coverSheet(doc,{...cover,stands},context).querySelector('.cover-stands');
  const title=words.children[0],body=words.querySelector('.cover-stands-body');
  assert.equal(title.text,'👋 First sentence.');
  assert.equal(title.querySelector('strong').text,'First sentence.');
  assert.equal(body.querySelector('strong').text,' Second sentence');
  assert.equal(body.querySelector('code').text,'code');
  assert.equal(sourcePosition(title.querySelector('strong').children[0],15,true,false),stands.indexOf(' Second'));
  assert.equal(sourcePosition(body.querySelector('strong').children[0],1,false,false),stands.indexOf('Second'));
});
for (const [stands, heading, rawExcerpt] of [
  ['Checks passed.\nThe release is next.', 'Checks passed.', 'passed.\nThe release'],
  ['**Checks passed.**\nThe release is next.', 'Checks passed.', 'passed.**\nThe release'],
  ['The note says “Checks passed.” The release is next.', 'The note says “Checks passed.”', 'passed.” The release'],
]) {
  test(`470 separates and quotes the sentence ending in ${JSON.stringify(rawExcerpt)}`,()=>{
    const doc=fixture();
    doc.getSelection=()=>null;
    const words=coverSheet(doc,{...cover,stands},context).querySelector('.cover-stands');
    const title=words.children[0],body=words.querySelector('.cover-stands-body');
    const first=title.querySelector('strong')?.children[0] ?? title.children[0];
    const last=body.children.at(-1);
    assert.equal(title.text,heading);
    assert.equal(body.text.trimStart(),'The release is next.');
    const start=sourcePosition(first,first.data.indexOf('passed'));
    const end=sourcePosition(last,last.data.indexOf('release')+'release'.length,true);
    assert.equal(stands.slice(start,end),rawExcerpt);
  });
}
test('963 complete HTML fences keep their existing sandbox and surrounding literal words',()=>{
  const doc=fixture(),stands='Before **literal**\n\n```html\n<button>Run</button>\n```\n\nAfter';
  const words=coverSheet(doc,{...cover,stands},context).querySelector('.cover-stands');
  assert.equal(words.querySelectorAll('iframe').length,1);
  assert.equal(words.querySelector('iframe').getAttribute('sandbox'),'allow-scripts');
  assert.equal(words.querySelectorAll('strong').length,0);
  assert.match(words.text,/Before \*\*literal\*\*/);
  assert.equal(words.classList.contains('formatted'),false);
});
test('1396 text fences beside sandboxed HTML have Copy and keep literal prose and quote offsets', () => {
  const doc = fixture();
  // Source mapping walks every descendant, including the Copy icon.
  for (const method of ['createElement', 'createElementNS', 'createTextNode']) {
    const create = doc[method];
    doc[method] = (...args) => {
      const node = create(...args);
      return Object.defineProperty(node, 'childNodes', { get: () => node.children });
    };
  }
  doc.getSelection = () => null;
  const stands = 'Before **literal**\r\n~~~One~~~\r\n~~~html\r\n<button>Run</button>\r\n~~~\r\n~~~text\r\nTwo\r\n~~~\r\nAfter *literal*';
  const words = coverSheet(doc, { ...cover, stands }, context).querySelector('.cover-stands');
  assert.equal(words.querySelectorAll('iframe').length, 1);
  assert.equal(words.querySelector('iframe').getAttribute('sandbox'), 'allow-scripts');
  assert.match(words.text, /Before \*\*literal\*\*/);
  assert.match(words.text, /After \*literal\*/);
  assert.equal(words.querySelectorAll('.fence-copy').length, 2);
  const blocks = words.querySelectorAll('.md-pre');
  assert.deepEqual(blocks.map(block => block.text), ['One', 'Two']);
  for (const block of blocks) assert.equal(sourcePosition(block.children[0], 0), stands.indexOf(block.text));
});
test('963 32000 characters, exact source and current revision footer survive formatting',()=>{
  const doc=fixture(),stands='**Ready**\n'+'x'.repeat(31990),input={...cover,stands};
  assert.equal(stands.length,32000);
  const key=coverKey(input,context),sheet=coverSheet(doc,input,context);
  assert.equal(input.stands,stands);assert.equal(coverKey(input,context),key);
  assert.equal(sheet.querySelector('strong').text,'Ready');
  assert.ok(sheet.querySelector('.cover-stands').text.endsWith('x'.repeat(31990)));
  assert.equal(sheet.querySelector('.cover-revision-line').querySelector('time').dataset.ms,String(cover.at_ms));
  assert.notEqual(coverKey({...input,revision:8,at_ms:cover.at_ms+1},context),key);
});


test('908 a lead with no period stops at the first paragraph', () => {
  const doc = fixture();
  const detail = 'Further detail belongs below the lead. '.repeat(7).trimEnd();
  const value = { ...cover, stands: 'Build is ready\n\n' + detail };
  const sheet = coverSheet(doc, value, context);
  const lead = sheet.querySelector('[data-cover-stands-title]');
  assert.equal(lead?.text, 'Build is ready');
  assert.equal(sheet.querySelector('.cover-stands-body').text.trimStart(), detail);
  assert.equal(coverPreview(doc, value, context).querySelector('.stack-cover-lead').text, lead.text);
  assert.equal(coverSummary(value, doc), lead.text);
});

test('908 a standalone list puts the source list behind the fallback lead', () => {
  const doc = fixture();
  doc.getSelection = () => null;
  const stands = '- Build is ready. This is more detail.\n' +
    Array.from({ length: 10 }, (_, i) => '- Platform ' + (i + 1)).join('\n');
  const sheet = coverSheet(doc, { ...cover, stands }, context);
  const row = sheet.querySelector('.cover-heading');
  const more = row.querySelector('.cover-stands-more');
  assert.equal(row.querySelector('.cover-lead-fallback').text, 'Build is ready.');
  assert.notEqual(row.getAttribute('data-cover-fallback-lead'), null);
  assert.equal(more.hidden, false);
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  const first = row.querySelector('.md-item-words').children[0];
  const phrase = 'This is more detail.';
  const start = first.data.indexOf(phrase);
  assert.equal(stands.slice(sourcePosition(first, start), sourcePosition(first, start + phrase.length, true)), phrase);
});
