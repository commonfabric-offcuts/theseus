// Typing reveals the caret, never the whole (possibly very tall) card.
// Unlike the card-selection rule this has no margin while the caret is visible.
export function caretRevealBy(caret, area, top, maximum) {
  const values = [caret?.top, caret?.bottom, area?.top, area?.bottom, top, maximum];
  if (!values.every(Number.isFinite) || area.bottom <= area.top ||
      caret.bottom < caret.top || caret.bottom - caret.top > area.bottom - area.top || maximum < 0) return 0;
  const deficit = caret.top < area.top ? caret.top - area.top : caret.bottom > area.bottom ? caret.bottom - area.bottom : 0;
  if (!deficit) return 0;
  return Math.max(0, Math.min(maximum, top + deficit)) - top;
}

// A textarea exposes its selection offsets but no caret rectangle. Lay out
// the same text/font/width in an inert, hidden projection. The native producer
// independently checks the result against actual painted textarea carets.
export function caretRect(field, width) {
  const doc = field.ownerDocument, view = doc.defaultView, style = view.getComputedStyle(field);
  if (field.isContentEditable) {
    const selection = doc.getSelection();
    if (!selection?.rangeCount || !field.contains(selection.focusNode)) return null;
    const range = doc.createRange();
    range.setStart(selection.focusNode, selection.focusOffset);
    const rect = range.getBoundingClientRect();
    return rect.height ? rect : null;
  }
  const mirror = doc.createElement('div'), suffix = doc.createElement('span');
  mirror.setAttribute('aria-hidden', 'true'); mirror.inert = true;
  mirror.style.cssText = 'all:initial;position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:break-word';
  for (const property of ['font', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch',
    'fontVariant', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textIndent', 'textTransform',
    'textAlign', 'direction', 'wordBreak', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'boxSizing'])
    mirror.style[property] = style[property];
  const fieldRect = field.getBoundingClientRect(); mirror.style.width = `${width ?? fieldRect.width}px`;
  const at = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
  mirror.append(doc.createTextNode(field.value.slice(0, at)));
  suffix.textContent = field.value.slice(at) || '\u200b'; mirror.append(suffix); doc.body.append(mirror);
  try {
    // A collapsed Range before a newline has an empty rectangle in Chromium.
    // The suffix's first inline fragment still identifies that caret line.
    const caret = suffix.getClientRects()[0], origin = mirror.getBoundingClientRect();
    if (!(caret?.height > 0)) return null;
    // WebKit paints the caret from the line's content area, rather than the
    // DOM glyph fragment. Its line origin is inside the textarea's padding.
    // Keep that metric distinction explicit; native paint checks cover both.
    if (/Apple/.test(view.navigator?.vendor ?? '')) {
      const height = parseFloat(style.lineHeight), leading = (height - caret.height) / 2;
      const top = fieldRect.top + caret.top - origin.top - parseFloat(style.paddingTop) - leading - field.scrollTop;
      return { top, bottom: top + height };
    }
    return { top: fieldRect.top + caret.top - origin.top - field.scrollTop,
      bottom: fieldRect.top + caret.bottom - origin.top - field.scrollTop };
  } finally { mirror.remove(); }
}

export function revealFieldCaret(field) {
  const maximum = field.scrollHeight - field.clientHeight;
  if (maximum <= 0) return;
  const style = field.ownerDocument.defaultView.getComputedStyle(field);
  const box = field.getBoundingClientRect();
  const clientTop = box.top + field.clientTop;
  const area = {
    top: clientTop + parseFloat(style.paddingTop),
    bottom: clientTop + field.clientHeight - parseFloat(style.paddingBottom),
  };
  // The mirror has no scrollbar, so give it the textarea's text width.
  const width = Math.min(box.width, field.clientWidth + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth));
  field.scrollTop += caretRevealBy(caretRect(field, width), area, field.scrollTop, maximum);
}

function docked(host, bar) {
  return bar && !bar.hidden && (bar.parentElement === host || bar.classList.contains('above'));
}

