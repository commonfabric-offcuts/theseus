// Warm only the immutable startup assets of the build named by the server.
const buildStamp = /^[0-9a-f]{20}$/;
const startup = 'link[rel="stylesheet"][href], link[rel="modulepreload"][href], script[type="module"][src]';

function assetsFromHead(doc, html, origin, build) {
  const start = html.indexOf('<head>');
  const end = html.indexOf('</head>', start);
  if (start < 0 || end < 0) return [];
  // A template keeps the new page's scripts and resource hints inert.
  const head = doc.createElement('template');
  head.innerHTML = html.slice(start + '<head>'.length, end);
  const assets = new Map();
  for (const element of head.content.querySelectorAll(startup)) {
    const path = element.getAttribute('href') ?? element.getAttribute('src');
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/b/' + build + '/') || url.search || url.hash) return [];
    assets.set(url.pathname, element.rel === 'stylesheet' ? 'style' : 'module');
  }
  return assets;
}

function warmAsset(doc, path, type, signal) {
  return new Promise((resolve, reject) => {
    const hint = doc.createElement('link');
    hint.href = path;
    hint.setAttribute('fetchpriority', 'low');
    if (type === 'style') {
      hint.rel = 'preload';
      hint.as = 'style';
    } else {
      hint.rel = 'modulepreload';
      hint.crossOrigin = 'anonymous';
    }
    const finish = error => {
      signal.removeEventListener('abort', abort);
      hint.onload = null;
      hint.onerror = null;
      if (error) {
        hint.remove();
        reject(error);
      } else {
        resolve();
      }
    };
    const abort = () => finish(signal.reason);
    hint.onload = () => finish();
    hint.onerror = () => finish(Error('Startup asset unavailable'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else doc.head.append(hint);
  });
}

export function prefetchNewBuild(doc, win, fetcher = (...args) => globalThis.fetch(...args)) {
  const attempted = new Set();
  const eligible = () => {
    const connection = win.navigator?.connection;
    return doc.visibilityState === 'visible' && win.navigator?.onLine !== false &&
      !connection?.saveData && !connection?.metered && connection?.type !== 'cellular' &&
      !['slow-2g', '2g', '3g'].includes(connection?.effectiveType) &&
      !win.matchMedia?.('(prefers-reduced-data: reduce)').matches;
  };
  return async build => {
    if (!buildStamp.test(build) || attempted.has(build) || !eligible()) return;
    attempted.add(build);
    const controller = new AbortController();
    const limit = win.setTimeout(() => controller.abort(), 15000);
    const stopIfRestricted = () => { if (!eligible()) controller.abort(); };
    const connection = win.navigator?.connection;
    doc.addEventListener('visibilitychange', stopIfRestricted);
    connection?.addEventListener?.('change', stopIfRestricted);
    win.addEventListener('offline', stopIfRestricted);
    const options = { mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      priority: 'low', signal: controller.signal };
    try {
      const page = await fetcher('/', { ...options, cache: 'no-store' });
      if (!page.ok || !page.headers.get('content-type')?.startsWith('text/html')) return;
      const assets = [...assetsFromHead(doc, await page.text(), win.location.origin, build)];
      // Start in document order, with a small batch so the current page can keep reading.
      for (let offset = 0; offset < assets.length && eligible() && !controller.signal.aborted; offset += 3) {
        await Promise.all(assets.slice(offset, offset + 3).map(([path, type]) =>
          warmAsset(doc, path, type, controller.signal)));
      }
    } catch {
      // Reload uses the normal navigation if any part of this background fetch fails.
    } finally {
      controller.abort();
      win.clearTimeout(limit);
      doc.removeEventListener('visibilitychange', stopIfRestricted);
      connection?.removeEventListener?.('change', stopIfRestricted);
      win.removeEventListener('offline', stopIfRestricted);
    }
  };
}
