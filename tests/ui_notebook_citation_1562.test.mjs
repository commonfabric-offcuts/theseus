import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as passages from '../web/notebook-passages.mjs';
import { detailsLine } from '../web/card-details.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';
import { NotebookWindows } from '../web/notebook-windows.mjs';
import { doc, walk } from './message_changes_fixture_1169.mjs';
import { formatWords, sourcePosition } from '../web/message-format.mjs';

const source = { kind: 'page', ref: 'pier', revision: 3, line_start: 3, line_end: 4 };
const saved = body => ({ source_ref: { kind: 'memory', id: 'pier', revision: 3 }, body });
const words = '🔦 **West** pier\nAt sunset.';
const original = words + '\r\n' + words.replace('\n', '\r\n');
const unused = () => assert.fail('unexpected source read');

test('1562 a matching revision uses the exact cited copy and projects Markdown, CRLF and hidden card lines', async () => {
  const marker = detailsLine({ id: 'c-' + 'a'.repeat(32), aliases: [], color: null });
  const body = '## Notes\n\n' + marker + '\n' + original;
  const passage = await passages.notebookCitation({ ...source, line_start: 6, line_end: 7 }, saved(body), unused);
  assert.equal(passage.text, words);
  assert.equal(passage.revision, 3);
  const shown = '## Notes\n' + words + '\n' + words;
  assert.equal(landing(shown, passage, 3, true), shown.lastIndexOf(words));
});

test('1562 an older revision supplies the quote, never the new occupants of those lines', async () => {
  const now = { source_ref: { kind: 'memory', id: 'pier', revision: 4 }, body: 'New\n\nReplacement\ntext' };
  const reads = [];
  const passage = await passages.notebookCitation(source, now, async (name, ref) => {
    reads.push([name, ref]);
    return saved('One\u2028Two\u0085' + words);
  });
  assert.deepEqual(reads, [['source', saved('').source_ref]]);
  assert.equal(landing(now.body, passage), null);
  assert.equal(landing('x'.repeat(passage.start - 1) + '\n' + words + '\n' + words, passage, 4), null);
  assert.equal(landing('Moved\n' + words, passage), words);
  assert.equal(landing('Moved\n' + words + '\n' + words, passage), null);
  assert.equal(landing('Moved\n' + words, { text: words, revision: 3 }), words);
});

test('1562 missing or withheld revisions, a wrong page, blank lines and malformed coordinates cannot light unrelated text', async () => {
  for (const invalid of [{}, { line_start: 0 }, { revision: -1 }, { line_end: 2 }, { line_end: 9 }]) {
    const citation = await passages.notebookCitation({ ...source, ...invalid }, saved('one\ntwo\n \n '), unused);
    assert.equal(citation, null);
  }
  for (const read of [async () => { throw Error('unavailable'); }, async () => ({ ...saved(original), withheld: true }),
    async () => ({ body: original, source_ref: { kind: 'memory', id: 'wrong', revision: 3 } })]) {
    assert.equal(await passages.notebookCitation(source, null, read), null);
  }
});

test('1562 leaving or typing while the historical source loads cancels the landing', async () => {
  for (const event of ['input', 'wheel', 'pointerdown', 'keydown']) {
    let finish;
    const doc = Object.assign(new EventTarget(), { defaultView: globalThis }), text = { scrollTop: 200, value: words };
    const page = Object.assign(Object.create(NotebookPage.prototype), {
      doc, listening: new AbortController(), host: {}, text, mode: 'text',
      item: 'pier', source: null, read: () => new Promise(resolve => { finish = resolve; }),
    });
    const landing = page.landOnPassage(source);
    doc.dispatchEvent(new Event(event));
    finish(saved(original));
    await landing;
    assert.equal(text.scrollTop, 200);
  }
});

