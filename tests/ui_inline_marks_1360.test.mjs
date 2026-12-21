import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { formatNodes } from '../web/message-format.mjs';
import { afterMarks, inlineRuns, insertAfterMarks, markSelection, toggleMark } from '../web/inline-marks.mjs';

function runs(body) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.defineProperties(create(tag), {
    localName: {value: tag}, firstChild: {get() { return this.children[0]; }},
    lastChild: {get() { return this.children.at(-1); }}, childNodes: {get() { return this.children; }},
  });
  const field = doc.createElement('div');
  field.append(...formatNodes(body, {doc}));
  return inlineRuns(field);
}
function toggle(body, start, end, kind, url) {
  return toggleMark(body, markSelection(body, runs(body), start, end), kind, url);
}

test('inline commands retain UTF-16 selections, source whitespace and authored delimiters', () => {
  for (const [kind, delimiter] of [['strong', '**'], ['em', '*'], ['code', '`']]) {
    const original = '⛵️  sail  today';
    const {body, caret} = toggle(original, 2, 10, kind);
    assert.equal(body, '⛵️  ' + delimiter + 'sail' + delimiter + '  today');
    assert.equal(body.slice(caret.start, caret.end), 'sail');
    assert.deepEqual(toggle(body, caret.start, caret.end, kind), {body: original, caret: {start: 4, end: 8}});
    assert.deepEqual(toggle(body, caret.start + 1, caret.start + 1, kind), {body: original, caret: {start: 5, end: 5}});
    assert.equal(toggle(body, caret.end, caret.end, kind), null);
  }
  assert.equal(toggle('__north__', 2, 7, 'strong').body, 'north');
  assert.equal(toggle('_north_', 0, 7, 'em').body, 'north');
  assert.equal(toggle('a `` `abc` `` b', 5, 10, 'code').body, 'a `abc` b');
  assert.equal(toggle('use a`b now', 4, 7, 'code').body, 'use ``a`b`` now');
});

test('single words split an existing run and a caret removes all of it', () => {
  const body = '**one two three**';
  assert.deepEqual(toggle(body, 6, 9, 'strong'), {body: '**one** two **three**', caret: {start: 8, end: 11}});
  assert.deepEqual(toggle(body, 7, 7, 'strong'), {body: 'one two three', caret: {start: 5, end: 5}});
  assert.equal(afterMarks(runs('***both***'), 7), 10);
  assert.equal(afterMarks(runs('**one *two* three**'), 10), 11);
  assert.equal(afterMarks(runs('a *word*'), 5), 5);
});

test('typing past closing marks keeps the typed letters plain and preserves valid authored syntax', () => {
  for (const [source, text, expected] of [
    ['_lunch_', 'box', '*lunch*box'],
    ['__lunch__', 'box', '**lunch**box'],
    ['**_lunch_**', 'box', '***lunch***box'],
    ['*__lunch__*', 'box', '***lunch***box'],
    ['**pack _lunch_**', 'box', '**pack *lunch***box'],
    ['_a_b_', '字', '*a_b*字'],
    ['_lunch_', ' next', '_lunch_ next'],
    ['**_lunch_**', '!', '**_lunch_**!'],
  ]) {
    const body = '⛵️\n\n' + source + ' today', marks = runs(body);
    for (const at of [marks.at(-1).right, marks[0].end]) {
      const edit = insertAfterMarks(body, marks, at, text);
      const next = body.slice(0, edit.start) + edit.text + body.slice(edit.end);
      assert.equal(next, '⛵️\n\n' + expected + ' today');
      assert.equal(edit.caret, next.indexOf(' today'));
      assert.deepEqual(runs(next).map(run => run.kind).sort(), marks.map(run => run.kind).sort());
      assert.equal(runs(next)[0].end, edit.caret - text.length);
    }
  }
});

test('removing part of an underscored word keeps only the remaining letters marked', () => {
  for (const [kind, delimiter] of [['em', '_'], ['strong', '__']]) {
    const original = 'first\n\n' + delimiter + 'foobar' + delimiter + ' next';
    const left = original.indexOf('foobar');
    for (const [start, end] of [[0, 3], [2, 4], [3, 6]]) {
      const {body, caret} = toggle(original, left + start, left + end, kind);
      const words = 'foobar', stars = '*'.repeat(delimiter.length);
      const wrap = part => part ? stars + part + stars : '';
      const expected = wrap(words.slice(0, start)) + words.slice(start, end) + wrap(words.slice(end));
      assert.equal(body, 'first\n\n' + expected + ' next');
      assert.equal(body.slice(caret.start, caret.end), words.slice(start, end));
      assert.deepEqual(runs(body).map(run => [run.kind, body.slice(run.left, run.right)]),
        [words.slice(0, start), words.slice(end)].filter(Boolean).map(part => [kind, part]));
    }
    assert.equal(toggle(delimiter + 'one two' + delimiter, delimiter.length, delimiter.length + 3, kind).body,
      'one ' + delimiter + 'two' + delimiter);
  }
});

test('named links take the complete source as one unit and unwrap only their own label', () => {
  const original = 'read [the] map', target = 'https://example.org/a_(b)';
  const {body, caret} = toggle(original, 5, 14, 'link', target);
  assert.equal(body, 'read [[the] map](' + target + ')');
  assert.deepEqual(caret, {start: 5, end: body.length});
  assert.deepEqual(toggle(body, 5, body.length, 'link'), {body: original, caret: {start: 5, end: 14}});
  const named = '[the **plan**](<https://example.org/a](b>)';
  assert.equal(toggle(named, 0, named.length, 'link').body, 'the **plan**');
  for (const address of ['', 'wrong', 'javascript:alert(1)', 'https://example.org/) more']) {
    assert.equal(toggle('plan', 0, 4, 'link', address), null);
  }
});

