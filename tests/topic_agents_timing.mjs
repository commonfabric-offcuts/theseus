// On WebKit, navigating away while the roster timing is still queued can
// interrupt its pagehide upload. Let the normal report finish before leaving.
export function watchAgentsReport(page, visits = 1) {
  if (page.context().browser().browserType().name() !== 'webkit') return async () => {};
  const recorded = new Set();
  const isReport = response => {
    const request = response.request();
    if (!response.ok() || request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/command') return false;
    const command = request.postDataJSON();
    if (command.kind !== 'performance.record') return false;
    // Repeated visits can share one upload or arrive in separate batches.
    for (const row of command.args.records) if (row.kind === 'agents_open' && row.id) recorded.add(row.id);
    return recorded.size >= visits;
  };
  // Capture a fast response without delaying any of the UI checks.
  let received;
  const remember = response => { if (!received && isReport(response)) received = response; };
  page.on('response', remember);
  return async () => {
    page.off('response', remember);
    const response = received ?? await page.waitForResponse(isReport, { timeout: 25000 });
    const error = await response.finished();
    if (error) throw error;
  };
}
