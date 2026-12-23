// Links in a message's words and a click outside a pop-up (docs/links.md),
// below the browser: which words become a link and where it opens, on a small
// document; and which presses close a pop-up, on a dialog with a box. The
// native checks in tests/links_native.mjs press them in a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webLinks, wordNodes, linkWords, writtenLink, openLinksWith, nameTopicsWith, shareLinksFrom, messageLink, pageLink } from '../web/links.mjs';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';
import { inlineNodes } from '../web/message-format.mjs';
import { closeOnOutsideClick } from '../web/dismiss.mjs';
import { foldCard, paintFoldWords } from '../web/fold.mjs';
import { DossierSelection } from '../web/dossier-selection.mjs';

// A document that makes text nodes and elements, each element listening.
class Element {
  constructor(tag) { Object.assign(this, { tagName: tag.toUpperCase(), children: [], handlers: {}, dataset: {}, attributes: {}, textContent: '', className: '', href: '', target: '', rel: '' }); }
  addEventListener(name, fn) { (this.handlers[name] ??= []).push(fn); }
  replaceChildren(...nodes) { for (const node of this.children) node.parentNode = null; this.children = []; this.append(...nodes); }
  prepend(...nodes) { this.replaceChildren(...nodes, ...this.children); }
  append(...nodes) {
    for (const node of nodes.map(node => typeof node === 'string' ? doc.createTextNode(node) : node)) {
      if (node.parentNode) node.parentNode.children.splice(node.parentNode.children.indexOf(node), 1);
      node.parentNode = this; this.children.push(node);
    }
  }
  replaceChild(node, old) { this.children[this.children.indexOf(old)] = node; node.parentNode = this; old.parentNode = null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  get ownerDocument() { return doc; }
  get text() { return this.children.length ? this.children.map(child => child.text ?? child.data).join('') : this.textContent; }
  get classList() {
    return { contains: name => this.className.split(/\s+/).includes(name), toggle: (name, force) => {
      const names = new Set(this.className.split(/\s+/).filter(Boolean)), on = force ?? !names.has(name);
      if (on) names.add(name); else names.delete(name);
      this.className = [...names].join(' '); return Boolean(on);
    } };
  }
  matches(selector) { return selector.startsWith('.') ? this.classList.contains(selector.slice(1)) : this.tagName.toLowerCase() === selector.toLowerCase(); }
  querySelectorAll(selector) { return this.children.flatMap(node => node instanceof Element ? [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)] : []); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { for (let node = this; node; node = node.parentNode) if (node instanceof Element && node.matches(selector)) return node; return null; }
  remove() { if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
}
const doc = { createElement: tag => new Element(tag), createTextNode: data => ({ nodeType: 3, data, text: data }) };
const words = text => webLinks(text).map(link => text.slice(link.start, link.end));
// A click on an element, as the browser hands it to its listeners.
const click = (element, fields = {}) => {
  const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, stopped: false, prevented: false,
    stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; }, ...fields };
  for (const fn of element.handlers.click ?? []) fn(event);
  return event;
};
const here = (t, origin = 'https://theseus.example:5211') => {
  const previous = globalThis.location;
  globalThis.location = new URL(origin + '/?topic=t1');
  t.after(() => { globalThis.location = previous; openLinksWith(null); nameTopicsWith(() => null); shareLinksFrom(null); });
};

test('244 rail link gestures belong to the browser until selection starts, and middle-click always does', () => {
  const host = new Element('aside'), counter = new Element('span');
  host.contains = el => host.children.includes(el);
  host.querySelector = () => counter;
  const rows = ['one', 'two', 'three'].map(id => {
    const el = new Element('a');
    el.dataset.outcomeLink = 'https://example.test/' + id;
    el.matches = selector => selector === 'a[data-outcome-link]';
    el.closest = selector => selector.split(', ').some(part => el.matches(part)) ? el : null;
    host.append(el);
    return { key: id, el };
  });
  for (const el of [host, counter, ...rows.map(row => row.el)]) {
    el.getAttribute = name => el.attributes[name] ?? null;
    el.removeAttribute = name => { delete el.attributes[name]; };
  }
  const tree = { list: () => rows, go: () => {}, say: () => {} };
  const selection = new DossierSelection(host, () => tree, { changed: () => {}, offeredLimit: () => 100 });
  for (const { el } of rows)
    el.addEventListener('click', event => selection.click(Object.assign(event, { target: el })));
  for (const modifiers of [{ shiftKey: true }, { metaKey: true }, { button: 1 }]) {
    assert.equal(click(rows[1].el, modifiers).prevented, false);
    assert.equal(host.getAttribute('aria-multiselectable'), null);
  }
  const arrow = { target: rows[0].el, key: 'ArrowDown', shiftKey: true, preventDefault() {}, stopPropagation() {} };
  assert.equal(selection.key(arrow), true);
  assert.equal(counter.getAttribute('data-dossier-selection-count'), '2 selected');
  assert.equal(click(rows[2].el, { shiftKey: true }).prevented, true);
  assert.equal(selection.ids.size, 3);
  assert.equal(click(rows[1].el, { metaKey: true }).prevented, true);
  assert.equal(rows[1].el.getAttribute('aria-selected'), 'false');
  assert.equal(click(rows[2].el, { button: 1 }).prevented, false);
  assert.equal(click(rows[2].el).prevented, false);
  assert.ok(rows.every(({ el }) => el.getAttribute('aria-selected') === null));
});

