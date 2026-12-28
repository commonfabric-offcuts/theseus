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

export function loadPageScope(context, root, webSource) {
  const wanted = new Map(), order = [];
  const overrides = new Set(Object.keys(context));
  context.__pageModules = Object.create(null);
  const want = file => {
    for (const [, clause, from] of webSource(file).matchAll(IMPORTS)) {
      for (const [name, alias] of bindings(clause)) {
        if (alias in context) continue;
        if (!wanted.has(from)) { wanted.set(from, new Map()); want(from); order.push(from); }
        wanted.get(from).set(alias, name);
      }
    }
  };
  want(root);
  for (const file of order) {
    const source = webSource(file);
    // Capture imports before app.mjs introduces a same-named local (e.g. paintMarks).
    const imports = [...source.matchAll(IMPORTS)].flatMap(([, clause, from]) =>
      bindings(clause).map(([name, alias]) => {
        const module = `globalThis.__pageModules[${JSON.stringify(from)}]`;
        const value = name === '*' ? module : `${module}[${JSON.stringify(name)}]`;
        return `const ${alias} = ${overrides.has(alias) ? `globalThis[${JSON.stringify(alias)}]` : value};`;
      }));
    const exports = [...source.matchAll(/^export (?:const|let|class|function|async function) ([\w$]+)/gm)].map(match => match[1]);
    // A local export list can forward imported bindings. Include those values
    // in the namespace, leaving the lexical declarations above intact.
    const body = source.replace(/^import [^;]*;\n/gm, '')
      .replace(/^export (?=(?:const|let|class|(?:async )?function\*?) )/gm, '')
      .replace(/^export (\{[^}]*\});$/gm, (_, clause) => {
        for (const [local, alias] of bindings(clause)) exports.push(`${alias}: ${local}`);
        return '';
      });
    const script = `(() => {\n${imports.join('\n')}\n${body}\nreturn { ${exports.join(', ')} }; })()`;
    const namespace = vm.runInContext(script, context, { filename: file });
    context.__pageModules[file] = namespace;
    for (const [alias, name] of wanted.get(file)) context[alias] = name === '*' ? Object.freeze(namespace) : namespace[name];
  }
  // Resolve the app's names last, after dependency namespaces have been captured.
  for (const [, clause, from] of webSource(root).matchAll(IMPORTS)) {
    for (const [name, alias] of bindings(clause)) {
      if (!overrides.has(alias)) context[alias] = name === '*' ? context.__pageModules[from] : context.__pageModules[from][name];
    }
  }
}