// A collapsed range on an element boundary can have no box. Only use
// these adjacent lines to clear the full-page tools, never the whole card.
function dockedLineRect(field) {
  const selection = field.ownerDocument.getSelection();
  if (!selection?.rangeCount || !field.contains(selection.focusNode)) return null;
  const {focusNode: line, focusOffset: at} = selection;
  // Empty paragraphs and table cells hold a single BR.
  if (line.childNodes.length === 1 && line.firstChild.nodeName === 'BR') {
    const blank = line.firstChild.getBoundingClientRect();
    return blank.height ? blank : line.getBoundingClientRect();
  }
  // Only the adjacent fragment of a wrapped link is on the caret line.
  const previous = line.childNodes[at - 1], next = line.childNodes[at];
  const link = '.words-link[contenteditable="false"]';
  if (previous?.matches?.(link)) {
    const pieces = previous.getClientRects();
    return pieces[pieces.length - 1];
  }
  return next?.matches?.(link) ? next.getClientRects()[0] : null;
}

function reveal(field, host, bar, previousPortHeight) {
  const doc = field.ownerDocument, view = doc.defaultView;
  const caret = caretRect(field) ?? (docked(host, bar) && field.isContentEditable ? dockedLineRect(field) : null);
  if (!caret) return;
  let scroller = null;
  for (let at = host; at && at !== doc.body && at !== doc.documentElement; at = at.parentElement)
    if (/^(auto|scroll|overlay)$/.test(view.getComputedStyle(at).overflowY)) { scroller = at; break; }
  const visual = view.visualViewport;
  const area = { top: visual?.offsetTop ?? 0, bottom: (visual?.offsetTop ?? 0) + (visual?.height ?? view.innerHeight) };
  let previousBottom = area.bottom;
  if (scroller) for (let at = scroller; at; at = at.parentElement) {
    if (!/(auto|scroll|overlay|hidden|clip)/.test(view.getComputedStyle(at).overflowY)) continue;
    const rect = at.getBoundingClientRect();
    const top = rect.top + at.clientTop, height = at.clientHeight;
    area.top = Math.max(area.top, top);
    area.bottom = Math.min(area.bottom, top + height);
    if (previousPortHeight !== undefined)
      previousBottom = Math.min(previousBottom, top + (at === host ? previousPortHeight : height));
  }
  // A footer reduces the bottom edge. A caret already above or below
  // the old port was not displaced by the footer.
  if (previousPortHeight !== undefined &&
      (scroller !== host || caret.top < area.top || caret.bottom > previousBottom || caret.bottom <= area.bottom)) return;
  // On a full page the tools stick to the viewport edge. The inline
  // sheet toolbar scrolls with its card and never covers the caret.
  if (docked(host, bar)) {
    const rect = bar.getBoundingClientRect();
    if (bar.classList.contains('above')) area.top = Math.max(area.top, rect.bottom);
    else area.bottom = Math.min(area.bottom, rect.top);
  }
  const owner = scroller ?? doc.scrollingElement;
  if (!owner) return;
  const by = caretRevealBy(caret, area, owner.scrollTop, Math.max(0, owner.scrollHeight - owner.clientHeight));
  if (by) owner.scrollTop += by;
}