test('247 a phone tap toggles only an active set and refuses the 101st target', () => {
  const host = new Element('aside'), counter = new Element('span');
  host.contains = el => host.children.includes(el);
  host.querySelector = () => counter;
  const rows = Array.from({ length: 101 }, (_, index) => {
    const el = new Element('a');
    el.isConnected = true;
    el.dataset.outcomeLink = 'https://example.test/' + index;
    el.matches = selector => selector === 'a[data-outcome-link]';
    el.closest = selector => selector.split(', ').some(part => el.matches(part)) ? el : null;
    host.append(el);
    return { key: String(index), el };
  });
  for (const el of [host, counter, ...rows.map(row => row.el)]) {
    el.getAttribute = name => el.attributes[name] ?? null;
    el.removeAttribute = name => { delete el.attributes[name]; };
  }
  const shown = [], tree = { list: () => rows, say() {} };
  const selection = new DossierSelection(host, () => tree, {
    changed() {}, offeredLimit: () => 100, phone: () => true, paintPhone: words => shown.push(words),
  });
  for (const { el } of rows) el.addEventListener('click', event => selection.click(Object.assign(event, { target: el })));
  assert.equal(click(rows[0].el, { detail: 1 }).prevented, false);
  assert.equal(host.getAttribute('aria-multiselectable'), null);
  assert.deepEqual(shown, []);
  selection.phoneItem(rows[0].el).act();
  assert.equal(shown.at(-1), '1 selected');
  for (const row of rows.slice(1)) assert.equal(click(row.el, { detail: 1 }).prevented, true);
  assert.equal(selection.ids.size, 100);
  assert.equal(shown.at(-1), '100 selected · limit 100');
  assert.equal(rows.at(-1).el.getAttribute('aria-selected'), 'false');
  assert.equal(click(rows[0].el, { detail: 1 }).prevented, true);
  assert.equal(shown.at(-1), '99 selected');
  selection.clear();
  assert.equal(shown.at(-1), '');
  assert.equal(click(rows[0].el, { detail: 1 }).prevented, false);
});

test('only an http or https address is a link, and one written inside a word is not', () => {
  assert.deepEqual(words('see https://a.example/x and http://b.example'), ['https://a.example/x', 'http://b.example']);
  assert.deepEqual(words('HTTPS://A.EXAMPLE/Path'), ['HTTPS://A.EXAMPLE/Path'], 'the scheme in capitals is still a web address');
  for (const text of ['javascript:alert(1)', 'ftp://a.example/x', 'mailto:tony@example.com', 'file:///etc/hosts', 'data:text/html,<b>x</b>', 'www.example.com', 'https://', 'https://?x'])
    assert.deepEqual(words(text), [], text + ' is words');
  assert.deepEqual(words('xhttps://a.example/x 1https://b.example'), [], 'a scheme run on from a word or number is not an address');
  assert.deepEqual(words('caféhttps://a.example/x 日本https://b.example e\u0301https://c.example'), [], 'in any script: a letter, or a mark that is part of one');
  assert.deepEqual(words('$https://a.example/x 。https://b.example'), ['https://a.example/x', 'https://b.example'], 'punctuation and symbols are no part of a word');
  assert.deepEqual(words('(https://a.example/x)'), ['https://a.example/x'], 'an opening bracket before it is not part of a word');
  assert.equal(webLinks('go https://a.example/a b')[0].href, 'https://a.example/a', 'the link goes where its words say');
  assert.deepEqual(webLinks(''), []);
  assert.deepEqual(webLinks(undefined), [], 'no words, no links');
});

test('an address ends at a space, angle bracket, quote mark or ellipsis, and leaves sentence punctuation and an unopened bracket outside', () => {
  assert.deepEqual(words('Shipped: https://a.example/r21. Next https://b.example/x?y=1, then https://c.example/z!'), ['https://a.example/r21', 'https://b.example/x?y=1', 'https://c.example/z']);
  assert.deepEqual(words('done https://a.example/x... and https://b.example/y;:?!'), ['https://a.example/x', 'https://b.example/y']);
  assert.deepEqual(words('(see https://a.example/x)'), ['https://a.example/x'], 'a closing bracket it did not open stays outside');
  assert.deepEqual(words('https://en.example/wiki/Foo_(bar)'), ['https://en.example/wiki/Foo_(bar)'], 'a bracket it opened is its own');
  assert.deepEqual(words('[https://a.example/x] {https://b.example/y}'), ['https://a.example/x', 'https://b.example/y']);
  assert.deepEqual(words('<https://a.example/x>"https://b.example/y"\'https://c.example/z\'`https://d.example`'), ['https://a.example/x', 'https://b.example/y', 'https://c.example/z', 'https://d.example']);
  assert.deepEqual(words('“https://a.example/x” ‘https://b.example/y’ https://c.example/z…more'), ['https://a.example/x', 'https://b.example/y', 'https://c.example/z']);
  assert.deepEqual(words('one\nhttps://a.example/x\ttwo'), ['https://a.example/x']);
  assert.deepEqual(words('*https://a.example/x*'), ['https://a.example/x'], 'emphasis marks stay outside');
  assert.deepEqual(words('**https://a.example/x** _https://b.example/y_ __https://c.example/z__ ~~https://d.example/w~~ (https://e.example/v_~*).'),
    ['https://a.example/x', 'https://b.example/y', 'https://c.example/z', 'https://d.example/w', 'https://e.example/v'], 'every mark a line reads (*, _, ~) stays outside, as GFM leaves it');
  assert.deepEqual(words('https://a.example/a_b~c*d'), ['https://a.example/a_b~c*d'], 'a mark inside an address is its own');
  assert.deepEqual(words('x_https://a.example/x a~https://b.example/y'), ['https://a.example/x', 'https://b.example/y'], 'a mark before an address is no word it continues');
});

