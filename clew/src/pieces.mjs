// Paths relative to the running, stamped app.mjs. Keep the graph honest in
// bundle.mjs. Never execute a feature or read its data just to warm its files.
export const pieces = [
  'team', 'knowledge', 'pinned-pieces', 'for-you', 'search', 'settings',
  'reading-room', 'picture-viewer', 'team-cards',
].flatMap(name => [name + '.mjs', name + '.css']).concat([
  'menus.mjs', 'room-edit.mjs', 'create.mjs', 'thread-overview.mjs', 'summary.mjs', 'emoji-picker-data.mjs',
]);

let warming;
export function warmPieces(doc, signal) {
  if (warming) return warming;
  return warming = (async () => {
    for (const file of pieces) {
      if (signal.aborted) break;
      const link = doc.createElement('link');
      link.rel = file.endsWith('.css') ? 'preload' : 'modulepreload';
      if (link.rel === 'preload') link.as = 'style';
      link.setAttribute('fetchpriority', 'low');
      link.href = new URL(file, import.meta.url).href;
      const ok = await new Promise(resolve => {
        link.onload = () => resolve(true);
        link.onerror = () => resolve(false);
        doc.head.append(link);
      });
      link.onload = link.onerror = null;
      // A release can retire the entire stamp. Don't send 23 more misses.
      if (!ok) { link.remove(); break; }
    }
  })();
}