test('empty selections, literal blocks and crossing delimiters do not receive stray syntax', () => {
  for (const kind of ['strong', 'em', 'link', 'code']) {
    for (const [body, a, b] of [['start', 2, 2], ['a  b', 1, 3], ['one\n\ntwo', 1, 6],
      ['```\nplain\n```', 4, 9], ['a **bold** end', 5, 12]]) {
      assert.equal(toggle(body, a, b, kind, 'https://example.org'), null);
    }
  }
  assert.equal(toggle('`plain`', 1, 6, 'em'), null);
  assert.equal(toggle('here [a](https://example.org)', 0, 29, 'code'), null);
});

test('combining emphasis preserves the inner mark and selection when the outer mark is removed', () => {
  for (const [outer, inner] of [['strong', 'em'], ['em', 'strong']]) {
    const first = toggle('plan', 0, 4, outer);
    const both = toggle(first.body, first.caret.start, first.caret.end, inner);
    const range = markSelection(both.body, runs(both.body), both.caret.start, both.caret.end);
    assert.equal(range.active.has(outer) && range.active.has(inner), true);
    const justInner = toggleMark(both.body, range, outer);
    assert.equal(justInner.body.slice(justInner.caret.start, justInner.caret.end), 'plan');
    assert.deepEqual(runs(justInner.body).map(run => run.kind), [inner]);
    assert.deepEqual(toggle(justInner.body, justInner.caret.start, justInner.caret.end, inner),
      {body: 'plan', caret: {start: 0, end: 4}});
  }
});

test('nested emphasis respects authored underscores and intraword boundaries', () => {
  for (const [body, start, end, kind, expected] of [
    ['__one two__', 2, 5, 'em', '__*one* two__'],
    ['_one two_', 1, 4, 'strong', '_**one** two_'],
    ['**foobar**', 5, 8, 'em', '**foo*bar***'],
    ['*foobar*', 4, 7, 'strong', '*foo**bar***'],
  ]) {
    const edit = toggle(body, start, end, kind);
    assert.equal(edit?.body, expected);
    const {caret} = edit;
    const range = markSelection(expected, runs(expected), caret.start, caret.end);
    assert.ok(range.active.has('em') && range.active.has('strong'));
    assert.deepEqual(toggleMark(expected, range, kind), {body, caret: {start, end}});
  }
});

test('removing the outer mark splits an inner mark and keeps the selected words', () => {
  for (const [body, start, end, expected] of [
    ['**_one two_**', 3, 6, '_one_ **_two_**'],
    ['**_one two_**', 7, 10, '**_one_** _two_'],
    ['**_one two three_**', 7, 10, '**_one_** _two_ **_three_**'],
    ['**first _one two_ last**', 2, 12, 'first _one_ **_two_ last**'],
  ]) {
    const edit = toggle(body, start, end, 'strong');
    assert.equal(edit?.body, expected);
    const {caret} = edit;
    assert.equal(expected.slice(caret.start, caret.end), body.slice(start, end));
    const range = markSelection(expected, runs(expected), caret.start, caret.end);
    assert.ok(!range.active.has('strong'));
    assert.equal(runs(expected).filter(run => run.kind === 'em').length, (expected.split('_').length - 1) / 2);
  }
});

test('link entry completes a bare host and preserves the full validated target', () => {
  const original = 'read the plan';
  for (const [address, expected] of [
    ['  example.com  ', 'https://example.com'],
    ['www.example.com/a?view=one#part', 'https://www.example.com/a?view=one#part'],
    ['sub.domain.co', 'https://sub.domain.co'],
    ['example.com:8080/path', 'https://example.com:8080/path'],
    ['example.xn--p1ai', 'https://example.xn--p1ai'],
    ['münchen.example/route', 'https://münchen.example/route'],
    ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['http://example.com/route', 'http://example.com/route'],
  ]) {
    const edit = toggle(original, 9, 13, 'link', address);
    assert.equal(edit?.body, 'read the [plan](' + expected + ')');
    assert.deepEqual(toggle(edit.body, edit.caret.start, edit.caret.end, 'link'), {
      body: original, caret: {start: 9, end: 13},
    });
  }
  for (const address of ['not a url', 'docs', 'example..com', 'example.com.-test',
    'name@example.com', '//example.com', 'mailto:name@example.com', 'data:text/plain,word',
    'javascript:alert(1)', 'https://example.com/a b', 'e.g', 'example.com:65536']) {
    assert.equal(toggle(original, 9, 13, 'link', address), null, address);
  }
});

test('link entry keeps the existing policy for in-app query destinations', t => {
  const previous = globalThis.location;
  globalThis.location = new URL('https://theseus.example/');
  t.after(() => { globalThis.location = previous; });
  const topic = '?topic=t-14870000000000000000000000000001';
  for (const address of [topic, '/' + topic]) {
    assert.equal(toggle('read the plan', 9, 13, 'link', address)?.body, 'read the [plan](' + address + ')');
  }
  assert.equal(toggle('read the plan', 9, 13, 'link', '?unexpected=argument'), null);
});