test('an excerpt leaves an address it may have cut short as words, and keeps every whole one', () => {
  const partial = text => webLinks(text, { partial: true }).map(link => text.slice(link.start, link.end));
  assert.deepEqual(partial('read https://a.example/long-pa'), [], 'running to the end of an excerpt');
  assert.deepEqual(partial('read https://a.example/long-pa…'), [], 'running to the ellipsis that ends it');
  assert.deepEqual(partial('read https://a.example/long-pa  '), [], 'running to the end, spaces aside');
  assert.deepEqual(partial('https://a.example/x then more words'), ['https://a.example/x'], 'an address with words after it is whole');
  assert.deepEqual(words('read https://a.example/long-path'), ['https://a.example/long-path'], 'the whole message keeps its last address');
});

test('the words are text nodes and anchors, never markup, and every other word is kept as it was', () => {
  const text = '<b>bold</b> & https://a.example/x?a=1&b=<2> done.';
  const nodes = wordNodes(text, { doc });
  assert.deepEqual(nodes.map(node => node.tagName ?? '#text'), ['#text', 'A', '#text']);
  assert.equal(nodes[0].data, '<b>bold</b> & ', 'the markup is words in a text node');
  assert.equal(nodes.map(node => node.text).join(''), text, 'every character is drawn once, in order');
  assert.deepEqual(wordNodes('', { doc }).map(node => node.data), [''], 'no words: one empty text node');
  assert.deepEqual(wordNodes('https://a.example', { doc }).map(node => node.tagName ?? '#text'), ['A'], 'an address alone is one anchor');
  const host = new Element('span');
  assert.equal(linkWords(host, 'see https://a.example/x.'), host, 'linkWords hands back its host');
  assert.equal(host.text, 'see https://a.example/x.');
  assert.deepEqual(host.children.map(node => node.tagName ?? '#text'), ['#text', 'A', '#text']);
});

test('a link elsewhere opens in a new tab without the page behind, and its click presses nothing around it', t => {
  here(t);
  const opened = [];
  openLinksWith((route, title) => opened.push([route, title]));
  const [a] = wordNodes('https://other.example/x', { doc });
  assert.deepEqual([a.href, a.target, a.rel, a.className], ['https://other.example/x', '_blank', 'noopener noreferrer', 'words-link']);
  const event = click(a);
  assert.deepEqual([event.stopped, event.prevented, opened], [true, false, []], 'the browser follows it; the card under it hears nothing');
  // The same origin but not one of this Theseus's places is elsewhere too.
  for (const address of ['https://theseus.example:5211/api/bootstrap', 'https://theseus.example:5211/?topic=t1&x=2', 'https://theseus.example:5212/?topic=t2', 'http://theseus.example:5211/?topic=t2'])
    assert.equal(wordNodes(address, { doc })[0].target, '_blank', address + ' opens in a new tab');
});

test('a link to one of this Theseus\'s places opens it here, and a modified click is left to the browser', t => {
  here(t);
  const opened = [];
  openLinksWith((route, title) => opened.push([route, title]));
  const [topic] = wordNodes('https://theseus.example:5211/?topic=t-other', { doc });
  assert.deepEqual([topic.href, topic.target], ['?topic=t-other', '']);
  const event = click(topic);
  assert.deepEqual([event.stopped, event.prevented], [true, true]);
  assert.deepEqual(opened, [[{ kind: 'topic', id: 't-other' }, 'https://theseus.example:5211/?topic=t-other']]);
  opened.length = 0;
  const [outcome] = wordNodes('https://theseus.example:5211/?workspace=building-theseus', { doc });
  click(outcome);
  const [home] = wordNodes('https://theseus.example:5211/', { doc });
  click(home);
  assert.deepEqual(opened.map(([route]) => route), [{ kind: 'workspace', id: 'building-theseus' }, { kind: 'root' }]);
  assert.equal(home.href, '/');
  opened.length = 0;
  for (const fields of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const modified = click(topic, fields);
    assert.deepEqual([modified.stopped, modified.prevented], [true, false], JSON.stringify(fields) + ' is the browser\'s own');
  }
  assert.deepEqual(opened, [], 'no modified click opens it here');
  // A place a link cannot open here (a new outcome's form) opens in a new tab.
  assert.equal(wordNodes('https://theseus.example:5211/?new=outcome&intent=i1', { doc })[0].target, '_blank');
});

// A dialog laid out with a box, and the page's window, each listening.
function popup({ box = { left: 400, right: 1000, top: 100, bottom: 700 }, open = true } = {}) {
  const win = { handlers: {}, addEventListener(name, fn, capture) { assert.equal(capture, true, 'seen on the way down'); this.handlers[name] = fn; } };
  const dialog = { open, inner: null, handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; },
    getBoundingClientRect: () => box, querySelector: selector => (assert.equal(selector, '[role="dialog"]:not([hidden])'), dialog.inner) };
  let closed = 0;
  closeOnOutsideClick(dialog, () => { closed++; dialog.open = false; }, win);
  const at = (x, y, target = dialog, more = {}) => ({ target, clientX: x, clientY: y, button: 0, isPrimary: true, ...more });
  // A press and its release: pointerdown where it starts, then the click the
  // browser sends to the common ancestor, at the point where it ends.
  const press = (down, up = down) => { win.handlers.pointerdown(down); dialog.handlers.click(up); };
  return { dialog, at, press, closed: () => closed };
}

