// Test the graph advertised to the browser. Never reconstruct a module's hash
// from a source file: the startup archive can replace it with a facade.
export function documentModules() {
  const imports = JSON.parse(document.querySelector('script[type="importmap"]').textContent).imports;
  const build = document.querySelector('meta[name="aim-next-build"]')?.content ?? imports['/'].split('/')[2];
  const entry = imports['/app.mjs'] ?? imports['/'] + 'app.mjs';
  if (imports['/'] !== '/b/' + build + '/' || ![...document.scripts].some(s => s.type === 'module' && s.getAttribute('src') === entry))
    throw Error('The entry must belong to the advertised build');
  return { build, imports, entry };
}

// Works with both the CDP expression adapter and Playwright.
export const pageGraph = '(' + documentModules + ')()';
export const selectedBuild = stamp => pageGraph + '.build === ' + JSON.stringify(stamp);

export function graphFromHtml(html) {
  const [, text] = html.match(/<script type="importmap">(.+?)<\/script>/s) ?? [];
  const { imports } = JSON.parse(text);
  const build = html.match(/<meta name="aim-next-build" content="([0-9a-f]{20})">/)?.[1] ?? imports['/'].split('/')[2];
  const entry = imports['/app.mjs'] ?? imports['/'] + 'app.mjs';
  if (imports['/'] !== '/b/' + build + '/' || !html.includes('<script type="module" src="' + entry + '"></script>'))
    throw Error('Missing or mismatched entry module');
  return { build, imports, entry };
}

export async function servedGraph(origin) {
  const response = await fetch(new URL('/', origin), { redirect: 'error' });
  if (!response.ok) throw Error('Cannot read test document ' + response.status);
  return graphFromHtml(await response.text());
}

export function assetPath({ imports }, name) {
  return imports['/' + name] ?? imports['/'] + name;
}

export async function pageAssets(page) {
  const graph = await page.evaluate(pageGraph);
  return name => new URL(assetPath(graph, name), page.url()).href;
}

// For a debugger or network interception armed before the first document
// exists. Anchor both the module name and extension, including on old builds.
export function modulePattern(name, suffix = '') {
  const dot = name.lastIndexOf('.');
  const escape = s => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
  const stamped = '/b/[a-f0-9]{20}/' + escape(name);
  const content = '/c/' + escape(name.slice(0, dot)) + '\\.[0-9a-f]{12}' + escape(name.slice(dot));
  return new RegExp('(?:' + stamped + '|' + content + ')' + suffix + '$');
}
