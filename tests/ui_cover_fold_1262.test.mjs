// Exercise the shared disclosure owner. Native input and geometry are covered
// in cover_sections_1618_native.mjs and calm_cover_1454_native.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { configureCoverActions, coverSheet, coverQuoteSource, coverPeekSpan } from '../web/dossier-cover.mjs';
import * as coverSections from '../web/cover-sections.mjs';
import { sourcePosition } from '../web/message-format.mjs';

const context = { viewer: 'reader1262', topicId: 'topic1262', rootId: 'root1262', nameOf: x => x };
const base = { owner: 'owner1262', root_id: 'root1262', stands: '## Done {folded}\n\nFinished work\n\n## Next\n\nCurrent work', items: [], waiting: [], revision: 1 };
const item = (number, state = 'Live · release 456') => ({ workspace_id: 'isolated1262', number, title: 'Item ' + number, state });
function fixture(storage = new Map(), denied = false) {
  const doc = miniDocument(), create = doc.createElement, events = new Map();
  doc.createElement = tag => {
    const n = create(tag); let text = n.textContent;
    Object.defineProperties(n, {
      textContent: { get: () => text + n.children.map(c => c.textContent).join(''), set: v => { for (const c of n.children) c.parent = null; n.children = []; text = String(v); } },
      text: { get: () => n.textContent }, childNodes: { get: () => n.children }, ownerDocument: { get: () => doc },
      parentNode: { get: () => n.parent }, parentElement: { get: () => n.parent },
    });
    n.nodeType = 1; n.style = { setProperty() {} };
    n.contains = other => { for (let at = other; at; at = at.parentNode) if (at === n) return true; return false; };
    const append = n.append.bind(n); n.append = (...nodes) => append(...nodes.map(x => typeof x === 'string' ? doc.createTextNode(x) : x));
    return n;
  };
  doc.createTextNode = value => {
    const node = doc.createElement('text'); node.nodeType = 3;
    node.data = String(value); node.textContent = node.data; return node;
  };
  const host = doc.createElement('div'); host.root = true;
  doc.querySelectorAll = s => host.querySelectorAll(s);
  doc.defaultView = { crypto: webcrypto, localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }, addEventListener: (name, f) => events.set(name, f) };
  if (denied) Object.defineProperty(doc.defaultView, 'localStorage', { get() { throw Error('storage denied'); } });
  const paint = (patch = {}, ctx = context, previous = null) => {
    const sheet = coverSheet(doc, { ...base, ...patch }, ctx, previous);
    if (!sheet.isConnected) host.append(sheet);
    return sheet;
  };
  return { doc, host, paint, storage, events };
}
const sections = sheet => sheet.querySelector('.cover-stands')?.querySelectorAll('.cover-section') ?? [];
const group = sheet => sheet.querySelector('.cover-linked-items');
const summary = section => section.children[0];
const rows = sheet => sheet.querySelectorAll('.cover-item');
const button = sheet => sheet.querySelector('.cover-deep-toggle');
const open = sheet => !sheet.querySelector('.cover-deep-body').hidden;
function toggle(sheet, expand) {
  if (open(sheet) !== expand) button(sheet).onclick({ stopPropagation() {} });
  assert.equal(button(sheet).getAttribute('aria-expanded'), String(expand));
  assert.equal(open(sheet), expand);
}
const fold = (section, open) => { section.open = open; section.listeners.toggle(); };
const textNodes = node => [...node.descendants()].filter(n => n.nodeType === 3);