test('a press that starts and ends outside a pop-up closes it, on every side, as its × does', () => {
  for (const [x, y] of [[399, 400], [1000, 400], [700, 99], [700, 700], [5, 5]]) {
    const p = popup();
    p.press(p.at(x, y));
    assert.equal(p.closed(), 1, `${x},${y} is outside`);
  }
});

test('a press inside, a drag out of it or into it, and a press while it is shut leave a pop-up alone', () => {
  const inside = popup();
  inside.press(inside.at(999, 699));
  assert.equal(inside.closed(), 0, 'on its own empty space, inside its box');
  const field = {};
  const dragOut = popup();
  dragOut.press(dragOut.at(600, 400, field), dragOut.at(50, 400));
  assert.equal(dragOut.closed(), 0, 'a selection started in its writing and let go on the backdrop');
  const dragIn = popup();
  dragIn.press(dragIn.at(50, 400), dragIn.at(600, 400));
  assert.equal(dragIn.closed(), 0, 'started on the backdrop and let go inside');
  const target = popup();
  target.press(target.at(50, 400), target.at(50, 400, field));
  assert.equal(target.closed(), 0, 'a click whose target is inside is not on the backdrop');
  const shut = popup({ open: false });
  shut.press(shut.at(50, 400));
  assert.equal(shut.closed(), 0, 'a shut pop-up is not closed again');
  // One press is one decision: a release with no press of its own after it does nothing.
  const once = popup();
  once.press(once.at(50, 400), once.at(600, 400));
  once.dialog.handlers.click(once.at(50, 400));
  assert.equal(once.closed(), 0, 'the press that went inside is spent');
});

test('only the primary button\'s press closes a pop-up, and one that closes a smaller pop-up inside it closes only that', () => {
  for (const more of [{ button: 2 }, { button: 1 }, { isPrimary: false }]) {
    const p = popup();
    p.press(p.at(50, 400, undefined, more));
    assert.equal(p.closed(), 0, JSON.stringify(more));
  }
  const nested = popup();
  nested.dialog.inner = { role: 'dialog' };
  // The smaller pop-up's own press handler removes it on the way down; the
  // outer one has already seen it was open.
  nested.press(nested.at(50, 400));
  assert.equal(nested.closed(), 0, 'the press closed the color picker, not the Reader');
  nested.dialog.inner = null;
  nested.press(nested.at(50, 400));
  assert.equal(nested.closed(), 1, 'the next press outside closes it');
});

test('a folded message\'s line shows its first line\'s web addresses as links, and one an excerpt may have cut as words', () => {
  const previous = globalThis.document;
  globalThis.document = doc;
  try {
    const folded = item => {
      const fold = foldCard(Object.assign(new Element('button'), { setAttribute() {} }), { id: 'm1', seq: 1, author_id: 'aim-core', addressees: ['aim-ux'], ...item }, doc);
      const words = fold.children[0].children[1];
      return { text: words.text, links: words.children.filter(node => node.tagName === 'A').map(a => a.textContent) };
    };
    assert.deepEqual(folded({ body: 'The run is https://ci.example/run/7 now.\nMore below.' }),
      { text: ' to aim-ux: The run is https://ci.example/run/7 now.', links: ['https://ci.example/run/7'] });
    assert.deepEqual(folded({ body: 'Logs: https://ci.example/run/7\nhttps://ci.example/run/8', preview: true }).links, ['https://ci.example/run/7'],
      'an excerpt cut after its first line leaves that line whole');
    assert.deepEqual(folded({ body: 'Logs: https://ci.example/run/7-and-the-rest', preview: true }).links, [],
      'an excerpt of one line may end inside its address, so the address is words');
    assert.deepEqual(folded({ body: 'Logs: https://ci.example/run/7-and-the-rest', preview: false }).links, ['https://ci.example/run/7-and-the-rest']);
    const reply = { author_kind: 'agent', reply_to: 'm-parent', reply_basis: { reason: 'Answers the whole post.', reason_format: 2 } };
    const basis = '> Answers the whole post.\n\n';
    const longQuote = 'q'.repeat(1074);
    assert.deepEqual(folded({ ...reply, reply_basis: { excerpt: longQuote }, body: '> ' + longQuote.slice(0, 1022),
      preview: true, reply_words_preview: { tail: 'I verified the schedule. https://ci.example/run/7', partial: false } }),
    { text: ' to aim-ux: I verified the schedule. https://ci.example/run/7', links: ['https://ci.example/run/7'] });
    assert.deepEqual(folded({ ...reply, reply_basis: { excerpt: longQuote }, body: '> ' + longQuote.slice(0, 1022),
      preview: true, reply_words_preview: { tail: 'I verified the schedule. https://ci.example/run/cut', partial: true } }).links, []);
    const almostFullQuote = longQuote.slice(0, 1018);
    assert.equal(folded({ ...reply, reply_basis: { excerpt: almostFullQuote }, body: '> ' + almostFullQuote + '\n\n**',
      preview: true, reply_words_preview: { tail: 'I verified the schedule.**', partial: false } }).text,
    ' to aim-ux: I verified the schedule.');
    assert.deepEqual(folded({ ...reply, body: basis + '**Run**: https://ci.example/run/a__b\nMore below.' }),
      { text: ' to aim-ux: Run: https://ci.example/run/a__b', links: ['https://ci.example/run/a__b'] });
    assert.deepEqual(folded({ ...reply, body: basis + 'https://ci.example/run/cut', preview: true }),
      { text: ' to aim-ux: https://ci.example/run/cut', links: [] });
    assert.deepEqual(folded({ ...reply, body: basis + '> https://ci.example/run/cut', preview: true }),
      { text: ' to aim-ux: “https://ci.example/run/cut”', links: [] });
    assert.deepEqual(folded({ ...reply, body: basis + '> https://ci.example/run/whole', preview: false }).links,
      ['https://ci.example/run/whole']);
    assert.deepEqual(folded({ body: 'Logs: https://ci.example/run/7\nMore https://ci.example/run/7', preview: true }).links,
      ['https://ci.example/run/7'], 'a repeated address on a later line cannot make the first address partial');
    assert.deepEqual(folded({ ...reply, body: basis + 'https://ci.example/run/' + 'a'.repeat(230) }).links, []);
  } finally { globalThis.document = previous; }
});

