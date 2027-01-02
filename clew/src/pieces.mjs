// Paths relative to the running, stamped app.mjs. Keep the graph honest in
// bundle.mjs. Never execute a feature or read its data just to warm its files.
export const pieces = [
  'team', 'knowledge', 'pinned-pieces', 'for-you', 'search', 'settings',
  'reading-room', 'picture-viewer', 'team-cards',
].flatMap(name => [name + '.mjs', name + '.css']).concat([
  'menus.mjs', 'room-edit.mjs', 'create.mjs', 'thread-overview.mjs', 'summary.mjs', 'emoji-picker-data.mjs',
]);

function hint(doc, file) {
  const link = doc.createElement('link');
  link.rel = file.endsWith('.css') ? 'preload' : 'modulepreload';
  if (link.rel === 'preload') link.as = 'style';
  link.setAttribute('fetchpriority', 'low');
  link.href = new URL(file, import.meta.url).href;
  return link;
}

// Match the requests in Clew's document. A plain fetch can leave WebKit
// downloading the same bytes again on Reload. Never execute the next app
// or apply its styles to this page, and never wait for hints before leaving.
export function warmRelease(doc, stamp, signal) {
  if (typeof stamp !== 'string' || !/^[0-9a-f]{20}$/.test(stamp)) return;
  const files = ['app.mjs', 'clew.css', 'messages.css', 'reply.css', 'topics.css', 'ask.css'];
  // WebKit cancels hints before pagehide aborts the session. The file
  // warning fires for both Leave and Stay, so let a continuing page
  // recover on its next frame, even if the error arrives during the dialog.
  let unloading, pending = files.length;
  const leaving = event => { unloading = event; };
  doc.defaultView.addEventListener('beforeunload', leaving, { signal });
  for (const file of files) {
    const link = hint(doc, '/b/' + stamp + '/' + file);
    function finish() {
      link.remove();
      if (--pending === 0) doc.defaultView.removeEventListener('beforeunload', leaving);
    }
    function retry() {
      if (signal.aborted) return;
      // WebKit can reuse a failed hint on Reload, leaving a dead script
      // or an empty stylesheet. Bypass that entry once, even if the file
      // is still unavailable. The next navigation can then fetch normally.
      void fetch(link.href, { cache: 'reload', priority: 'low', mode: 'same-origin',
        redirect: 'error', signal }).catch(() => {});
    }
    link.onload = finish;
    link.onerror = () => {
      finish();
      if (!unloading) retry();
      else if (unloading.defaultPrevented) doc.defaultView.requestAnimationFrame(retry);
    };
    doc.head.append(link);
  }
}

let warming;
export function warmPieces(doc, signal) {
  if (warming) return warming;
  return warming = (async () => {
    for (const file of pieces) {
      if (signal.aborted) break;
      const link = hint(doc, file);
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
