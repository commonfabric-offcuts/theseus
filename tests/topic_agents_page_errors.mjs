export async function observeTopicAgentErrors(context, origin, report) {
  const webkit = context.browser().browserType().name() === 'webkit';
  report.cancelledTimings ??= [];
  // WebKit can report a canceled timing upload on pagehide as a page error.
  // Tag only that fetch in the stack. Leave its request and response intact.
  if (webkit) await context.addInitScript(() => {
    let leaving = false;
    addEventListener('pagehide', event => { if (event.isTrusted) leaving = true; }, true);
    addEventListener('pageshow', () => { leaving = false; }, true);
    const send = window.fetch.bind(window);
    function sendExitTiming(input, options) { return send(input, options); }
    window.fetch = (input, options) => {
      if (leaving && typeof input === 'string' && options?.method === 'POST' &&
          new URL(input, location.href).href === location.origin + '/api/command' &&
          JSON.parse(options.body).kind === 'performance.record') return sendExitTiming(input, options);
      return send(input, options);
    };
  });
  context.on('page', p => p.on('pageerror', error => {
    const detail = { url: p.url(), message: error.message, stack: error.stack };
    if (webkit && error.stack?.startsWith(`Fetch API cannot load ${origin}/api/command due to access control checks.\n`) &&
        error.stack.includes('at sendExitTiming ')) report.cancelledTimings.push(detail);
    else report.errors.push(detail);
  }));
}