test('a retracted folded link keeps its destination and original-word strike outside the terminal label', t => {
  here(t);
  const previous = globalThis.document; globalThis.document = doc;
  t.after(() => { globalThis.document = previous; });
  const item = { id: 'retracted-link', seq: 1, author_id: 'writer', addressees: ['reader'],
    body: 'Original link https://other.example/kept', removal: { kind: 'retracted', by: 'writer', at_ms: 1234567890000 } };
  const fold = foldCard(new Element('article'), item, doc);
  for (let paint = 0; paint < 2; ++paint) {
    paintFoldWords(fold, item);
    const words = fold.querySelector('.fold-words'), link = words.querySelector('a');
    assert.equal(words.text, ' to reader: ' + item.body);
    assert.equal(link.href, 'https://other.example/kept');
    assert.equal(link.closest('.retracted-words'), words, 'the original link is inside the struck word span');
    const pressed = click(link);
    assert.deepEqual([pressed.stopped, pressed.prevented, link.target], [true, false, '_blank']);
    const labels = fold.querySelectorAll('.message-retracted');
    assert.equal(labels.length, 1, 'repaint retains one terminal label');
    const time = labels[0].querySelector('time');
    assert.equal(time.dataset.ms, String(item.removal.at_ms));
    assert.equal(labels[0].closest('.retracted-words'), null);
    assert.equal(time.closest('.retracted-words'), null);
  }
  paintFoldWords(fold, { ...item, removal: null });
  assert.equal(fold.querySelector('.fold-words').classList.contains('retracted-words'), false, 'a different fixture state leaves no stale word decoration');
  assert.equal(fold.querySelector('.message-retracted'), null);
  assert.equal(fold.querySelector('a').href, 'https://other.example/kept');
});

// docs/links.md, "A message's link" and "Topics named in a message".
const T1 = 't-' + '1'.repeat(32), T2 = 't-' + 'a'.repeat(32), NOWHERE = 't-' + 'f'.repeat(32);
const names = new Map([[T1, 'Launch copy'], [T2, 'Where the plan carried on']]);
// What wordNodes drew: each node as its words, or an anchor as [shown, title, href].
const drawn = nodes => nodes.map(node => node.tagName === 'A' ? [node.textContent, node.title ?? '', node.href] : node.data);

test('a message\'s link names its topic and the message, and opens that message from this address or the tailnet one', t => {
  here(t, 'http://127.0.0.1:5210');
  const route = { kind: 'topic', id: T1, message: 'm-1' };
  assert.equal(routeHref(route), `?topic=${T1}&message=m-1`);
  assert.deepEqual(parseRoute(new URL(`http://127.0.0.1:5210/?topic=${T1}&message=m-1`)), route);
  assert.deepEqual(parseRoute(new URL(`http://127.0.0.1:5210/?message=m-1&topic=${T1}`)), route, 'in either order');
  assert.throws(() => parseRoute(new URL('http://127.0.0.1:5210/?message=m-1')), /incomplete or ambiguous/, 'a message names its topic');
  assert.throws(() => routeHref({ kind: 'topic', id: T1, message: '' }), /incomplete or ambiguous/);
  // Copied with no tailnet address: this page's own.
  assert.equal(messageLink(T1, 'm-1'), `http://127.0.0.1:5210/?topic=${T1}&message=m-1`);
  const phone = `https://mac.example.ts.net:5210/?topic=${T1}&message=m-1`;
  assert.equal(wordNodes(phone, { doc })[0].target, '_blank', 'another origin is elsewhere while the instance names none');
  shareLinksFrom('https://mac.example.ts.net:5210');
  assert.equal(messageLink(T1, 'm-1'), phone, 'copied on the Mac, it names the address a phone reaches');
  const opened = [];
  openLinksWith((target, title, link) => opened.push([target, title, link]));
  const [a] = wordNodes(phone, { doc });
  assert.deepEqual([a.href, a.target], [`?topic=${T1}&message=m-1`, ''], 'the tailnet address is one of this Theseus\'s places, here too');
  click(a);
  assert.deepEqual(opened.map(([target]) => target), [route]);
  assert.equal(opened[0][2], a, 'the page hears which link was pressed, to give it the focus back');
  shareLinksFrom('');
  assert.equal(messageLink(T1, 'm-1'), `http://127.0.0.1:5210/?topic=${T1}&message=m-1`, 'an empty origin names none');
});

