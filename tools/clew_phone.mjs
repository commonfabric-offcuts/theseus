// A separate, same-origin test tab observes only event kind and clock values.
// The tested document, its inputs and the application scripts stay untouched.
const open = document.querySelector('#open');
const status = document.querySelector('#status');
const results = document.querySelector('ol');
let code = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
function show(phase, text) {
  status.dataset.phase = phase;
  status.textContent = text;
}
let compare = false;
try {
  const response = await fetch('/trial/start', {method:'POST', redirect:'error',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({code})});
  if (!response.ok) throw Error('Link expired');
  compare = (await response.json()).compare;
  open.disabled = false;
  show('ready', compare ? 'First, try the current page.' : 'Rehearsal only. Both tabs use the current page.');
} catch {
  show('closed', 'Use a new private link. This one could not start the test.');
} finally {
  code = '';
}

open.addEventListener('click', () => {
  const next = results.children.length;
  const candidate = compare && next === 1;
  const url = new URL(candidate ? '/clew/' : '/', location.origin);
  url.searchParams.set('topic', 'trail');
  const child = window.open(url.href, '_blank');
  if (!child) return show('blocked', 'Allow this test tab to open, then try again.');
  open.disabled = true;
  show('loading', 'Waiting for the reply box…');
  let target, pending, finished = false;
  const times = [];
  const until = Date.now() + 120000;
  function end(message) {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    target?.removeEventListener('beforeinput', before);
    target?.removeEventListener('input', after);
    target?.ownerDocument.removeEventListener('visibilitychange', changed);
    if (message) {
      show('retry', message);
      open.disabled = false;
      return;
    }
    const sorted = times.slice().sort((a,b) => a-b);
    const row = document.createElement('li');
    const label = candidate ? 'Clew' : (compare ? 'Current page' : 'Current page ' + (next + 1));
    row.textContent = label + ' — median ' + ((sorted[14] + sorted[15]) / 2).toFixed(1) + ' ms, 30 inputs';
    results.append(row);
    if (next) show('done', 'Finished. These times stay in this tab.');
    else {
      show('ready', 'Close the first test tab, then try the second.');
      open.disabled = false;
    }
  }
  function changed() {
    if (target.ownerDocument.hidden) end('The test tab went into the background. Try that round again.');
  }
  function before(event) {
    pending = event.isTrusted && event.inputType === 'insertText' && !event.isComposing
      ? child.performance.now() : undefined;
  }
  function after(event) {
    const start = pending;
    pending = undefined;
    if (!event.isTrusted || start == null || event.inputType !== 'insertText' || event.isComposing) return;
    child.requestAnimationFrame(() => child.requestAnimationFrame(() => {
      if (finished) return;
      if (!target.isConnected || target.ownerDocument.hidden || target.ownerDocument !== child.document ||
          !target.getBoundingClientRect().height || Date.now() > until)
        return end('The reply box disappeared. Try that round again.');
      times.push(child.performance.now() - start);
      if (times.length === 30) end();
    }));
  }
  const timer = setInterval(() => {
    if (child.closed || Date.now() > until) return end('The round needs 30 letters. Please try again.');
    try {
      if (target) {
        if (child.document !== target.ownerDocument || !target.isConnected) end('Page changed. Try again.');
        return;
      }
      if (child.location.href !== url.href) return;
      const input = child.document.querySelector('#inline-writing-body, #writing-body');
      if (!input || !input.getBoundingClientRect().height || input.disabled) return;
      target = input;
      target.addEventListener('beforeinput', before);
      target.addEventListener('input', after);
      target.ownerDocument.addEventListener('visibilitychange', changed);
      show('armed', 'Type at least 30 letters in the test tab.');
    } catch {
      end('The test tab left this private board. Close it and try again.');
    }
  }, 100);
});
