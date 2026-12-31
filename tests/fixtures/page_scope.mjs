// Load the page's actual functions below the browser, preserving each module's
// lexical imports and any overrides the fixture installed before loading.
import vm from 'node:vm';

const IMPORTS = /^import (\{[^}]*\}|\* as [\w$]+) from '\.\/([^']+)';$/gm;
function bindings(clause) {
  if (clause.startsWith('* as ')) return [['*', clause.slice(5)]];
  return clause.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean).map(entry => {
    const [name, alias = name] = entry.split(/\s+as\s+/);
    return [name, alias];
  });
}

function fixtureModule(pageScripts, file, imports, source) {
  const bindings = imports.join('\n');
  let cached = pageScripts.get(file);
  if (cached?.bindings !== bindings) {
    const script = new vm.Script('(() => {\n' + bindings + '\n' + source.body +
      '\nreturn { ' + source.exports.join(', ') + ' }; })()', { filename: file });
    // Keep one compiled binding layout per file. Running it still creates
    // its namespace and mutable module state anew in each fixture context.
    cached = { bindings, script };
    pageScripts.set(file, cached);
  }
  return cached.script;
}

// A fixture with a synthetic source must never inherit scripts for the real page.
const caches = new WeakMap();
export function loadPageScope(context, root, webSource) {
  if (!caches.has(webSource)) caches.set(webSource, { sources: new Map(), scripts: new Map() });
  const { sources, scripts } = caches.get(webSource);
  function fixtureSource(file) {
    if (sources.has(file)) return sources.get(file);
    const source = webSource(file);
    const exports = [...source.matchAll(/^export (?:const|let|class|function|async function) ([\w$]+)/gm)].map(match => match[1]);
    // A local export list can forward imported bindings. Include those values
    // in the namespace, leaving the lexical declarations above intact.
    // vm.Script has no import.meta. Resolve the relative literals against
    // this module in the fixture's unbundled graph before compiling it.
    const body = source
      .replace(/\bimport\.meta\.resolve\('(\.\.?\/[^']+)'\)/g,
        (_, name) => JSON.stringify(new URL(name, new URL(file, 'https://fixture/')).href))
      .replace(/^import [^;]*;\n/gm, '')
      .replace(/^export (?=(?:const|let|class|(?:async )?function\*?) )/gm, '')
      .replace(/^export (\{[^}]*\});$/gm, (_, clause) => {
        for (const [local, alias] of bindings(clause)) exports.push(`${alias}: ${local}`);
        return '';
      });
    const parsed = { imports: [...source.matchAll(IMPORTS)], exports, body };
    sources.set(file, parsed);
    return parsed;
  }
  const wanted = new Map(), order = [];
  const overrides = new Set(Object.keys(context));
  context.__pageModules = Object.create(null);
  const want = file => {
    for (const [, clause, from] of fixtureSource(file).imports) {
      for (const [name, alias] of bindings(clause)) {
        if (alias in context) continue;
        if (!wanted.has(from)) { wanted.set(from, new Map()); want(from); order.push(from); }
        wanted.get(from).set(alias, name);
      }
    }
  };
  want(root);
  for (const file of order) {
    const source = fixtureSource(file);
    // Capture imports before app.mjs introduces a same-named local (e.g. paintMarks).
    const imports = source.imports.flatMap(([, clause, from]) =>
      bindings(clause).map(([name, alias]) => {
        const module = `globalThis.__pageModules[${JSON.stringify(from)}]`;
        const value = name === '*' ? module : `${module}[${JSON.stringify(name)}]`;
        return `const ${alias} = ${overrides.has(alias) ? `globalThis[${JSON.stringify(alias)}]` : value};`;
      }));
    const namespace = fixtureModule(scripts, file, imports, source).runInContext(context);
    context.__pageModules[file] = namespace;
    for (const [alias, name] of wanted.get(file)) context[alias] = name === '*' ? Object.freeze(namespace) : namespace[name];
  }
  // Resolve the app's names last, after dependency namespaces have been captured.
  for (const [, clause, from] of fixtureSource(root).imports) {
    for (const [name, alias] of bindings(clause)) {
      if (!overrides.has(alias)) context[alias] = name === '*' ? context.__pageModules[from] : context.__pageModules[from][name];
    }
  }
}
