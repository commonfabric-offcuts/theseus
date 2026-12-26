// Serialized into the isolated page after the release probe's fetch hook.
export function traceRequests(win, pending) {
  const send = win.fetch;
  win.fetch = async (url, init) => {
    const path = new URL(url, win.location.href).pathname;
    if (!['/api/view', '/api/command'].includes(path)) return send(url, init);
    const headers = new Headers(init.headers);
    const row = { seq: pending.requests.length + 1, start: performance.now(), end: null };
    headers.set('X-Replay-Request', String(row.seq));
    pending.requests.push(row);
    const before = win.speedTrace.reads.length;
    try {
      const result = send(url, { ...init, headers });
      const read = win.speedTrace.reads[before];
      if (read) row.start = read.started;
      const response = await result;
      row.status = response.status;
      // Fetch resolves at headers. Consume a clone concurrently, allowing
      // the product to start its own read immediately.
      const body = response.clone();
      const done = path === '/api/view' ? body.arrayBuffer() : body.json().then(value => {
        if (value.status !== 'committed') return;
        const { kind, args } = JSON.parse(init.body);
        const finalDraft = kind === 'draft.save' && pending.current?.typing &&
          args.body === pending.current.expected;
        pending.commits.push({ operation: kind, start: row.start, finalDraft: Boolean(finalDraft) });
      });
      done.catch(() => { row.bodyFailed = true; }).finally(() => { row.end = performance.now(); });
      return response;
    } catch (error) {
      row.status = 0;
      row.end = performance.now();
      throw error;
    }
  };
}