// docs/links.md, "A Notebook page's link".
test('a Notebook page\'s link names its Notebook and the page, latest or at a revision, and opens it here from this address or the tailnet one', t => {
  here(t, 'http://127.0.0.1:5210');
  const latest = { kind: 'topic', id: T1, page: 'n-1' }, revised = { kind: 'topic', id: T1, page: 'n-1', revision: '3' };
  const outcome = { kind: 'workspace', id: 'w-1', page: 'n-2' }, outcomeAt = { kind: 'workspace', id: 'w-1', page: 'n-2', revision: '1' };
  assert.equal(routeHref(latest), `?topic=${T1}&page=n-1`);
  assert.equal(routeHref(revised), `?topic=${T1}&page=n-1&revision=3`);
  assert.equal(routeHref(outcomeAt), '?workspace=w-1&page=n-2&revision=1');
  for (const route of [latest, revised, outcome, outcomeAt]) assert.deepEqual(parseRoute(new URL('http://127.0.0.1:5210/' + routeHref(route))), route);
  assert.deepEqual(parseRoute(new URL(`http://127.0.0.1:5210/?revision=3&page=n-1&topic=${T1}`)), revised, 'in any order');
  for (const bad of [`?topic=${T1}&revision=3`, `?topic=${T1}&page=n-1&revision=0`, `?topic=${T1}&page=n-1&revision=x`,
    `?topic=${T1}&page=n-1&message=m-1`, '?page=n-1', '?workspace=w-1&revision=2', `?topic=${T1}&page=`]) {
    assert.throws(() => parseRoute(new URL('http://127.0.0.1:5210/' + bad)), /incomplete or ambiguous/, bad);
  }
  // A page is named alone, never with a message, and a revision only with its page.
  assert.throws(() => routeHref({ kind: 'topic', id: T1, message: 'm-1', page: 'n-1' }), /incomplete or ambiguous/);
  assert.throws(() => routeHref({ kind: 'workspace', id: 'w-1', revision: '2' }), /incomplete or ambiguous/);
  assert.throws(() => routeHref({ kind: 'topic', id: T1, page: 'n-1', revision: '02' }), /incomplete or ambiguous/);
  // Copied with no tailnet address: this page's own; with one, the address a phone reaches.
  assert.equal(pageLink({ kind: 'topic', id: T1 }, 'n-1'), `http://127.0.0.1:5210/?topic=${T1}&page=n-1`);
  shareLinksFrom('https://mac.example.ts.net:5210');
  assert.equal(pageLink({ kind: 'workspace', id: 'w-1' }, 'n-2', 1), 'https://mac.example.ts.net:5210/?workspace=w-1&page=n-2&revision=1');
  assert.throws(() => pageLink({ kind: 'message', id: 'm-1' }, 'n-1'), /Notebook/);
  // Pasted into a message, each is one of this Theseus's places, and a press opens it here.
  const opened = [];
  openLinksWith(target => opened.push(target));
  const text = `Results: ${pageLink({ kind: 'workspace', id: 'w-1' }, 'n-2', 1)} and http://127.0.0.1:5210/?topic=${T1}&page=n-1.`;
  const anchors = wordNodes(text, { doc }).filter(node => node.tagName === 'A');
  assert.deepEqual(anchors.map(a => [a.href, a.target]), [['?workspace=w-1&page=n-2&revision=1', ''], [`?topic=${T1}&page=n-1`, '']]);
  for (const a of anchors) click(a);
  assert.deepEqual(opened, [outcomeAt, latest]);
});

test('a link to a page in a topic\'s Notebook shows "Notebook page in" and the topic\'s name', t => {
  here(t);
  nameTopicsWith(id => names.get(id) ?? null);
  assert.deepEqual(drawn(wordNodes(`See https://theseus.example:5211/?topic=${T1}&page=n-1&revision=2 now`, { doc })),
    ['See ', ['Notebook page in Launch copy', '', `?topic=${T1}&page=n-1&revision=2`], ' now']);
});

test('a link to an outcome\'s conversation, its pipeline or one of its items opens here', t => {
  here(t);
  const opened = [];
  openLinksWith(target => opened.push(target));
  for (const address of ['https://theseus.example:5211/?conversation=w1', 'https://theseus.example:5211/?pipeline=w1', 'https://theseus.example:5211/?pipeline=w1&item=24']) {
    const [a] = wordNodes(address, { doc });
    assert.equal(a.target, '', address + ' opens here');
    click(a);
  }
  assert.deepEqual(opened, [{ kind: 'conversation', id: 'w1' }, { kind: 'pipeline', id: 'w1' }, { kind: 'item', id: 'w1', item: '24' }]);
});

test('a topic\'s id standing on its own is a link that shows the topic\'s name and opens it; one run into a word or the page cannot name stays words', t => {
  here(t);
  nameTopicsWith(id => names.get(id) ?? null);
  const opened = [];
  openLinksWith((target, title) => opened.push([target, title]));
  const text = `See ${T1}, then x${T2} and ${T2}x and ${T2}-2 and ${NOWHERE}.`;
  assert.deepEqual(drawn(wordNodes(text, { doc })), ['See ', ['Launch copy', '', `?topic=${T1}`],
    `, then x${T2} and ${T2}x and ${T2}-2 and `, NOWHERE, '.'], 'the id no topic answers to is words, in its own text node');
  assert.deepEqual(words(`(${T2})`), [T2], 'a bracket is not part of a word');
  assert.deepEqual(words(`_${T1}_ __${T2}__ ~~${T1}~~ *${T2}*`), [T1, T2, T1, T2], 'nor is a mark: an id in italics, bold or struck words is its own');
  assert.deepEqual(words('t-' + '1'.repeat(31) + ' t-' + 'A'.repeat(32)), ['t-' + '1'.repeat(31)], 'prefixes use lowercase hex digits');
  const [, link] = wordNodes(text, { doc });
  assert.equal(link.dataset.words, String(T1.length), 'the Reader counts the words the link stands for');
  click(link);
  assert.deepEqual(opened, [[{ kind: 'topic', id: T1 }, 'Launch copy']]);
  // An id inside an address is the address's, drawn once.
  assert.deepEqual(webLinks(`https://theseus.example:5211/?topic=${T1}`).length, 1);
});

