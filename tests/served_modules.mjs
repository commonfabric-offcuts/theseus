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

// Invert the selected map for response and initiator observers. An unknown
// content address must never count as the expected file just by its stem.
export async function servedNames(origin) {
  const { imports } = await servedGraph(origin);
  const names = new Map(Object.entries(imports)
    .filter(([key]) => !key.startsWith('/c/') && /\.m?js$/.test(key))
    .map(([key, path]) => [path, key.slice(1)]));
  return path => names.get(path) ?? path.split('/').at(-1);
}

export async function loadedAsset(page, name) {
  const path = assetPath(await page.evaluate(pageGraph), name);
  return page.evaluate(path => performance.getEntriesByType('resource')
    .find(r => r.name === location.origin + path)?.name, path);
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
