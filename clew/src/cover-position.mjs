// Scroll only the local cover, never the document underneath it.
export function revealSection(surface) {
  const side = surface.closest('#cover-side');
  const viewport = side ?? (surface.closest('#cover-drop') && surface.closest('#cover-content'));
  const panel = viewport && surface.querySelector('.cover-detail:not([hidden])');
  if (!panel) return;
  const bounds = viewport.getBoundingClientRect();
  const tabs = surface.querySelector('.cover-tabs').getBoundingClientRect();
  if (panel.getBoundingClientRect().bottom > bounds.bottom || tabs.top < bounds.top) {
    viewport.scrollTop += tabs.top - bounds.top;
  }
}

// There is one cover and one pending request, whichever way it is shown.
// A drop-down keeps its space in the page. Changing the reading width or
// returning different tab contents uses the same anchor as history paging.
export function coverPosition(doc, signal, place, surface, held, name, title, info, active, paintInfo, observeTitle) {
  const main = doc.getElementById('clew');
  const home = doc.getElementById('cover-home');
  const content = doc.getElementById('cover-content');
  const questions = doc.getElementById('thread-asks');
  const drop = doc.getElementById('cover-drop');
  const side = doc.getElementById('cover-side');
  const back = side.querySelector('button');
  const wide = doc.defaultView.matchMedia('(min-width: 1200px) and (min-height: 640px)');
  const mouse = doc.defaultView.matchMedia('(min-width: 761px) and (pointer: fine)');
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal });
  const focus = node => node.focus({ preventScroll: true });
  let openAtHome, firstClick;
  const expanded = (node, open) => {
    const value = String(open);
    if (node.getAttribute('aria-expanded') !== value) node.setAttribute('aria-expanded', value);
  };
  for (const node of [title, name]) node.setAttribute('aria-controls', 'cover-content');

  function describe() {
    const inline = openAtHome ?? !surface.hidden;
    const inHome = home.contains(content);
    home.toggleAttribute('data-cover-closed', !inline);
    const current = active();
    info.hidden = !current || !surface.hidden || (inHome && !inline);
    if (!current) {
      title.removeAttribute('aria-expanded');
      name.removeAttribute('aria-expanded');
      return;
    }
    if (!info.hidden) paintInfo();
    expanded(title, inHome && inline || !side.hidden);
    expanded(name, !drop.hidden || !side.hidden);
  }
  function move(to) {
    if (to === drop) home.style.height = home.getBoundingClientRect().height + 'px';
    else home.style.height = '';
    drop.hidden = to !== drop;
    side.hidden = to !== side;
    main.toggleAttribute('data-cover-side', to === side);
    if (to === drop) drop.prepend(content);
    else to.append(content);
    content.scrollTop = 0;
    side.scrollTop = 0;
    if (!questions.childElementCount) revealSection(surface);
    describe();
  }
  function change(to) {
    // The first few rows can be behind the held title. Keep the first
    // readable message in place while text reflows in the narrower chat.
    const inset = held.hidden ? 0 : held.firstElementChild.getBoundingClientRect().bottom;
    // Near the top the reader is still on the inline cover. Let its
    // contents leave normal flow without inventing blank space above chat.
    const readingCover = to === side && home.getBoundingClientRect().bottom > inset;
    const pin = held.hidden || readingCover ? null : place.visible(inset);
    place.paint(() => move(to), false, null, pin);
  }
  function close(returnFocus = false, returnInfo = false) {
    if (drop.hidden && side.hidden) return;
    if (surface.hidden) openAtHome = returnInfo || undefined;
    change(home);
    if (returnFocus) focus(held.hidden ? title : name);
  }
  function go() {
    openAtHome = true;
    if (!drop.hidden) move(home);
    doc.defaultView.scrollTo({ top: 0, behavior: 'instant' });
    held.hidden = true;
    // A scroll before the next frame can skip the observer's at-top state.
    // Start a fresh observation after making the title available for focus.
    observeTitle();
    focus(title);
  }
  const changes = new doc.defaultView.MutationObserver(describe);
  changes.observe(questions, { childList: true });
  signal.addEventListener('abort', () => changes.disconnect(), { once: true });
  function toggle(button) {
    if (!active() || main.hasAttribute('data-thread-renaming')) return;
    if (!side.hidden) focus(back);
    else if (button === title) {
      openAtHome = (openAtHome ?? !surface.hidden) ? (surface.hidden ? undefined : false) : true;
      describe();
    } else if (drop.hidden) move(drop);
    else close(true);
  }
  for (const node of [title, name]) {
    let spaceDown;
    const selecting = event => {
      const selection = doc.getSelection();
      return event.detail > 0 && selection && !selection.isCollapsed &&
        (node.contains(selection.anchorNode) || node.contains(selection.focusNode));
    };
    listen(node, 'click', event => {
      const rename = node === title && event.detail > 0 && mouse.matches && main.hasAttribute('data-inline-rename') &&
        !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
      if (rename && event.detail > 1) return;
      firstClick = undefined;
      if (event.defaultPrevented || selecting(event)) return;
      if (rename && side.hidden) firstClick = { openAtHome };
      toggle(node);
    });
    listen(node, 'keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.metaKey || event.ctrlKey || event.altKey ||
          (event.key !== ' ' && event.key !== 'Enter')) return;
      event.preventDefault();
      if (event.repeat) return;
      if (event.key === ' ') spaceDown = true;
      else {
        firstClick = undefined;
        toggle(node);
      }
    });
    // WebKit will not select the words of a native button. Give the
    // selectable title the same Enter and Space behavior as a button.
    listen(node, 'keyup', event => {
      if (event.defaultPrevented || event.isComposing || event.key !== ' ' || !spaceDown) return;
      spaceDown = false;
      event.preventDefault();
      firstClick = undefined;
      toggle(node);
    });
    listen(node, 'blur', () => { spaceDown = false; });
  }
  listen(title, 'dblclick', event => {
    if (!firstClick || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    openAtHome = firstClick.openAtHome;
    firstClick = undefined;
    describe();
  });
  listen(drop.querySelector('[data-go]'), 'click', go);
  listen(drop.querySelector('[data-dismiss]'), 'click', () => close(true));
  listen(drop.querySelector('[data-keep]'), 'click', () => {
    if (!wide.matches) return;
    change(side);
    focus(back);
  });
  listen(back, 'click', () => close(true));
  listen(wide, 'change', () => {
    if (!side.hidden && !wide.matches) close(side.contains(doc.activeElement));
  });
  listen(doc, 'keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || content.closest('[inert]') ||
        doc.querySelector('dialog[open], .clew-menu')) return;
    firstClick = undefined;
    if (drop.hidden && info.hidden) return;
    const focused = doc.activeElement;
    const fromInfo = info.contains(focused) || focused === title || focused === name;
    if (!info.hidden && !fromInfo && focused?.matches('textarea,input,[contenteditable]')) {
      dismissInfo(false);
      return;
    }
    event.preventDefault();
    if (!info.hidden) dismissInfo(fromInfo);
    else close(true);
  });
  function dismissInfo(returnFocus) {
    if (!drop.hidden || !side.hidden) close(returnFocus);
    else {
      openAtHome = undefined;
      describe();
      if (returnFocus) focus(title);
    }
  }
  function outside(event) {
    if (!title.contains(event.target)) firstClick = undefined;
    if (info.hidden && !drop.hidden && !held.contains(event.target) && !event.target.closest('.clew-ask-later, .cover-schedule-picker')) close();
  }
  listen(doc, 'click', outside);
  listen(doc, 'focusin', outside);
  return {
    describe,
    inline() {
      firstClick = undefined;
      openAtHome = undefined;
      if (!drop.hidden || !side.hidden) move(home);
    },
    atTitle() { if (!drop.hidden) close(false, !info.hidden); },
  };
}
