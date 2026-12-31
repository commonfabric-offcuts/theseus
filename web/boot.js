// The page's boot, ahead of its modules (docs/rails.md, "One build per document").
// aim_next/web_build.py writes this file into index.html as an inline script
// before the entry, and the page's policy allows it by its hash: it needs no
// request of its own, so it is there however the server is.
//
// Every module of a document comes from the build its index.html named
// in its build marker and import map. A deploy between the index.html and its modules, or a phone
// loading them slowly while the server restarts, leaves the server refusing
// that build's addresses, or not answering. The module graph then fails as a
// whole: none of it runs, so the page assembles nothing from two builds, and
// the browser says so only by an error on the entry's script element. Nothing
// has run, so the document holds no writing; what this device kept of earlier
// writing stays in its stores, for the next load to offer as any load does.
//
// When the server serves another build, the page loads afresh on it. A load
// gets the build the server serves as it answers. During a transport outage,
// the document stays visible with Reconnecting until the server can answer.
// An asset failure while its own build is answering still offers Reload.
let bootNoticeClosed = false;
let bootChecking = false;
addEventListener('error', async event => {
  const script = event.target;
  if (!(script instanceof HTMLScriptElement) || script.type !== 'module' || !script.src) return;
  const path = new URL(script.src).pathname;
  const own = /^\/c\/.+\.[0-9a-f]{12}\.m?js$/.test(path)
    ? document.querySelector('meta[name="aim-next-build"]')?.content : /^\/b\/([^/]+)\//.exec(path)?.[1];
  if (!own || bootChecking) return;
  bootChecking = true;
  const say = () => {
    const status = document.getElementById('app-status');
    if (bootNoticeClosed) { status.hidden = true; return; }
    const again = document.createElement('button');
    again.type = 'button'; again.className = 'updated-reload'; again.setAttribute('aria-label', 'Reload Theseus'); again.textContent = 'Reload';
    again.onclick = () => location.reload();
    // No module ran, so this fallback cannot import the page's notice helper.
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'page-notice-close'; close.textContent = '×';
    close.setAttribute('aria-label', 'Close notice');
    close.onclick = () => {
      bootNoticeClosed = true; status.hidden = true;
      if (document.activeElement === close) document.getElementById('main')?.focus({ preventScroll: true });
    };
    status.replaceChildren('Theseus could not open this page.', again, close);
    status.hidden = false;
  };
  const read = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch('/api/build', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (response.status >= 500) return undefined;
      if (!response.ok) return null;
      return await response.json().catch(error => {
        if (error.name === 'SyntaxError') return null;
        throw error;
      });
    } catch { return undefined; }
    finally { clearTimeout(timeout); }
  };
  const notice = document.getElementById('topic-reconnecting');
  let served = await read(), interrupted = false;
  for (let delay = 250; served === undefined; delay = Math.min(delay * 2, 4000)) {
    if (!interrupted) {
      document.getElementById('app-status').hidden = true;
      notice.hidden = false;
      interrupted = true;
    }
    await new Promise(resolve => setTimeout(resolve, delay));
    served = await read();
  }
  notice.hidden = true;
  if (interrupted || typeof served?.build === 'string' && served.build && served.build !== own) location.reload();
  else { say(); bootChecking = false; }
}, true);
