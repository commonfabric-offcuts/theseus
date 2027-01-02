// Only the check can mark a navigation. An app redirect or a cancelled
// request by itself is never enough to excuse a page error.
const refusalInterval = 50;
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

function refused(row) {
  return (row.failed && !row.cancelled) || row.status >= 400;
}

function ownApi(address, origin) {
  if (!address || !URL.canParse(address)) return false;
  const url = new URL(address);
  return url.origin === origin && !url.username && !url.password && url.pathname.startsWith('/api/');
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
  // Capture event order, even when the request, error and commit all have
  // the same timestamp. An unmarked replacement supersedes a marked one.
  let replacing;
  page.on('framenavigated', frame => {
    // A history update can fire this event while the outgoing page is
    // still waiting for the replacement document's response headers.
    if (replacing?.status != null && frame === page.mainFrame()) {
      replacing.commit = now();
      replacing = undefined;
    }
  });
  page.on('request', request => {
    const row = { id: requests.length + 1, url: request.url(), method: request.method(),
      type: request.resourceType(), start: now(), end: null, cancelled: false, failed: false,
      main: mainRequest(page, request) };
    if (row.main && row.type === 'document') replacing = row;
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
    if (failed && replacing === row) replacing = undefined;
    row.failed = failed;
    row.cancelled = failed && request.failure()?.errorText === 'cancelled';
  }
  page.on('requestfinished', request => finish(request, false));
  page.on('requestfailed', request => finish(request, true));
  page.on('pageerror', error => {
    errors.push({ at: now(), document: replacing, address: fetchAddress(error), alone: page.frames().length === 1,
      message: /^Fetch API cannot load /.test(error.name) ? 'Fetch failed' : error.message.replace(/https?:\/\/\S+/g, '[URL]') });
  });

  async function navigate(action) {
    const origin = new URL(page.url()).origin;
    const before = requests.length;
    const response = await action();
    // Link this call to its actual main document. A failed navigation or
    // same-document history step provides no evidence of an unload.
    const document = response && seen.get(response.request());
    if (document?.id > before && document.commit != null && !document.failed && response.ok()) {
      document.outgoingOrigin = origin;
      navigations.push({ start: document.start, commit: document.commit, id: document.id });
    }
    return response;
  }

  // Match the actual main document requested by this link, not a popup,
  // unrelated API response or history change.
  function follow(destination, activate) {
    return navigate(async () => {
      const [response] = await Promise.all([
        page.waitForResponse(res => {
          const row = seen.get(res.request());
          return row?.main && row.type === 'document' && row.url === destination;
        }),
        page.waitForURL(destination),
        activate(),
      ]);
      return response;
    });
  }

  // Classify at assertion time. A refusal can settle after the page error.
  function report() {
    const ignored = [], failures = [];
    for (const { address, at, document, alone, message } of errors) {
      const origin = document?.outgoingOrigin;
      const unloading = webkit && alone && origin && ownApi(address, origin);
      // Keep refusals from overlapping requests, including a streaming
      // response whose body does not finish until long after the error.
      const near = requests.filter(r => {
        if (r.start > at + refusalInterval || (r.end != null && r.end < at - refusalInterval)) return false;
        if (refused(r)) return unloading || r.url === address;
        return r.url === address && r.start <= at && r.end != null && r.end <= at + refusalInterval;
      });
      // WebKit may emit multiple rejections per cancelled fetch, or reject
      // before the network layer even sees a request.
      if (unloading && !near.some(refused)) {
        ignored.push({ at, document: document.id, endpoint: endpoint(address) });
        continue;
      }
      const last = requests.findLast(r => r.url === address && r.start <= at);
      failures.push({ at, error: address ? 'Fetch access control check failed for ' + endpoint(address) : message,
        requests: (near.length || !last ? near : [last]).map(describe) });
    }
    return { failures, ignored };
  }
  return {
    follow,
    goto: (...args) => navigate(() => page.goto(...args)),
    reload: (...args) => navigate(() => page.reload(...args)),
    goBack: (...args) => navigate(() => page.goBack(...args)),
    goForward: (...args) => navigate(() => page.goForward(...args)),
    failures: () => report().failures,
    trace: () => ({ ...report(), requests: requests.map(describe), navigations }),
  };
}