test('1618 Deep dive leaves the writer’s folded section closed', () => {
  const f = fixture(), sheet = f.paint(), all = sections(sheet);
  assert.equal(open(sheet), false);
  toggle(sheet, true);
  assert.equal(all.length, 2);
  assert.ok(all.every(s => s.tagName === 'DETAILS' && summary(s).tagName === 'SUMMARY'));
  assert.deepEqual(all.map(s => s.open), [false, true]);
  assert.equal(summary(all[0]).textContent, 'Done'); assert.equal(all[0].children[1].textContent, 'Finished work');
  assert.equal(sheet.textContent.includes('{folded}'), false);
});
test('1262 explicit open beats closed default through repaint, revision and document reload', () => {
  const f = fixture(), first = f.paint(); toggle(first, true);
  assert.equal(open(f.paint({ revision: 9 })), true);
  const again = fixture(f.storage); assert.equal(open(again.paint()), true);
  assert.equal(f.storage.get(button(first).dataset.coverDiveScope), 'open');
});
test('1454 changing an annotation leaves the closed or open device preference intact', () => {
  const f = fixture(), plain = base.stands.replace(' {folded}', ''), first = f.paint({ stands: plain });
  toggle(first, true);
  const marked = f.paint();
  assert.equal(button(marked).dataset.coverDiveScope, button(first).dataset.coverDiveScope);
  assert.equal(open(marked), true);
  toggle(marked, false);
  assert.equal(open(fixture(f.storage).paint({ stands: plain })), false);
});
test('1454 old section preferences survive opening and closing Deep dive byte for byte', () => {
  const key = 'theseus:cover-sections:1:' + JSON.stringify([context.viewer, context.topicId, context.rootId]);
  const initial = [[key, '["Done",{"section":"Next","open":false}]']];
  const storage = new Map(initial), sheet = fixture(storage).paint();
  assert.notEqual(button(sheet).dataset.coverDiveScope, key);
  toggle(sheet, true);
  assert.equal(storage.get(key), initial[0][1]);
  toggle(sheet, false);
  assert.deepEqual([...storage], initial);
});
for (const value of ['{bad json', '{"closed":"wrong"}', '[null,7,{"section":7,"open":true},{"section":"other","open":false}]']) test('1262 corrupt preference uses defaults: ' + value, () => {
  const key = button(fixture().paint()).dataset.coverDiveScope;
  const sheet = fixture(new Map([[key, value]])).paint();
  assert.equal(open(sheet), false);
  assert.equal(sections(sheet).length, 2);
});
test('1262 refused storage keeps explicit in-document open and closed choices', () => {
  const f = fixture(new Map(), true), first = f.paint(); toggle(first, true);
  const again = f.paint(); assert.equal(open(again), true);
  toggle(again, false); assert.equal(open(first), false); assert.equal(open(f.paint()), false);
});
test('1262 storage events synchronize mounted surfaces and clear resets each default', () => {
  const f = fixture(), a = f.paint(), b = f.paint(), key = button(a).dataset.coverDiveScope;
  f.events.get('storage')({ key, newValue: 'open' });
  assert.equal(open(a), true); assert.equal(open(b), true);
  f.events.get('storage')({ key: 'unrelated', newValue: null }); assert.equal(open(b), true);
  f.events.get('storage')({ key: null, newValue: null }); assert.equal(open(a), false); assert.equal(open(b), false);
});
test('1454 the same reader keeps Deep dive when a dossier moves between topics', () => {
  const f = fixture(), first = f.paint(), moved = { ...context, topicId: 'elsewhere' };
  toggle(first, true);
  const there = f.paint({}, moved);
  assert.equal(open(there), true);
  assert.equal(open(fixture(f.storage).paint({}, moved)), true);
  toggle(there, false);
  assert.equal(open(first), false);
  assert.equal(open(fixture(f.storage).paint()), false);
});
for (const field of ['viewer', 'rootId']) test('1262 reader scope isolates ' + field, () => {
  const f = fixture(), a = f.paint(); toggle(a, true);
  const ctx = { ...context, [field]: 'different' }, patch = field === 'rootId' ? { root_id: 'different' } : {};
  assert.equal(open(f.paint(patch, ctx)), false);
});
test('1454 repeated, nested and renamed headings all follow the same switch', () => {
  const f = fixture(), stands = '## Same {folded}\n\nA\n\n### Child\n\nB\n\n## Same {folded}\n\nC';
  const sheet = f.paint({ stands }); assert.equal(sections(sheet).length, 3); toggle(sheet, true);
  const next = f.paint({ stands: 'Intro\n\n' + stands.replaceAll('Same', 'Renamed') + ' later' });
  assert.equal(open(next), true);
  assert.equal(sections(next).length, 3);
  assert.deepEqual(sections(next).map(s => s.open), [false, true, false]);
});
test('1618 inner fold explicit open beats closed default through repaint, revision and document reload', () => {
  const f = fixture(), first = f.paint(); fold(sections(first)[0], true);
  assert.equal(sections(f.paint({ revision: 9 }))[0].open, true);
  const again = fixture(f.storage); assert.equal(sections(again.paint())[0].open, true);
  assert.ok([...f.storage.values()].some(v => JSON.parse(v).some(x => x?.open === true)));
});
test('1618 inner fold explicit closed beats open default; changing annotation keeps the same choice identity', () => {
  const f = fixture(), plain = base.stands.replace(' {folded}', ''), first = f.paint({ stands: plain });
  const id = sections(first)[0].dataset.coverFoldSection; fold(sections(first)[0], false);
  const marked = sections(f.paint())[0]; assert.equal(marked.dataset.coverFoldSection, id); assert.equal(marked.open, false);
  fold(marked, true); assert.equal(sections(f.paint({ stands: plain }))[0].open, true);
  assert.equal(sections(f.paint())[0].open, true);
});
test('1618 inner fold legacy1006 saved closed strings survive the new preference reader', () => {
  const f = fixture(), sheet = f.paint({ stands: '## Done\n\nOld words' }), section = sections(sheet)[0];
  const store = new Map([[section.dataset.coverFoldScope, JSON.stringify([section.dataset.coverFoldSection])]]);
  const legacy = fixture(store); assert.equal(sections(legacy.paint())[0].open, false);
  fold(sections(legacy.paint())[0], true); assert.equal(sections(fixture(store).paint())[0].open, true);
});
for (const value of ['{bad json', '{"closed":"wrong"}', '[null,7,{"section":7,"open":true},{"section":"other","open":false}]']) test('1618 inner fold corrupt preference uses defaults: ' + value, () => {
  const f = fixture(), first = sections(f.paint())[0], storage = new Map([[first.dataset.coverFoldScope, value]]);
  const all = sections(fixture(storage).paint()); assert.equal(all[0].open, false); assert.equal(all[1].open, true);
});
test('1618 inner fold refused storage keeps explicit in-document open and closed choices', () => {
  const f = fixture(new Map(), true), first = f.paint(); fold(sections(first)[0], true); fold(sections(first)[1], false);
  const again = sections(f.paint()); assert.equal(again[0].open, true); assert.equal(again[1].open, false);
});
test('1618 inner fold storage events synchronize mounted surfaces and clear resets each default', () => {
  const f = fixture(), a = f.paint(), b = f.paint(), one = sections(a)[0], key = one.dataset.coverFoldScope;
  f.storage.set(key, JSON.stringify([{ section: one.dataset.coverFoldSection, open: true }])); f.events.get('storage')({ key });
  assert.equal(sections(a)[0].open, true); assert.equal(sections(b)[0].open, true);
  f.storage.clear(); f.events.get('storage')({ key: null }); assert.equal(sections(a)[0].open, false); assert.equal(sections(a)[1].open, true);
  f.events.get('storage')({ key: 'unrelated' }); assert.equal(sections(b)[0].open, false);
});
for (const field of ['viewer', 'topicId', 'rootId']) test('1618 inner fold reader scope isolates ' + field, () => {
  const f = fixture(), a = f.paint(); fold(sections(a)[0], true);
  const ctx = { ...context, [field]: 'different' }, patch = field === 'rootId' ? { root_id: 'different' } : {};
  assert.equal(sections(f.paint(patch, ctx))[0].open, false);
});
test('1618 inner fold nested/repeated headings retain independent choices and renamed headings use their default', () => {
  const f = fixture(), stands = '## Same {folded}\n\nA\n\n### Child\n\nB\n\n## Same {folded}\n\nC';
  const all = sections(f.paint({ stands })); assert.equal(all.length, 3); fold(all[2], true);
  const next = sections(f.paint({ stands: 'Intro\n\n' + stands + ' later' })); assert.deepEqual(next.map(s => s.open), [false, true, true]);
  assert.equal(sections(f.paint({ stands: stands.replaceAll('Same', 'Renamed') }))[2].open, false);
});
test('1262 mapped Unicode/CRLF heading links and following words keep original source positions', () => {
  const f = fixture(), stands = 'Intro\r\n\r\n## **Döne** [result](https://example.test/x) {folded}\r\n\r\nExact later 🐇 words';
  const sheet = f.paint({ stands }), label = summary(sections(sheet)[0]), body = sections(sheet)[0].children[1];
  assert.equal(label.textContent, 'Döne result'); assert.equal(label.querySelector('a').href, 'https://example.test/x');
  const done = textNodes(label).find(n => n.data === 'Döne'); assert.ok(done);
  assert.equal(sourcePosition(done, 1), stands.indexOf('Döne') + 1);
  const result = textNodes(label.querySelector('a'))[0]; assert.ok(result);
  assert.equal(sourcePosition(result, 1), stands.indexOf('[result]'));
  const words = textNodes(body).find(n => n.data.includes('Exact later')); assert.ok(words);
  assert.equal(sourcePosition(words, 3), stands.indexOf('Exact later') + 3);
  assert.equal(sourcePosition(textNodes(label).at(-1), textNodes(label).at(-1).data.length, true), stands.indexOf(' {folded}'));
});
for (const stands of ['Ordinary {folded}', '## Literal \\{folded}\n\nBody', '## `{folded}`\n\nBody', '## Literal {folded} extra\n\nBody']) test('1262 annotation is terminal cover heading syntax only: ' + stands, () => {
  const f = fixture(), sheet = f.paint({ stands }); assert.ok(sheet.textContent.includes('{folded}'));
  assert.ok(sections(sheet).every(s => s.tagName === 'DETAILS' && s.open));
});
test('1262 complete HTML fences retain their separate painter', () => {
  const sheet = fixture().paint({ stands: '# Literal\n```html\n<button>Run</button>\n```' });
  assert.equal(sections(sheet).length, 0); assert.equal(sheet.querySelector('iframe').getAttribute('sandbox'), 'allow-scripts');
});
test('1454 nine linked items start in closed Deep dive with all original routes and no counts', () => {
  const items = Array.from({ length: 9 }, (_, n) => item(n + 1, n === 5 ? 'Next' : 'Live · release ' + (440 + n)));
  const f = fixture(), sheet = f.paint({ items }), disclosure = group(sheet);
  assert.ok(disclosure); assert.equal(open(sheet), false); assert.equal(summary(disclosure).textContent, 'Items');
  assert.equal(rows(sheet).length, 9); assert.deepEqual(rows(sheet).map(r => r.querySelector('a').href), items.map(i => '?pipeline=isolated1262&item=' + i.number));
  assert.deepEqual(rows(sheet).map(r => r.querySelector('.cover-item-state').textContent), items.map(i => i.state));
});
test('1454 empty items add no group and a single item keeps its state in the row', () => {
  const f = fixture(); assert.equal(group(f.paint()), null);
  const sheet = f.paint({ items: [item(7, 'Review')] }); assert.equal(summary(group(sheet)).textContent, 'Items');
  assert.equal(rows(sheet)[0].querySelector('.cover-item-state').textContent, 'Review');
});
test('1262 generated-only cover still has its current item links and fold', () => {
  const f = fixture(), sheet = f.paint({ stands: null, items: [item(4, 'Next')], by: null, revision: 0 });
  assert.equal(open(sheet), false); assert.equal(rows(sheet)[0].querySelector('a').href, '?pipeline=isolated1262&item=4');
});
test('1262 count and state updates keep disclosure, summary, focused link, row and open choice connected', () => {
  const f = fixture(), items = [item(1), item(2, 'Next')], sheet = f.paint({ items }); toggle(sheet, true);
  const section = group(sheet), header = summary(section), row = rows(sheet)[0], link = row.querySelector('a'); link.focus();
  let detachments = 0; const remove = link.remove.bind(link); link.remove = () => { detachments++; remove(); };
  const next = f.paint({ items: [item(1, 'Live · release 459'), item(2), item(3, 'Next')], revision: 7 }, context, sheet);
  assert.equal(next, sheet); assert.equal(group(next), section); assert.equal(summary(section), header); assert.equal(open(next), true);
  assert.equal(rows(next)[0], row); assert.equal(row.querySelector('a'), link); assert.equal(link.isConnected, true); assert.equal(f.doc.activeElement, link); assert.equal(detachments, 0);
  assert.equal(summary(section).textContent, 'Items'); assert.equal(row.querySelector('.cover-item-state').textContent, 'Live · release 459');
});
test('1262 in-place input updates change the existing title/state without replacing its link', () => {
  const f = fixture(), i = item(1), sheet = f.paint({ items: [i] }), row = rows(sheet)[0], link = row.querySelector('a');
  i.title = 'Current title'; i.state = 'Next'; f.paint({ items: [i], revision: 8 }, context, sheet);
  assert.equal(rows(sheet)[0], row); assert.equal(link.textContent, 'Current title'); assert.equal(row.querySelector('.cover-item-state').textContent, 'Next');
});
test('1262 reorder and duplicate occurrences retain distinct item nodes and all current links', () => {
  const f = fixture(), a = item(1), b = item(2), sheet = f.paint({ items: [a, b, a] }), before = rows(sheet);
  assert.notEqual(before[0], before[2]); f.paint({ items: [b, a, a] }, context, sheet);
  assert.deepEqual(rows(sheet), [before[1], before[0], before[2]]); assert.equal(rows(sheet).length, 3);
});
test('1262 removing a focused item retires it and focuses the retained visible summary', () => {
  const f = fixture(), sheet = f.paint({ items: [item(1), item(2)] }); toggle(sheet, true);
  fold(group(sheet), true);
  const old = rows(sheet)[0]; old.querySelector('a').focus(); f.paint({ items: [item(2)] }, context, sheet);
  assert.equal(old.isConnected, false); assert.equal(rows(sheet).length, 1); assert.equal(f.doc.activeElement, summary(group(sheet)));
});
test('1262 removing then restoring the item list keeps the saved explicit open preference', () => {
  const f = fixture(), sheet = f.paint({ items: [item(1)] }); toggle(sheet, true);
  fold(group(sheet), true);
  f.paint({ items: [] }, context, sheet); assert.equal(group(sheet), null);
  f.paint({ items: [item(2)] }, context, sheet); assert.equal(open(sheet), true);
  assert.equal(group(sheet).open, true);
});
test('1262 generated group identity cannot collide with an authored Items heading', () => {
  const f = fixture(), sheet = f.paint({ stands: '## Items {folded}\n\nWritten words', items: [item(1)] });
  assert.notEqual(sections(sheet)[0].dataset.coverFoldSection, group(sheet).dataset.coverFoldSection);
  toggle(sheet, true); assert.equal(sections(sheet)[0].children[1].textContent, 'Written words');
});
test('1262 mounted feed/Reader disclosures share choices without changing an outer Reader fold', () => {
  const f = fixture(), a = f.paint({ items: [item(1)] }), b = f.paint({ items: [item(1)] });
  const outer = f.doc.createElement('details'); outer.open = true; outer.append(b); f.host.append(outer);
  toggle(a, true); assert.equal(open(b), true); assert.notEqual(button(a).getAttribute('aria-controls'), button(b).getAttribute('aria-controls'));
  toggle(b, false); assert.equal(open(a), false); assert.equal(outer.open, true);
});
test('1454 closing a mounted group moves focus to that surface’s Deep dive button', () => {
  const f = fixture(), a = f.paint({ items: [item(1)] }), b = f.paint({ items: [item(1)] }); toggle(a, true);
  rows(b)[0].querySelector('a').focus(); toggle(a, false);
  assert.equal(f.doc.activeElement, button(b)); assert.equal(open(b), false);
});
test('1262 metadata/payload changes retain selected standing words, summary focus and later writing', () => {
  const f = fixture(), sheet = f.paint({ items: [item(1)] }), words = sheet.querySelector('.cover-stands'), text = textNodes(words).find(n => n.data.includes('Finished'));
  assert.ok(text); f.doc.selection = { anchorNode: text, anchorOffset: 2, focusNode: text, focusOffset: 6 };
  const selection = f.doc.selection, header = summary(group(sheet)), field = f.doc.createElement('textarea'); field.value = 'Later exact writing'; header.focus();
  f.paint({ items: [item(1)], revision: 9, payload: { text: 'Current payload', kind: 'answer' } }, context, sheet);
  assert.equal(sheet.querySelector('.cover-stands'), words); assert.equal(text.isConnected, true); assert.equal(f.doc.selection, selection);
  assert.equal(summary(group(sheet)), header); assert.equal(f.doc.activeElement, header); assert.equal(field.value, 'Later exact writing');
});
for (const activation of ['pointer click', 'touch tap', 'Enter', 'Space']) test('1262 modeled ' + activation + ' toggle outcome uses the current disclosure preference owner', () => {
  const f = fixture(), sheet = f.paint({ items: [item(1)] }), header = button(sheet);
  assert.equal(header.tagName, 'BUTTON'); assert.equal(header.type, 'button'); header.focus();
  if (activation === 'Enter' || activation === 'Space') {
    let stopped = false;
    header.onkeydown({ key: activation === 'Enter' ? 'Enter' : ' ', stopPropagation() { stopped = true; } });
    assert.equal(stopped, true);
  }
  toggle(sheet, true);
  assert.equal(f.doc.activeElement, header); assert.equal(open(f.paint({ items: [item(1)] })), true);
  toggle(sheet, false); assert.equal(open(f.paint({ items: [item(1)] })), false);
});
for (const event of ['mouseover', 'wheel', 'swipe']) test('1262 ' + event + ' has no fold handler and leaves existing interaction ownership', () => {
  const f = fixture(), sheet = f.paint({ items: [item(1)] });
  assert.equal(button(sheet).listeners[event], undefined); assert.equal(button(sheet)['on' + event], undefined);
  assert.equal(open(sheet), false);
});
test('1262 rendering and folding leave supplied item, cover, wait and authority facts unchanged', () => {
  const f = fixture(), patch = { items: [item(1)], waiting: [{ text: 'Current wait', default: 'Keep current' }], refresh: { state: 'pending', recipient: 'writer' } }, before = JSON.stringify(patch);
  const sheet = f.paint(patch); toggle(sheet, true); assert.equal(JSON.stringify(patch), before);
  assert.ok(sheet.textContent.includes('Current wait')); assert.ok(sheet.textContent.includes('Keep current'));
});