// One editor opening owns these listeners and its pending frame. Read the
// final selection after WritingInput's line gestures and existing Undo finish.
export function watchNotebookCaret(field, host, bar) {
  // A field with no owner document (a test's fake) has no frames to reveal in; watching it is a no-op.
  const view = field.ownerDocument?.defaultView;
  if (!view?.requestAnimationFrame || !view.AbortController) return () => {};
  const listening = new view.AbortController(), options = { signal: listening.signal };
  let before = null, frame = null, keyStart = null;
  const cancel = () => {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = before = keyStart = null;
  };
  field.addEventListener('beforeinput', () => {
    // Several inputs can arrive before their reveal frame. Preserve the first
    // position: a later beforeinput may already see the browser's caret jump.
    if (before !== null) return;
    before = [];
    for (let at = host; at; at = at.parentElement) before.push([at, at.scrollTop]);
  }, options);
  field.addEventListener('input', () => {
    keyStart = null;
    if (frame !== null) view.cancelAnimationFrame(frame);
    const parent = host.parentElement;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      const places = before; before = null;
      // A dock/float handoff moves this editor with its scroll already restored.
      if (!field.isConnected || field.ownerDocument.activeElement !== field || host.parentElement !== parent) return;
      const phoneSheet = host.classList?.contains('notebook-sheet-page') &&
        view.matchMedia?.('(max-width: 760px)').matches;
      for (const [at, top] of places ?? []) {
        // WebKit can round its native caret scroll by a pixel. Reversing that
        // pixel on every input makes the sheet alternate between positions.
        const tolerance = phoneSheet && at === host ? 1 : 0;
        if (Math.abs(at.scrollTop - top) > tolerance) at.scrollTop = top;
      }
      if (field.isContentEditable) revealFieldCaret(field);
      reveal(field, host, bar);
    });
  }, options);
  // A save failure can narrow the visible area after the last input frame.
  // Only reveal a clipped caret when the sheet's recovery footer takes room.
  // Text fields can be created before mounting. A floating editor can
  // also move into a sheet without being recreated. Bind on focus so the
  // current sheet supplies the footer and a former one cannot move it.
  let recoveryResize;
  const stopRecovery = () => { recoveryResize?.disconnect(); recoveryResize = null; };
  const watchRecovery = () => {
    stopRecovery();
    const parent = host.parentElement;
    const footer = parent?.querySelector(':scope > .notebook-sheet-status');
    if (!footer) return;
    const recoveryText = () => footer.querySelector(':scope > .deck-status > [data-save=attention]') ? footer.textContent : '';
    let portHeight = host.clientHeight, footerHeight = footer.offsetHeight, text = recoveryText();
    const observer = new view.ResizeObserver(() => {
      if (observer !== recoveryResize) return;
      const previousPortHeight = portHeight;
      const previousFooterHeight = footerHeight, previousText = text;
      portHeight = host.clientHeight;
      footerHeight = footer.offsetHeight;
      text = recoveryText();
      if (text && text !== previousText && footerHeight > previousFooterHeight && portHeight < previousPortHeight &&
          !listening.signal.aborted && field.isConnected && field.ownerDocument.activeElement === field &&
          host.parentElement === parent) reveal(field, host, bar, previousPortHeight);
    });
    recoveryResize = observer;
    observer.observe(host);
    observer.observe(footer);
  };
  if (host.classList?.contains('notebook-sheet-page') && view.ResizeObserver) {
    field.addEventListener('focus', watchRecovery, options);
    field.addEventListener('blur', stopRecovery, options);
    if (field.ownerDocument.activeElement === field) watchRecovery();
  }
  for (const type of ['wheel', 'pointerdown', 'touchstart']) host.addEventListener(type, cancel, options);
  // A phone toolbar can be taller than the keyboard's normal 10% margin.
  const afterMove = () => {
    if (docked(host, bar) && field.isContentEditable && field === field.ownerDocument.activeElement)
      reveal(field, host, bar);
  };
  // A table can handle Enter on the field, WritingInput handles Control-E
  // on the deck, and native arrows run after keydown. Compare the moving
  // end before any of these handlers and after all of them. A consumed key
  // that left it alone must not undo a manual scroll.
  const queueMove = (start = null) => {
    keyStart = start;
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      const from = keyStart; keyStart = null;
      if (from) {
        const to = field.ownerDocument.getSelection();
        if (field.composing || !to?.rangeCount || (from.node === to.focusNode && from.offset === to.focusOffset)) return;
      }
      afterMove();
    });
  };
  if (bar) field.addEventListener('keydown', event => {
    if (frame !== null || event.isComposing || event.keyCode === 229 || field.composing || !docked(host, bar)) return;
    const navigation = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Tab|Enter)$/.test(event.key);
    const lineKey = event.ctrlKey && /^[abefnp]$/i.test(event.key);
    if (!navigation && !lineKey && !(event.metaKey && /^a$/i.test(event.key))) return;
    const selection = field.ownerDocument.getSelection();
    if (selection?.rangeCount) queueMove({node:selection.focusNode, offset:selection.focusOffset});
  }, {...options, capture:true});
  // The keyboard can appear after the native tap and before any input.
  // Follow the browser's automatic pan, but let a finger or wheel take
  // over until the next edit. Dismissing the keyboard is not a reveal.
  const viewport = view.visualViewport;
  if (viewport && docked(host, bar)) {
    let height = viewport.height, top = viewport.offsetTop, manual = false;
    const fit = () => {
      const shrink = viewport.height < height;
      const pan = viewport.height === height && viewport.offsetTop !== top && height < view.innerHeight;
      height = viewport.height; top = viewport.offsetTop;
      if ((shrink || pan) && !manual && view.matchMedia('(max-width: 760px)').matches) queueMove();
    };
    for (const type of ['wheel','touchmove'])
      host.addEventListener(type, () => { manual = true; cancel(); }, {...options, passive:true});
    for (const type of ['focus','beforeinput'])
      field.addEventListener(type, () => { manual = false; }, options);
    viewport.addEventListener('resize', fit, options);
    viewport.addEventListener('scroll', fit, options);
  }
  return Object.assign(() => { cancel(); stopRecovery(); listening.abort(); }, {cancel, afterMove});
}
