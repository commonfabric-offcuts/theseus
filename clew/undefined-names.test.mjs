import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { posix as path } from 'node:path';
import { parse, simple, analyze, globals } from '../tools/web-bundle/clew-parser.mjs';

const root = new URL('../', import.meta.url);
const allowed = new Set(globals);
// A missing local helper such as focus() can silently call the window method.
// Spell these globals as window.focus(), window.name, etc. when intentional.
for (const name of [
  'blur', 'close', 'closed', 'confirm', 'escape', 'event', 'external', 'fence', 'find', 'focus',
  'frames', 'length', 'model', 'name', 'navigation', 'open', 'opener', 'origin', 'parent', 'print',
  'prompt', 'scroll', 'self', 'status', 'stop', 'toolbar', 'top', 'viewport', 'when',
]) allowed.delete(name);

function undefinedNames(entries, read) {
  const pending = new Set(entries);
  const issues = [];
  // Set iteration visits new imports once, including cycles and re-exports.
  for (const file of pending) {
    const ast = parse(read(file), { sourceType: 'module', ecmaVersion: 'latest', locations: true, ranges: true });
    const scopes = analyze(ast, { sourceType: 'module', ecmaVersion: 2024, ignoreEval: true });
    for (const { identifier: { name, loc } } of scopes.globalScope.through) {
      if (!allowed.has(name)) issues.push(file + ':' + loc.start.line + ':' + (loc.start.column + 1) + ' ' + name);
    }

    function follow({ source }) {
      if (!source) return; // Local named export.
      let specifier = source.value;
      if (source.type === 'TemplateLiteral' && !source.expressions.length) specifier = source.quasis[0].value.cooked;
      // Team cards load shared modules at the current build's /b/<stamp>/ URL.
      if (file === 'clew/src/team-cards.mjs' && source.operator === '+' &&
          source.left.name === 'base' && typeof source.right.value === 'string') {
        specifier = '../../web/' + source.right.value;
      }
      // Navigation appends a per-visit query to import.meta.resolve('./app.mjs').
      let base = source;
      while (base.type === 'BinaryExpression' && base.operator === '+') base = base.left;
      if (base.callee?.property?.name === 'resolve' && base.callee.object.type === 'MetaProperty') {
        specifier = base.arguments[0].value;
      }
      // Retry reloads menus.mjs with a query. Team's helper takes its paths from the calls below.
      if (file === 'clew/src/menu-load.mjs' && source.object?.name === 'url' && source.property?.name === 'href') return;
      if (file === 'web/team-page.mjs' && source.name === 'file') return;
      assert.equal(typeof specifier, 'string', file + ':' + source.loc.start.line + ' unresolved dynamic import');
      // Mirror the formatter's navigation adapter in clew/bundle.mjs.
      if (file === 'web/fence-copy.mjs' && specifier === './in-place-navigation.mjs') return;
      if (specifier.startsWith('.')) pending.add(path.join(path.dirname(file), specifier.split(/[?#]/)[0]));
    }
    simple(ast, {
      ImportDeclaration: follow, ExportNamedDeclaration: follow, ExportAllDeclaration: follow, ImportExpression: follow,
      CallExpression(node) {
        if (file === 'web/team-page.mjs' && node.callee.name === 'loadTeamModule') follow({ source: node.arguments[0] });
      },
    });
  }
  return issues.sort();
}

test('Clew and its shared web modules use only declared names and browser globals', () => {
  const entries = readdirSync(new URL('clew/src/', root), { recursive: true })
    .filter(file => /\.m?js$/.test(file)).map(file => 'clew/src/' + file);
  assert.ok(entries.length, 'No Clew sources found');
  const issues = undefinedNames(entries, file => readFileSync(new URL(file, root), 'utf8'));
  assert.deepEqual(issues, [], 'Undefined names:\n' + issues.join('\n'));
});

test('references resolve in their own module and lexical scope, including lazy web imports', () => {
  const files = {
    'clew/src/menu.mjs': "import { open } from '../../web/menu.mjs';\n" +
      'function click({ item }) { if (item.available) open(document, item); }\navailable(item);\nwindow.focus(); focus();\nwhen();',
    'web/menu.mjs': "export { open } from './nested.js'; import('./lazy.mjs');",
    'web/nested.js': "export * from './menu.mjs';\nexport const open = () => window.alert(missing);",
    'web/lazy.mjs': 'const available = () => {};\nconst item = Promise.resolve(unknown);',
  };
  assert.deepEqual(undefinedNames(['clew/src/menu.mjs'], file => files[file]), [
    'clew/src/menu.mjs:3:1 available', 'clew/src/menu.mjs:3:11 item', 'clew/src/menu.mjs:4:17 focus',
    'clew/src/menu.mjs:5:1 when',
    'web/lazy.mjs:2:30 unknown', 'web/nested.js:2:40 missing',
  ]);
});
