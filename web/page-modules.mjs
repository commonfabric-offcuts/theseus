// The build identifies the document, even when every module came from cache.
export const documentBuild = head => head?.querySelector?.('meta[name="aim-next-build"]')?.content;

export function styleUrl(doc, file, base) {
  const build = documentBuild(doc?.head);
  return new URL(file, build ? new URL('/b/' + build + '/', base) : base).href;
}

// Read the actual document (or the inert head fetched for a future build).
// A rollback may still advertise the old stamped graph.
export function startupModules(head, build) {
  const prefix = '/b/' + build + '/';
  const marker = documentBuild(head);
  const map = head?.querySelector?.('script[type="importmap"]');
  let imports;
  try { imports = map && JSON.parse(map.textContent).imports; } catch { return null; }
  if (marker && (marker !== build || !imports)) return null;
  if (imports && imports['/'] !== prefix) return null;
  const content = new Set();
  const paths = new Map();
  if (marker) {
    for (const [key, path] of Object.entries(imports)) {
      if (!/^\/(?!c\/).+\.m?js$/.test(key) || typeof path !== 'string') continue;
      if (imports['/c' + key] !== path || !/^\/c\/.+\.[0-9a-f]{12}\.m?js$/.test(path)) return null;
      paths.set(key.slice(1), path);
      content.add(path);
    }
  }
  const path = name => marker ? paths.get(name) : prefix + name;
  const split = [...paths.keys()].filter(name => /^startup-app-.*\.mjs$/.test(name));
  const parts = split.length ? ['hot', 0, 1, 2, 3, 4, 5, 6, 7].map(id => 'startup-app-' + id + '.mjs') : ['startup-app.mjs'];
  return {
    app: path('app.mjs'), parts: parts.map(path),
    includes: url => marker ? content.has(url) : url.startsWith(prefix),
  };
}
