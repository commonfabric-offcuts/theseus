// WebKit can reject a fetch on pagehide before Playwright even sees a request.
// Keep the observation separate from HTTP results and command receipts.
export function watchWindowReloads(page, { engine, origin, report }) {
  const started = performance.now(), pending = new Map();
  let phase = 'open', departing = false, documentNumber = 0, requestNumber = 0;
  const endpoints = new Map(['view', 'command'].map(name => [origin + '/api/' + name, name]));
  const interruptions = new Set([...endpoints.keys()].flatMap(url =>
    [url, url.slice('http:/'.length)].map(address => address + ' due to access control checks.')));
  const mark = (event, fields) => report.trace.push({
    ms: Math.round(100 * (performance.now() - started)) / 100, phase, departing, documentNumber, event, ...fields,
  });

  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) return;
    departing = false;
    documentNumber++;
    mark('navigation committed');
  });
  page.on('request', req => {
    const endpoint = endpoints.get(req.url());
    if (!endpoint) return;
    const request = ++requestNumber;
    pending.set(req, request);
    // Record operation names only. Never retain arguments, keys or bodies.
    let operation;
    try {
      const name = req.postDataJSON()?.[endpoint === 'view' ? 'name' : 'kind'];
      if (typeof name === 'string' && /^[a-z][a-z0-9_.-]{0,80}$/.test(name)) operation = name;
    } catch { /* Missing or non-JSON body. */ }
    mark('started', { request, endpoint, operation });
  });
  page.on('response', response => {
    const request = pending.get(response.request()), status = response.status();
    if (request || status >= 400) mark('response', { request, status });
    if (status >= 400) report.errors.push('HTTP ' + status + (request ? ' on request ' + request : ''));
  });
  for (const event of ['requestfinished', 'requestfailed']) {
    page.on(event, req => {
      const request = pending.get(req);
      if (event === 'requestfailed') {
        const reason = req.failure()?.errorText;
        mark(event, { request, reason });
        const cancelled = departing && (reason === 'cancelled' || reason === 'net::ERR_ABORTED');
        if (request && !cancelled) report.errors.push('Request ' + request + ' failed: ' + reason);
      } else if (request) mark(event, { request });
      pending.delete(req);
    });
  }
  page.on('pageerror', ({ message }) => {
    const interrupted = engine === 'webkit' && departing && interruptions.has(message);
    const list = interrupted ? report.interrupted : report.errors;
    mark('page error', { interrupted, errorIndex: list.length, pending: [...pending.values()] });
    list.push(message);
  });

  return async (name, ready) => {
    phase = name;
    departing = true;
    mark('reload requested', { pending: [...pending.values()] });
    try {
      await page.reload({ waitUntil: 'commit' });
    } finally {
      departing = false;
    }
    await page.waitForLoadState('load');
    mark('reload loaded');
    await ready.waitFor();
    mark('ready');
  };
}
