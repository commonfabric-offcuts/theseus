import { startupAppChunks } from './startup-chunks.mjs';

// Warm only the immutable startup assets of the build named by the server.
const buildStamp = /^[0-9a-f]{20}$/;
const startup = 'link[rel="stylesheet"][href], link[rel="modulepreload"][href], script[type="module"][src]';

function assetsFromHead(doc, html, origin, build) {
  const start = html.indexOf('<head>');
  const end = html.indexOf('</head>', start);
  if (start < 0 || end < 0) return new Map();
  // A template keeps the new page's scripts and resource hints inert.
  const head = doc.createElement('template');
  head.innerHTML = html.slice(start + '<head>'.length, end);
  const assets = new Map();
  for (const element of head.content.querySelectorAll(startup)) {
    const path = element.getAttribute('href') ?? element.getAttribute('src');
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/b/' + build + '/') || url.search || url.hash) return new Map();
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
  const outcomes = new Map();
  const eligible = () => {
    const connection = win.navigator?.connection;
    return doc.visibilityState === 'visible' && win.navigator?.onLine !== false &&
      !connection?.saveData && !connection?.metered && connection?.type !== 'cellular' &&
      !['slow-2g', '2g', '3g'].includes(connection?.effectiveType) &&
      !win.matchMedia?.('(prefers-reduced-data: reduce)').matches;
  };
  const prefetch = async build => {
    if (!buildStamp.test(build) || (outcomes.has(build) && outcomes.get(build) !== 'skipped')) return;
    if (!eligible()) { outcomes.set(build, 'skipped'); return; }
    outcomes.set(build, 'pending');
    const controller = new AbortController();
    const stop = outcome => {
      if (outcomes.get(build) === 'pending') outcomes.set(build, outcome);
      controller.abort();
    };
    const limit = win.setTimeout(() => stop('timed-out'), 15000);
    const stopIfRestricted = () => { if (!eligible()) stop('failed'); };
    const connection = win.navigator?.connection;
    doc.addEventListener('visibilitychange', stopIfRestricted);
    connection?.addEventListener?.('change', stopIfRestricted);
    win.addEventListener('offline', stopIfRestricted);
    const options = { mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      priority: 'low', signal: controller.signal };
    try {
      const page = await fetcher('/', { ...options, cache: 'no-store' });
      if (!page.ok || !page.headers.get('content-type')?.startsWith('text/html')) return;
      const head = assetsFromHead(doc, await page.text(), win.location.origin, build);
      const prefix = '/b/' + build + '/';
      // A rollback can advertise the old single chunk. A partial split must
      // still fail even if every advertised link finished loading.
      const legacy = head.has(prefix + 'startup-app.mjs') && !startupAppChunks.some(file => head.has(prefix + file));
      const required = legacy ? ['startup-app.mjs'] : startupAppChunks;
      const chunks = new Set(['app.mjs', ...required].map(file => prefix + file));
      const assets = [...head];
      // Start in document order, with a small batch so the current page can keep reading.
      for (let offset = 0; offset < assets.length && eligible() && !controller.signal.aborted; offset += 3) {
        await Promise.all(assets.slice(offset, offset + 3).map(async ([path, type]) => {
          await warmAsset(doc, path, type, controller.signal);
          if (type === 'module' && chunks.delete(path) && !chunks.size) outcomes.set(build, 'completed');
        }));
      }
    } catch {
      // Reload uses the normal navigation if any part of this background fetch fails.
    } finally {
      stop('failed');
      win.clearTimeout(limit);
      doc.removeEventListener('visibilitychange', stopIfRestricted);
      connection?.removeEventListener?.('change', stopIfRestricted);
      win.removeEventListener('offline', stopIfRestricted);
    }
  };
  prefetch.status = build => outcomes.get(build) ?? null;
  return prefetch;
}

// sessionStorage can be copied into a new tab. Only the navigation whose
// previous entry actually departed can claim this short-lived observation.
const handoffKey = 'aim-next.startup-prefetch.v1';
export function watchPrefetchDeparture(win, listen, snapshot) {
  if (!win.navigation) return;
  // Back can restore the whole shell, including its in-memory warmup results.
  const handedOff = new Set();
  let departing;
  // WebKit can dispatch navigate after location.reload() returns. Sample at
  // the actual navigation, before hiding the tab can cancel the warmup.
  listen(win.navigation, 'navigate', event => {
    departing = null;
    if (event.destination.sameDocument || !event.destination.url.startsWith(win.location.origin + '/')) return;
    const request = snapshot();
    if (request?.status && buildStamp.test(request.build) && !handedOff.has(request.build))
      departing = { ...request, from: win.navigation.currentEntry?.id, at: Date.now(), signal: event.signal };
  });
  listen(win, 'pagehide', () => {
    const attempt = departing;
    departing = null;
    try {
      // Back may have restored a page whose destination never ran takePrefetch.
      win.sessionStorage.removeItem(handoffKey);
      if (attempt?.signal?.aborted !== false) return;
      const { from, build, status, at } = attempt;
      if (from && from === win.navigation.currentEntry?.id) {
        win.sessionStorage.setItem(handoffKey, JSON.stringify({ from, build, status, at }));
        handedOff.add(build);
      }
    } catch { /* Navigation must also work without storage. */ }
  });
}

export function takePrefetch(win, build) {
  try {
    const raw = win.sessionStorage.getItem(handoffKey);
    if (!raw) return null;
    win.sessionStorage.removeItem(handoffKey);
    const record = JSON.parse(raw);
    const from = win.navigation?.activation?.from?.id;
    const age = Date.now() - record.at;
    if (from && record.from === from && record.build === build && buildStamp.test(build) &&
        Number.isSafeInteger(record.at) && age >= 0 && age <= 60000 &&
        ['completed', 'pending', 'failed', 'timed-out', 'skipped'].includes(record.status)) return record.status;
  } catch { /* Missing or blocked evidence is unknown. */ }
  return null;
}
