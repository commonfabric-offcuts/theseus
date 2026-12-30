// Installed by Playwright in the disposable fixture only. The harness supplies the
// identity of the line under observation. No inference from a pointer or gaze.
export function install({ candidate, actor, instance_id }) {
  if (window !== top) return;
  const one = selector => document.querySelector(selector);
  const stack = id => one('#messages .reply-stack[data-stack="' + id + '"]');
  const card = id => one('#messages .message-card[data-id="' + id + '"]');
  const now = () => performance.now();
  localStorage.setItem('theseus-look', 'paper');
  sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
  const ready = {};
  function startup() {
    const first = one('#messages .message-card'), field = one('#inline-writing-body');
    const box = first?.getBoundingClientRect();
    if (box?.height && box.bottom > 0 && box.top < innerHeight) ready.cardMs ??= now();
    if (field?.getClientRects().length && field.matches(':enabled') && !field.readOnly) ready.fieldMs ??= now();
    if (!ready.cardMs || !ready.fieldMs) requestAnimationFrame(startup);
  }
  requestAnimationFrame(startup);

  // Scanning distant descendants can force the layout being deferred. Read
  // through the placeholder only for a previously visible, saved text line.
  function line(id, heading, saved = false) {
    const section = heading ? stack(id) : card(id)?.closest('.reply-stack');
    const box = section?.getBoundingClientRect();
    if (!box?.height || (!saved && (box.bottom < -innerHeight || box.top > 2 * innerHeight))) return null;
    const node = heading ? section.querySelector('.stack-head') : card(id).querySelector('.message-preview');
    if (!node) return null;
    if (heading) return node.getClientRects()[0]?.top ?? null;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text; (text = walker.nextNode());) {
      if (!text.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const rect = range.getClientRects()[0];
      if (rect?.height) return rect.top;
    }
    return null;
  }

  function measure() {
    const start = now();
    const sizes = [];
    let deferred = 0;
    for (const node of document.querySelectorAll('#messages .reply-stack[data-stack]')) {
      const box = node.getBoundingClientRect();
      if (box.bottom >= -2 * innerHeight && box.top <= 3 * innerHeight) continue;
      if (node.style.contentVisibility === 'auto') { deferred++; continue; }
      const style = getComputedStyle(node);
      const edges = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'];
      const size = box.height - edges.reduce((sum, key) => sum + parseFloat(style[key]), 0);
      if (size > 0) sizes.push([node, size]);
    }
    if (candidate) {
      document.documentElement.style.overflowAnchor = 'none';
      for (const [node, size] of sizes) {
        node.style.containIntrinsicBlockSize = 'auto ' + size + 'px';
        node.style.contentVisibility = 'auto';
        deferred++;
      }
    }
    return { eligible: sizes.length, deferred, height: document.scrollingElement.scrollHeight,
      ms: now() - start, browserAnchor: getComputedStyle(document.documentElement).overflowAnchor ?? 'unsupported' };
  }

  let run;
  function begin({ name, id, target, trigger, follow = false, returning = false, waiting = false }) {
    const heading = trigger === 'rail';
    const before = target ?? (heading ? null : line(id, false));
    run = { name, id, heading, follow, returning, target: before, trigger, start: now(), frames: [], inputs: [],
      startY: scrollY, waiting, active: !trigger, correctionMs: 0, corrections: 0 };
    return before;
  }
  function saveIntent(ids) {
    for (const id of ids) {
      const top = line(id, false);
      if (top == null || top < 90 || top > innerHeight - 40) continue;
      run.intent = { id, top, y: scrollY, index: run.frames.length };
      // Release an intentionally delayed restoration only after the reader
      // has chosen a new line. Cancellation must still prevent a correction.
      if (run.waiting) {
        run.releaseMs = now() - run.start;
        run.waiting = false;
      }
      return id;
    }
  }
  function input(event) {
    if (!run || !event.isTrusted) return;
    const { type, key } = event;
    const row = event.target.closest?.('[data-open-dossier]')?.dataset.openDossier;
    run.inputs.push({ ms: now() - run.start, type, key, row });
    if (!run.active) {
      if ((run.trigger === 'rail' && row === run.id && (type === 'click' || key === 'Enter')) ||
          (run.trigger === 'close' && type === 'click')) {
        run.active = true;
        run.triggerMs = now() - run.start;
        if (run.heading) {
          // Size just the requested destination before the product positions it.
          const section = stack(run.id);
          run.wasDeferred = section?.style.contentVisibility === 'auto';
          if (candidate && section) {
            const start = now();
            section.style.contentVisibility = 'visible';
            run.measureHeight = section.getBoundingClientRect().height;
            run.measureMs = now() - start;
          }
          window.replyDuringJump?.(run.id);
        }
      }
      return;
    }
    if (type !== 'click') run.cancelMs ??= now() - run.start;
  }
  for (const type of ['pointerdown', 'wheel', 'keydown', 'touchstart', 'click'])
    addEventListener(type, input, { capture: true, passive: true });

  function frame() {
    requestAnimationFrame(frame);
    if (!run?.active || !document.body) return;
    const { id, heading } = run;
    if (run.returning && !run.waiting && run.cancelMs == null && !run.setup && card(id)) run.setup = measure();
    const raw = line(id, heading, !heading && !run.follow && run.cancelMs == null);
    const inView = raw !== null && raw >= 0 && raw < innerHeight;
    if (inView && run.firstMs == null) {
      run.firstMs = now() - run.start;
      if (heading) run.target = raw;
    }
    let top = raw;
    // Correct only residual motion after the app has done its own positioning.
    // Never chase the tail, another gesture, or a missing/hidden message.
    if (candidate && !run.waiting && run.cancelMs == null && !run.follow && run.target != null &&
        raw !== null && Math.abs(raw - run.target) > 1) {
      const start = now();
      scrollBy({ top: Math.round(raw - run.target), behavior: 'instant' });
      top = line(id, heading, true);
      run.correctionMs += now() - start;
      run.corrections++;
    }
    const active = document.activeElement, field = one('#messages .card-reply-composer textarea[id$="-writing-body"]');
    const selected = getSelection();
    run.frames.push({ ms: now() - run.start, raw, top, y: scrollY, height: document.scrollingElement.scrollHeight,
      intentTop: run.intent && line(run.intent.id, false, true),
      focus: active?.closest('.message-card')?.dataset.id ?? active?.id ?? null, tag: active?.tagName,
      ring: active?.matches(':focus-visible'), outline: active && getComputedStyle(active).outlineStyle,
      selected: selected?.toString(), draft: field?.value, writing: !!field && field === active,
      selection: field && [field.selectionStart, field.selectionEnd, field.selectionDirection] });
  }
  requestAnimationFrame(frame);
  window.probe = { ready, line, measure, begin, saveIntent, finish() { const result = run; run = null; return result; } };
  const saved = sessionStorage.getItem('experiment-return');
  if (saved) {
    sessionStorage.removeItem('experiment-return');
    begin(JSON.parse(saved));
  }
}
