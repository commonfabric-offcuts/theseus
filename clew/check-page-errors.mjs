// Only the check can mark a navigation. An app redirect or a cancelled
// request by itself is never enough to excuse a page error.
const interval = 50;
function fetchAddress(error) {
  // Playwright can split WebKit's string at the colon of the URL.
  const text = /^Fetch API cannot load https?$/.test(error.name) && /^\/[^/]/.test(error.message)
    ? error.name + ':/' + error.message : error.message;
  return /^Fetch API cannot load (https?:\/\/\S+) due to access control checks\.$/.exec(text)?.[1];
}

function mainRequest(page, request) {
  // Playwright may report a request before its frame is available.
  try { return !request.serviceWorker() && request.frame() === page.mainFrame(); }
  catch { return false; }
}

function duringUnload(row, at, errorDocument, { start, origin, document }) {
  const close = time => time >= start && time <= start + interval;
  return row.main && row.type === 'fetch' && row.cancelled && row.status == null &&
    row.afterDocument === document.afterDocument && new URL(row.url).origin === origin &&
    row.endDocument <= document.id && errorDocument <= document.id &&
    close(document.start) && close(row.end) && close(at);
}

// Match the complete URL in memory only. Do not log identifiers, query
// strings, headers, bodies, or the browser's raw network failure text.
function endpoint(url) {
  const path = URL.canParse(url) && new URL(url).pathname;
  return ['/api/command', '/api/view'].includes(path) ? path : 'other';
}

function describe({ id, url, method, start, end, cancelled, status, failed }) {
  return { id, method, endpoint: endpoint(url), start, end, status, failed, cancelled };
}

export function watchPage(page, now = () => performance.now()) {
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  const requests = [], errors = [], navigations = [];
  const seen = new WeakMap();
  // Main-frame requests bound the outgoing document even on unmarked
  // navigations. A later load cannot borrow its predecessor's cancellations.
  let lastDocument = 0;
  page.on('request', request => {
    const row = { id: requests.length + 1, url: request.url(), method: request.method(),
      type: request.resourceType(), start: now(), end: null, cancelled: false, failed: false,
      main: mainRequest(page, request), afterDocument: lastDocument };
    if (row.main && row.type === 'document') lastDocument = row.id;
    seen.set(request, row);
    requests.push(row);
  });
  page.on('response', response => {
    const row = seen.get(response.request());
    if (row) {
      row.status = response.status();
    }
  });
  function finish(request, failed) {
    const row = seen.get(request);
    if (!row) return;
    row.end = now();
    row.endDocument = lastDocument;
    row.failed = failed;
    row.cancelled = failed && request.failure()?.errorText === 'cancelled';
  }
  page.on('requestfinished', request => finish(request, false));
  page.on('requestfailed', request => finish(request, true));
  page.on('pageerror', error => {
    errors.push({ at: now(), errorDocument: lastDocument, address: fetchAddress(error), alone: page.frames().length === 1,
      message: /^Fetch API cannot load /.test(error.name) ? 'Fetch failed' : error.message.replace(/https?:\/\/\S+/g, '[URL]') });
  });

  async function navigate(method, args) {
    const origin = new URL(page.url()).origin;
    const start = now();
    const response = await page[method](...args);
    // Link this call to its actual main document. A failed navigation or
    // same-document history step provides no evidence of an unload.
    const document = response && seen.get(response.request());
    if (document?.main && document.type === 'document' && response.ok()) {
      navigations.push({ start, origin, document });
    }
    return response;
  }

  // Classify at assertion time. The failure event can arrive after pageerror.
  function report() {
    const used = new Set(), ignored = [], failures = [];
    for (const { address, at, errorDocument, alone, message } of errors) {
      const matches = requests.filter(r => address && r.url === address && r.start <= at);
      // An overlapping refusal still counts if the response body is open
      // or finishes much later. Only a settled, earlier refusal ages out.
      const near = matches.filter(r => (r.end != null && Math.abs(at - r.end) <= interval) ||
        (r.status >= 400 && (r.end == null || r.end >= at - interval)));
      const refused = near.some(r => (r.failed && !r.cancelled) || r.status >= 400);
      if (webkit && alone && !refused) {
        const candidate = near.find(r => !used.has(r) && navigations.some(n => duringUnload(r, at, errorDocument, n)));
        if (candidate) {
          used.add(candidate);
          ignored.push({ at, request: describe(candidate) });
          continue;
        }
      }
      failures.push({ at, error: address ? 'Fetch access control check failed for ' + endpoint(address) : message,
        requests: (near.length ? near : matches.slice(-1)).map(describe) });
    }
    return { failures, ignored };
  }
  return {
    goto: (...args) => navigate('goto', args),
    reload: (...args) => navigate('reload', args),
    goBack: (...args) => navigate('goBack', args),
    goForward: (...args) => navigate('goForward', args),
    failures: () => report().failures,
    trace: () => ({ ...report(), requests: requests.map(describe),
      navigations: navigations.map(({ start, document }) => ({ start, id: document.id })) }),
  };
}