test('1454 only changes in closed details mark the switch, until the reader opens it', () => {
  const f = fixture(), sheet = f.paint();
  const news = () => button(sheet).getAttribute('data-news') !== null;
  const update = text => f.paint({ sections: [{ key: 'what', text }] }, context, sheet);
  assert.equal(news(), false);
  f.paint({ waiting: [{ actor_id: context.viewer, text: 'Which route?' }] }, context, sheet);
  assert.equal(news(), false);
  update('First');
  assert.equal(news(), true);
  assert.equal(button(sheet).getAttribute('aria-description'), 'Details updated');
  update('First');
  assert.equal(news(), true);
  toggle(sheet, true);
  assert.equal(news(), false);
  update('Second');
  toggle(sheet, false);
  assert.equal(news(), false);
  update('Third');
  assert.equal(news(), true);
  assert.equal(f.storage.size, 0);
});

test('1454 NOW quotes its current source cell even after a prefix is inserted in How', () => {
  const { doc, paint } = fixture();
  doc.getSelection = () => null;
  const how = '| Step | State |\n| --- | --- |\n| **Check** path | now |';
  const make = (text, revision) => ({ ...base, revision, sections: [{ key: 'how', text }] });
  const card = paint(make(how, 1));
  for (const [text, revision] of [[how, 1], ['New context.\n\n' + how, 2]]) {
    if (revision > 1) coverSheet(doc, make(text, revision), context, card);
    const words = card.querySelector('.cover-now-step');
    assert.equal(words.text, 'Check path');
    assert.deepEqual(coverQuoteSource(words), { kind: 'cover', id: context.rootId, revision, part: 'section.how' });
    const { start, end } = coverPeekSpan(words);
    assert.equal(text.slice(start, end), '**Check** path');
  }
});