test('1562 an existing Notebook receives the passage after load, explicit deck cards take priority', async () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const methods = app.slice(app.indexOf('async function openNotebook(id,'), app.indexOf('async function dockNotebook('));
  const calls = [], passage = { text: 'Meet at the pier.', revision: 7 };
  let ready;
  const page = { openingLoad: new Promise(resolve => { ready = resolve; }),
    pickCardId: id => calls.push(id), landOnPassage: quote => calls.push(quote) };
  const sheet = { current: page, showing: true, focus: () => calls.push('focus') };
  const open = new Function('wikiNotebookSheets', 'wikiNotebookLeaving', 'openedNotebook',
    methods + '\nreturn openNotebook;')(new Map([['pier', sheet]]), null, () => page);
  const loading = open('pier', { passage });
  assert.deepEqual(calls, []);
  ready();
  assert.equal(await loading, true);
  await open('pier', { card: 'target', passage });
  await open('pier');
  assert.deepEqual(calls, ['focus', passage, 'target', 'focus', 'focus']);
  const card = { open: true, requestClose() { calls.push('close'); } };
  const opener = { closest: () => card };
  assert.equal(await open('pier', { passage, opener }), false);
  assert.deepEqual(calls.slice(5), ['close']);
  card.requestClose = () => { card.open = false; calls.push('closed'); };
  assert.equal(await open('pier', { passage, opener }), true);
  assert.deepEqual(calls.slice(6), ['closed', 'focus', passage]);
  sheet.showing = false;
  assert.equal(await open('pier', { passage }), false);
  assert.equal(calls.length, 9);
});

test('1562 the last break terminates the last line without adding another one', async () => {
  for (const br of ['\n', '\r\n', '\u2028']) {
    const body = saved('Pier' + br + 'Dock' + br);
    const first = { ...source, line_start: 1, line_end: 2 };
    assert.equal((await passages.notebookCitation(first, body, unused)).text, 'Pier' + br.replace('\r\n', '\n') + 'Dock');
    assert.equal(await passages.notebookCitation({ ...first, line_end: 3 }, body, unused), null);
  }
});

test('1562 a citation unfolds the same window before focus and waits for its refreshed text', async () => {
  const calls = [], state = { folded: true };
  let refreshed;
  const entry = {
    current: () => true, loading: Promise.resolve(true),
    frame: { state, place: () => {
      calls.push('place');
      entry.refreshing = new Promise(resolve => { refreshed = resolve; });
    } },
    focus: () => calls.push(state.folded ? 'title' : 'editor'),
  };
  const windows = Object.assign(Object.create(NotebookWindows.prototype), {
    canOpen: () => true, windows: new Map([['pier', entry]]),
  });
  await windows.open('pier');
  assert.deepEqual(calls, ['title']);
  const opening = windows.open('pier', { passage: source }).then(ok => calls.push(ok));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['title', 'place', 'editor']);
  refreshed();
  await opening;
  assert.equal(calls.at(-1), true);
});

// The same mapped DOM and Range endpoints as the message formatter.
doc.createTreeWalker = root => {
  const nodes = walk(root).filter(node => node.nodeType === 3);
  let at = 0;
  return { nextNode: () => nodes[at++] };
};
doc.createRange = () => ({
  setStart(node, offset) { this.start = [node, offset]; },
  setEnd(node, offset) { this.end = [node, offset]; },
  get collapsed() { return this.start[0] === this.end[0] && this.start[1] === this.end[1]; },
});

function landing(body, passage, revision = 4, offsetOnly = false) {
  const field = doc.createElement('div');
  field.value = body;
  formatWords(field, body);
  field.children = field.childNodes.filter(node => node.nodeType === 1);
  const range = passages.citationRange(field, passage, revision);
  if (!range) return null;
  const [first, start] = range.start, [last, end] = range.end;
  if (offsetOnly) return sourcePosition(first, start);
  return body.slice(sourcePosition(first, start), sourcePosition(last, end, true));
}