test('a link to a topic shows its name, a link to a message shows "Message in" and its topic\'s name, and one the page cannot name shows its address', t => {
  here(t);
  nameTopicsWith(id => names.get(id) ?? null);
  const topic = `https://theseus.example:5211/?topic=${T1}`, message = `https://theseus.example:5211/?topic=${T2}&message=m-9`;
  const unnamed = `https://theseus.example:5211/?topic=${NOWHERE}`;
  assert.deepEqual(drawn(wordNodes(`${topic} ${message} ${unnamed}`, { doc })), [['Launch copy', '', `?topic=${T1}`], ' ',
    ['Message in Where the plan carried on', '', `?topic=${T2}&message=m-9`], ' ', [unnamed, '', `?topic=${NOWHERE}`]]);
  // A namer that fails is a name not known.
  nameTopicsWith(() => { throw Error('no read'); });
  assert.deepEqual(drawn(wordNodes(`${T1} ${topic}`, { doc })), [T1, ' ', [topic, '', `?topic=${T1}`]]);
});

test('a name the page must read first arrives in place: a bare id becomes its link then, and one that cannot be named stays words', async t => {
  here(t);
  const reads = new Map([[T1, Promise.resolve('Launch copy')], [NOWHERE, Promise.resolve(null)], [T2, Promise.reject(Error('offline'))]]);
  nameTopicsWith(id => reads.get(id));
  const host = new Element('span');
  linkWords(host, `${T1} ${NOWHERE} ${T2} https://theseus.example:5211/?topic=${T1}`);
  assert.deepEqual(host.children.map(node => node.tagName ?? '#text'), ['#text', '#text', '#text', '#text', '#text', '#text', 'A'],
    'until the names arrive, a bare id is words and an address is its link');
  await Promise.allSettled(reads.values()); await null;
  assert.deepEqual(drawn(host.children), [['Launch copy', '', `?topic=${T1}`], ' ', NOWHERE, ' ', T2, ' ',
    ['Launch copy', '', `?topic=${T1}`]]);
  assert.equal(host.text, `Launch copy ${NOWHERE} ${T2} Launch copy`);
});


test('864 authored query link renders and uses the existing opener while invalid relative targets stay words', t => {
  here(t); const target = '?topic=Landing&page=n-864';
  const link = writtenLink(target); assert.ok(link, 'accepted query is an in-app written link');
  assert.deepEqual(link.route, { kind: 'topic', id: 'Landing', page: 'n-864' });
  const nodes = inlineNodes('[The smoke checks](' + target + ')', { doc });
  const anchor = nodes.find(node => node.tagName === 'A'); assert.ok(anchor);
  assert.equal(anchor.text, 'The smoke checks');
  const opened = []; openLinksWith((...args) => opened.push(args));
  assert.equal(click(anchor).prevented, true); assert.equal(opened.length, 1);
  assert.deepEqual(opened[0][0], link.route);
  assert.equal(opened[0][3], true, 'only the authored query asks the app to resolve a label');
  const [ordinary] = inlineNodes('[Next](https://theseus.example:5211/?topic=Landing)', { doc });
  click(ordinary); assert.equal(opened.at(-1)[3], false, 'full addresses retain the existing navigation path');
  for (const bad of ['?bogus=yes', '?topic=Landing&topic=Other', '?topic=Landing&page=n&message=m',
    '/?bogus=yes', '/?topic=Landing&topic=Other', '/?topic=Landing&page=n&message=m',
    '/foo/?topic=Landing', '/etc/passwd', '/foo', '//elsewhere.invalid/?topic=Landing',
    'javascript:alert(1)', 'data:text/html,test', '#topic=Landing']) assert.equal(writtenLink(bad), null, bad);
  assert.equal(pageLink({ kind: 'topic', id: 't-864' }, 'n-864'), 'https://theseus.example:5211/?topic=t-864&page=n-864', 'copied links stay full and id-based');
});

test('657 slash-form written links open the same Notebook and message destinations in place', t => {
  here(t);
  const opened = [];
  openLinksWith((...args) => opened.push(args));
  for (const target of ['?topic=Landing&page=n-864', '?topic=Landing&message=m-657']) {
    const plain = writtenLink(target);
    const [queryAnchor] = inlineNodes(`[Open the source](${target})`, { doc });
    for (const destination of ['/' + target, '</' + target + '>']) {
      const [anchor] = inlineNodes(`[Open the source](${destination})`, { doc });
      assert.equal(anchor.tagName, 'A', destination);
      assert.equal(anchor.href, queryAnchor.href);
      assert.equal(click(anchor).prevented, true);
      assert.deepEqual(opened.at(-1)[0], plain.route);
      assert.equal(opened.at(-1)[3], true, 'slash links ask the same opener to resolve the destination');
    }
  }
});

test('660 written and bare link targets use the same address boundaries as Core', t => {
  here(t, 'https://ours.example');
  const cases = JSON.parse(readFileSync(new URL('./fixtures/internal_links_660_bare.json', import.meta.url)));
  for (const [text, expected] of cases) {
    const host = doc.createElement('div');
    host.append(...inlineNodes(text, { doc }));
    const links = host.querySelectorAll('.words-link');
    const destinations = links.map(link => link.matches('.words-reference') ? null : new URL(link.href, globalThis.location).href);
    assert.deepEqual(destinations, expected.map(value => /^https?:/.test(value) ? value : null), text);
  }
});