test('1618 pre-1454 saved choices restore verbatim within a single closed Deep dive', () => {
  const scope = 'theseus:cover-sections:1:["reader1262","topic1262","root1262"]';
  const ids = [['cover-help'], ['linked-items'], ['structured', 'why'], ['structured', 'settled']];
  const heading = JSON.stringify([JSON.stringify([2, '## Next']), 0]);
  const stored = JSON.stringify([heading, ...ids.map(id => ({ section: JSON.stringify(id), open: true }))]);
  const f = fixture(new Map([[scope, stored]]));
  const sheet = f.paint({ items: [item(1)], sections: [{ key: 'why', text: 'Plan' }, { key: 'settled', text: 'Yes' }] });
  assert.equal(open(sheet), false);
  const body = sheet.querySelector('.cover-deep-body');
  for (const id of ids) {
    const section = body.querySelectorAll('.cover-section').find(n => n.dataset.coverFoldSection === JSON.stringify(id));
    assert.equal(section.dataset.coverFoldScope, scope);
    assert.equal(section.open, true);
  }
  assert.equal(sections(sheet)[1].dataset.coverFoldSection, heading);
  assert.equal(sections(sheet)[1].open, false);
  assert.deepEqual([...f.storage], [[scope, stored]]);
});

test('1618 a preview jump reveals only its own ancestors and consumes one native toggle', () => {
  const f = fixture(), patch = { stands: '## More {folded}\n\n### Details {folded}\n\n[Preview](https://example.test/map)' };
  const sheet = f.paint(patch), copy = f.paint(patch);
  const [outer, inner] = sections(sheet);
  const link = inner.querySelector('a');
  coverSections.revealCoverDetails(button(sheet));
  assert.equal(open(sheet), false);
  coverSections.revealCoverDetails(link);
  assert.equal(open(sheet), true);
  for (const node of [outer, inner]) {
    assert.equal(node.open, true);
    node.listeners.toggle();
  }
  assert.equal(open(copy), false);
  assert.deepEqual(sections(copy).map(n => n.open), [false, false]);
  assert.equal(f.storage.size, 0);
  fold(inner, false);
  fold(inner, true);
  assert.equal(sections(copy)[1].open, true);
  assert.equal(sections(fixture(f.storage).paint(patch))[1].open, true);
});

