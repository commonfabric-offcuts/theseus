// Safari repeatedly invalidated the dossier focus rule on topic switches.
// Both a combinator nested in a selector list and an unqualified tag
// alone in a :has() branch can make WebKit revisit unrelated ancestors.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const web = new URL('../web/', import.meta.url);
const space = /^[ \t\r\n\f]/;
const combinators = new Set(['>', '+', '~', '||']);
const lists = new Set(['is', 'where', 'not']);

// Keep strings, comments, escaped punctuation and hex escapes (including
// their optional trailing space) intact. Capture identifiers and any adjacent opening parenthesis.
const ident = /(?:[-\w\u0080-\uFFFF]|\\(?:[\da-f]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\da-f]))+/;
const tokens = new RegExp([
  /\/\*[\s\S]*?\*\//.source,
  /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/.source,
  '(' + ident.source + ')(\\()?',
  /[ \t\r\n\f]+|\|\||[\s\S]/.source,
].join('|'), 'gi');

function cssName(word) {
  return word.replace(/\\(?:([\da-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([\s\S]))/gi,
    (_, hex, char) => hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char).toLowerCase();
}

// Preserve these unrelated rules until their DOM contracts have been checked.
// Each exception covers just one occurrence of the exact selector in its file.
const existing = [
  'web/stack-look.css .cover-schedule-field:has(select)::after',
  'web/team-page.css .team-editor-section label:has(textarea), .team-editor-section textarea',
  'web/team-page.css .knowledge-search-results:not(:has(button))',
  'web/wiki-new-wiki.css .new-wiki-field:has(select)::after',
  'web/wiki-table-view.css .wiki-record-list-detail:has(a)',
];

function checkSelectors(css, file) {
  const allowed = new Set(existing);
  let ruleStart = 0;
  const stack = [];
  let colon = false, attribute = false;
  const scanner = new RegExp(tokens);
  const unquotedURL = /(?:[^"'()\\]|\\[\s\S])*\)/y;
  for (let match; (match = scanner.exec(css)) !== null;) {
    const [token, word, open] = match;
    if (token.startsWith('/*')) continue;
    if (attribute) {
      if (token === ']') attribute = false;
      continue;
    }
    const fn = open ? cssName(word) : '';
    // In an unquoted URL, "[" and "/*" are data. Skip to the first
    // unescaped closing parenthesis. Quoted URLs use normal string tokens.
    if (fn === 'url') {
      unquotedURL.lastIndex = scanner.lastIndex;
      if (unquotedURL.test(css)) {
        scanner.lastIndex = unquotedURL.lastIndex;
        colon = false;
        continue;
      }
    }
    const name = colon ? fn : '';
    colon = token === ':';
    if (token === '[') attribute = true;
    const parent = stack.at(-1);
    if (!parent && (token === '{' || token === '}' || token === ';')) ruleStart = scanner.lastIndex;
    // Only a single identifier between top-level separators is a bare tag.
    // A combinator, qualifier or function rules it out for this branch.
    if (parent?.relative && !space.test(token)) {
      if (token === ',' || token === ')') {
        if (parent.tag) {
          const selector = css.slice(ruleStart, css.indexOf('{', match.index)).trim();
          if (!allowed.delete(file + ' ' + selector)) {
            const line = css.slice(0, parent.tag.index).split(/\r\n?|\n|\f/).length;
            assert.fail(file + ':' + line + ': bare descendant tag ' + cssName(parent.tag[1]) + ' inside :has()');
          }
        }
        parent.started = false;
        parent.tag = null;
      } else {
        parent.tag = !parent.started && word && !open ? match : null;
        parent.started = true;
      }
    }
    if (token === ')') { stack.pop(); continue; }

    // An+B is arithmetic. Only the selector list after "of" inherits
    // the surrounding restriction, as in :not(:nth-child(2n + 1 of ...)).
    if (parent?.nth && cssName(token) === 'of') {
      parent.list = parent.nth;
      parent.nth = null;
      continue;
    }
    if (parent?.list) {
      if (token === ',') {
        parent.started = parent.gap = false;
      } else if (space.test(token)) {
        parent.gap = parent.started;
      } else {
        if (parent.gap || combinators.has(token)) {
          const line = css.slice(0, match.index).split(/\r\n?|\n|\f/).length;
          assert.fail(file + ':' + line + ': combinator inside :' + parent.list + '() inside :has()');
        }
        parent.started = true;
      }
    }
    if (open || token === '(') {
      const has = name === 'has' || parent?.has;
      const list = has && lists.has(name) ? name : null;
      const nth = name === 'nth-child' || name === 'nth-last-child' ? parent?.list : null;
      stack.push({ has, relative: name === 'has', list, nth, started: false, gap: false });
    }
  }
}

test('web styles keep combinators out of :is(), :where() and :not() inside :has()', () => {
  const files = readdirSync(web).filter(file => file.endsWith('.css')).sort();
  assert.ok(files.includes('stack-look.css'));
  assert.ok(files.includes('sheet-dense.css'));
  for (const file of files) checkSelectors(readFileSync(new URL(file, web), 'utf8'), 'web/' + file);
});

test('the dossier regression and each nested combinator trip the same guard', () => {
  const planted = '.reply-stack:has(\n  :is(.stack-toggle,.stack-frame-head .stack-name):focus-visible) {}';
  assert.throws(() => checkSelectors(planted, 'ring.css'), /ring\.css:2: combinator inside :is\(\) inside :has\(\)/);
  assert.throws(() => checkSelectors('.a:HAS(:Where(.b .c)) {}', 'case.css'), /inside :where/);
  assert.throws(() => checkSelectors('.a:has([data-x=")"]:is(.b .c)) {}', 'attr.css'), /inside :is/);
  for (const list of ['is', 'where', 'not']) {
    for (const join of [' ', '\n/**/', '>', '+', '~', '||']) {
      const css = '.row:has(> :' + list + '(.ok, .head' + join + '.name)) {}';
      assert.throws(() => checkSelectors(css, 'bad.css'), /bad\.css:\d+: combinator/, css);
    }
  }
  assert.throws(() => checkSelectors('.a:\\68 as(:n\\6ft(.b .c)) {}', 'escaped.css'), /inside :not/);
  assert.throws(() => checkSelectors('.a:HAS(:n\\6ft(:is(.b .c))) {}', 'nested.css'), /inside :is/);
  assert.throws(() => checkSelectors('.a:has(:where(:nth-child(2n + 1 of .b > .c))) {}', 'of.css'), /inside :where/);
});

test('URL contents cannot trigger the guard or hide a later violation', () => {
  for (const url of [
    'url(icon.svg?key=[)',
    'URL(icon.svg?key=\\)[)',
    'u\\72l(icon.svg?key=/*[)',
    'url("icon.svg?key=):has(:is(.b .c))[")',
  ]) {
    const rule = '.x{background:' + url + '} ';
    checkSelectors(rule + '.a:has(.b .c){}', 'good-url.css');
    assert.throws(() => checkSelectors(rule + '.a:has(:is(.b .c)){}', 'url.css'),
      /url\.css:1: combinator inside :is\(\) inside :has\(\)/, url);
  }
});

test('direct relationships, list padding and non-selector text remain allowed', () => {
  checkSelectors([
    '.reply-stack:has(.stack-frame-head .stack-name:is(:focus-visible, [data-focus=keyboard]:focus)) {}',
    '.a[data-x=":has(:is(.b .c))"] {}',
    '.a:has(:is(.b) .c):where(.d .e) {}',
    '.a:is(.b .c):has(> :where( .x, .y:not([data-x ~= "a > b" i]) ) + .z):not(.d .e) {}',
    '.a:has(:not(.foo/**/.bar:nth-child(2n + 1 of .a, .b), .x\\+y, .a\\ b)) {}',
    '/* :has(:is(.x ~ .y)) */ .b { content: ":has(:not(.x > .y))" }',
  ].join('\n'), 'allowed.css');
});

test('a bare descendant in any :has() branch trips the guard', () => {
  const status = '.pencil-search > [role=status]:has(\n  button) {}';
  assert.throws(() => checkSelectors(status, 'sheet.css'), /sheet\.css:2: bare descendant tag button/);
  for (const css of [
    '.a:HAS( /**/ BUTTON /**/ ) {}',
    '.a:not(:has(> span, button, .x)) {}',
    '.a:\\68 as(:is(.b, .c), b\\75 tton) {}',
    '.a:has(article-card) {}',
    '.a { background: url(icon.svg?key=[) } .b:has(select) {}',
  ]) assert.throws(() => checkSelectors(css, 'bad.css'), /bare descendant tag/, css);
  const rule = '.knowledge-search-results:not(:has(button)) {}';
  checkSelectors(rule, 'web/team-page.css');
  assert.throws(() => checkSelectors(rule + rule, 'web/team-page.css'), /bare descendant tag/);
  assert.throws(() => checkSelectors(rule, 'other.css'), /bare descendant tag/);
});

test('explicit relationships, qualified tags and literal text are safe', () => {
  checkSelectors([
    '.a:has(> button, + span, ~ input, >small) {}',
    '.a:has(.button, #button, button.link, button[hidden], button:not([hidden])) {}',
    '.a:has(.preview-opening button, :is(.x, .y)) {}',
    '.a[data-text=":has(button)"] { content: ":has(span)" } /* :has(input) */',
  ].join('\n'), 'good.css');
});
