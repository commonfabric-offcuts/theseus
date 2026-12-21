import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as passages from '../web/notebook-passages.mjs';
import { detailsLine } from '../web/card-details.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';
import { NotebookWindows } from '../web/notebook-windows.mjs';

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
  assert.equal(passages.citationOffset(shown, passage, 3), shown.lastIndexOf(words));
});

test('1562 an older revision supplies the quote, never the new occupants of those lines', async () => {
  const now = { source_ref: { kind: 'memory', id: 'pier', revision: 4 }, body: 'New\n\nReplacement\ntext' };
  const reads = [];
  const passage = await passages.notebookCitation(source, now, async (name, ref) => {
    reads.push([name, ref]);
    return saved('One\u2028Two\u0085' + words);
  });
  assert.deepEqual(reads, [['source', saved('').source_ref]]);
  assert.equal(passages.citationOffset(now.body, passage), -1);
  assert.equal(passages.citationOffset(' '.repeat(passage.start) + words + '\n' + words, passage, 4), -1);
  assert.equal(passages.citationOffset('Moved\n' + words, passage), 6);
  assert.equal(passages.citationOffset('Moved\n' + words + '\n' + words, passage), -1);
  assert.equal(passages.citationOffset('Moved\n' + words, { text: words, revision: 3 }), 6);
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
