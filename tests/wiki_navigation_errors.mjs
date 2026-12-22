// WebKit can reject a performance upload when its document navigates away.
// Mark that call in the stack without changing the request or its outcome.
export async function watchWikiPageErrors(page, { engine, origin, leaving, errors, cancelledReads, shelfNotices }) {
  if (engine === 'webkit') await page.addInitScript(() => {
    let departing = false;
    window.addEventListener('pagehide', () => { departing = true; }, true);
    const fetch = window.fetch.bind(window);
    function departingTimingReport(url, init) { return fetch(url, init); }
    window.fetch = (url, init) => {
      if (departing && url === '/api/command' && JSON.parse(init.body).kind === 'performance.record')
        return departingTimingReport(url, init);
      return fetch(url, init);
    };
  });
  page.on('pageerror', error => {
    const detail = error.stack || error.message;
    // The Knowledge shelf can emit one resize notice on the clean control.
    // Only the creation fixture accepts it and checks its count separately.
    if (engine === 'webkit' && shelfNotices && new URL(page.url()).searchParams.get('view') === 'knowledge' &&
        detail === 'ResizeObserver loop completed with undelivered notifications.') {
      shelfNotices.push(detail);
      return;
    }
    if (engine === 'webkit' && leaving()) {
      const first = detail.split('\n')[0];
      if (first === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.') {
        cancelledReads?.push(detail);
        return;
      }
      if (first === 'Fetch API cannot load ' + origin + '/api/command due to access control checks.' &&
          detail.includes('departingTimingReport')) {
        console.log('WebKit cancelled a departing performance.record', detail);
        return;
      }
    }
    errors.push(detail);
  });
}