test('standalone Theseus IDs accept 8 through 32 lowercase hex digits, including punctuation boundaries', () => {
  for (const prefix of ['m', 't', 'n', 'wiki', 'kp', 'k']) {
    for (const length of [8, 17, 31, 32]) {
      const id = prefix + '-' + 'abc90def'.repeat(4).slice(0, length);
      assert.deepEqual(words('(' + id + '), “' + id + '” — ' + id + '.'), [id, id, id]);
      for (const join of ['é', '4', 'Ω', '-', '𐐀']) {
        assert.deepEqual(words(join + id + ' ' + id + join + 'Q'), []);
      }
      const url = 'https://example.test/' + id;
      assert.deepEqual(words(url + ' ' + id), [url, id]);
    }
    assert.deepEqual(words(['abc1234', 'a'.repeat(33), 'abc1234A', '12345678z'].map(x => prefix + '-' + x).join(' ')), []);
  }
  assert.deepEqual(words('c-abcdefab M-12345678 note-12345678'), []);
  assert.deepEqual(webLinks('m-12345678…', { partial: true }), [], 'a clipped spelling could name another object');
});

test('literal and folded previews keep IDs in code and authored labels out of lookup', async t => {
  here(t);
  const links = await import('../web/links.mjs');
  const { proseIdOffsets } = await import('../web/message-format.mjs');
  const batches = [];
  links.resolveIdsWith(async ids => { batches.push(ids); return []; }, proseIdOffsets);
  t.after(() => links.resolveIdsWith(null));
  const source = '`m-11111111`  **m-22222222** [k-33333333](?topic=t1)\n\n```\nwiki-44444444\n```';
  assert.equal(wordNodes(source, { doc }).map(node => node.data ?? node.textContent).join(''), source);
  const old = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = old; });
  const fold = body => foldCard(new Element('button'), { id: 'm1', seq: 1, author_id: 'aim-core', addressees: ['aim-ux'], body }, doc);
  fold('`m-55555555` and **n-66666666**');
  fold('```\nkp-77777777\n```');
  fold('See `m-88888888 here\nacross lines`.');
  fold('[See m-99999999 here\nacross lines](?topic=t1)');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(batches, [['m-22222222', 'n-66666666']]);
});

async function previewLookups(t) {
  here(t);
  const links = await import('../web/links.mjs');
  const { proseIdOffsets } = await import('../web/message-format.mjs');
  const seen = [], old = globalThis.document;
  globalThis.document = doc;
  links.resolveIdsWith(async ids => { seen.push(...ids); return []; }, proseIdOffsets);
  t.after(() => { globalThis.document = old; links.resolveIdsWith(null); });
  return async () => { await new Promise(resolve => setTimeout(resolve, 0)); return seen; };
}

test('ID previews check the original reply before dropping lines, clipping or reusing a painted line', async t => {
  const lookups = await previewLookups(t);
  const { paintReplyLine } = await import('../web/replies.mjs');
  const paint = (reply_to_excerpt, line = new Element('div')) =>
    paintReplyLine(line, { reply_to: 'parent', reply_to_author: 'Lee', reply_to_excerpt });
  paint('Check `m-11111111 here\nmore`.');
  paint('See [m-22222222 here\nmore](?topic=t1).');
  paint('Look at `m-33333333 ' + 'words '.repeat(10) + '`.');
  paint('Read [m-44444444 ' + 'words '.repeat(10) + '](?topic=t1).');
  paint('  Next   m-55555555 here.\nMore.');
  const line = paint('Check [m-66666666 here\nmore](?topic=t1).');
  assert.deepEqual(await lookups(), ['m-55555555']);
  paint('Check [m-66666666 here\nmore] today.', line);
  assert.deepEqual(await lookups(), ['m-55555555', 'm-66666666']);
});

test('ID previews keep incomplete code, labels and destinations plain in partial input', async t => {
  const lookups = await previewLookups(t);
  for (const source of ['m-aaaaaaaa then `m-11111111 here', '[m-22222222 here', '[m-33333333 here](?topic=',
    '[m-44444444 here]', 'Read [m-55555555 on the next\nline']) {
    wordNodes(source, { doc, partial: true });
    inlineNodes(source, { doc, partial: true });
    foldCard(new Element('button'), { id: 'm1', seq: 1, author_id: 'a', addressees: ['b'], body: source, preview: true }, doc);
  }
  assert.deepEqual(await lookups(), ['m-aaaaaaaa']);
});

test('ID previews reject joined or clipped spellings and keep the separate ID after markup', async t => {
  const lookups = await previewLookups(t);
  for (const body of ['See t-aaaaaaaa`b`.', 'See t-cccccccc**d**.', 'See `t-ee`eeeeee.',
    '> See  t-99999999~~a~~ then **t-77777777**.', 'See t-88888888`0` next to t-88888888.']) {
    foldCard(new Element('button'), { id: 'm1', seq: 1, author_id: 'a', addressees: ['b'], body }, doc);
  }
  assert.deepEqual(await lookups(), ['t-77777777', 't-88888888']);
});

test('ID previews preserve original code and label boundaries across collapsed whitespace in an opening', async t => {
  const lookups = await previewLookups(t);
  const source = '  See   m-abcdefab here.\n\n~~~\n  k-11111111\n~~~\n\n[Open t-22222222 ' + 'more '.repeat(55) + '](?topic=t1)';
  const text = source.trim().replace(/\s+/g, ' ').slice(0, 239);
  wordNodes(text, { doc, partial: true, idSource: source, collapse: true });
  assert.deepEqual(await lookups(), ['m-abcdefab']);
});