const departures = 'Departures\n\nGate 3\n\nArrivals\n\nGate 30';
const gate = () => passages.notebookCitation({ ...source, line_end: 3 }, saved(departures), unused);

test('1562 a removed line never matches the start, middle or end of a longer line', async () => {
  const passage = await gate();
  for (const other of ['Gate 30', 'Next Gate 3', 'Meet at Gate 3 tomorrow']) {
    assert.equal(landing(departures.replace('Gate 3', 'Gate 8').replace('Gate 30', other), passage), null);
  }
});

test('1562 an emphasis edit on the cited line wins over a raw prefix elsewhere', async () => {
  assert.equal(landing(departures.replace('Gate 3', 'Gate **3**'), await gate()), 'Gate **3**');
});

test('1562 a complete line inside a paragraph matches across inline marks', async () => {
  const body = 'Departures\nGate **3**\nBoard at noon.';
  assert.equal(landing(body, await gate()), 'Gate **3**');
});

test('1562 equivalent rendered copies are ambiguous after an edit, even with one raw match', async () => {
  const passage = await gate();
  assert.equal(landing('Gate **3**\nGate 3', passage), null);
  assert.equal(landing('Gate 3\nGate **3**', passage), null);
  const identical = departures.replace('Gate 30', 'Gate 3');
  assert.equal(landing(identical, passage, 3, true), identical.indexOf('Gate 3'));
});

test('1562 a citation spanning multiple lines requires the entire rendered sequence', async () => {
  const passage = await passages.notebookCitation(source, saved('Travel\n\nGate **3**\nOn time'), unused);
  assert.equal(landing('Gate 3\nOn time today\n\nGate 3\nOn *time*\nBoard', passage), 'Gate 3\nOn *time*');
  assert.equal(landing('Gate 3\nOn time today', passage), null);
  assert.equal(landing('Gate 3\nOn time\n\nGate **3**\nOn time', passage), null);
});

const flights = 'Departures\n\n| Gate | Seats |\n| --- | --- |\n| Gate 3 | 10 |';
const rowCitation = body => passages.notebookCitation({ ...source, line_start: 5, line_end: 5 }, saved(body), unused);

test('1562 a moved row keeps inline emphasis together but a digit moved between cells changes the row', async () => {
  const row = await rowCitation(flights);
  const moved = 'Today\n\n' + flights.replace('Gate 3', 'Gate **3**');
  assert.equal(landing(moved, row, 4, true), moved.indexOf('| Gate **3**'));
  assert.equal(landing(moved + '\n| Gate 3 | 10 |', row), null);
  assert.equal(landing(flights.replace('Gate 3 | 10', 'Gate 31 | 0'), row), null);
});

test('1562 empty table cells keep their place in the cited row', async () => {
  const body = 'Departures\n\n| Gate | Seats | Notes |\n| --- | --- | --- |\n| A | | B |';
  const row = await rowCitation(body);
  assert.equal(landing(body.replace('A | | B', 'B | | A'), row), null);
  assert.equal(landing(body.replace('A | | B', 'A | B |'), row), null);
});

test('1562 a plain line and a row with the same joined text are different passages', async () => {
  const row = await rowCitation(flights);
  assert.equal(landing('Gate 310', row), null);
  assert.equal(landing('["Gate 3","10"]', row), null);
  const plain = await passages.notebookCitation({ ...source, line_end: 3 }, saved('Notes\n\nGate 310'), unused);
  assert.equal(landing(flights, plain), null);
});

test('1562 list markers stay separate from the text of the cited item', async () => {
  const line = await passages.notebookCitation({ ...source, line_end: 3 }, saved('Plan\n\n1. 23 tickets'), unused);
  assert.equal(landing('Tomorrow\n\n1. **23** tickets', line), '1. **23** tickets');
  assert.equal(landing('1.23 tickets', line), null);
  assert.equal(landing('2. 23 tickets', line), null);
});