test('1618 closing a mounted section restores focus to that copy’s summary', () => {
  const f = fixture(), patch = { items: [item(1)] };
  const a = f.paint(patch), b = f.paint(patch);
  toggle(a, true);
  fold(group(a), true);
  assert.equal(group(b).open, true);
  rows(b)[0].querySelector('a').focus();
  fold(group(a), false);
  assert.equal(group(b).open, false);
  assert.equal(f.doc.activeElement, summary(group(b)));
  assert.equal(open(b), true);
});

test('1618 Settled starts closed even with a strip, and a saved open still takes precedence', () => {
  const f = fixture();
  const patch = { sections: [{ key: 'settled', text: '| Slot | Task |\n| --- | --- |\n| Now | Check signs |' }] };
  const section = f.paint(patch).querySelector('.cover-structured-section');
  assert.equal(section.open, false);
  fold(section, true);
  assert.equal(fixture(f.storage).paint(patch).querySelector('.cover-structured-section').open, true);
});

test('1618 the row choice jump reveals every saved-closed ancestor without changing their defaults', () => {
  configureCoverActions({ sendChoices() {} });
  try {
    const { doc, paint, storage } = fixture();
    const stands = '## Plan {folded}\n\n### Map {folded}\n\n| Task | Do |\n|---|---|\n| Bridge | Edit / Keep |';
    const data = { ...base, stands, waiting: [{ actor_id: context.viewer, ask_id: 'choose-map',
      ask_seq: 20, revision: 1, text: 'Which tasks should we keep?', options: [], default: null }] };
    const sheet = paint(data);
    const folds = sections(sheet);
    assert.deepEqual(folds.map(n => n.open), [true, true]);
    for (const section of folds) {
      assert.equal(section.children[0].querySelector('.cover-choice-count').text, '· 1 row to choose');
      section.open = false;
      section.listeners.toggle();
    }
    const before = [...storage];
    sheet.querySelector('.cover-choice-destination').onclick({ stopPropagation() {} });
    assert.deepEqual(folds.map(n => n.open), [true, true]);
    assert.equal(doc.activeElement, sheet.querySelector('.cover-row-choice'));
    folds.forEach(n => n.listeners.toggle());
    coverSheet(doc, { ...data, waiting: [] }, context, sheet);
    assert.deepEqual(folds.map(n => n.open), [false, false]);
    assert.deepEqual([...storage], before);
  } finally {
    configureCoverActions(null);
  }
});
