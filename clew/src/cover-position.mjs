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
export function coverPosition(doc, signal, place, surface, held, name, title) {
  const main = doc.getElementById('clew');
  const home = doc.getElementById('cover-home');
  const content = doc.getElementById('cover-content');
  const questions = doc.getElementById('thread-asks');
  const empty = () => surface.hidden && !questions.childElementCount;
  const drop = doc.getElementById('cover-drop');
  const side = doc.getElementById('cover-side');
  const back = side.querySelector('button');
  const wide = doc.defaultView.matchMedia('(min-width: 1200px) and (min-height: 640px)');
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal });
  const focus = node => node.focus({ preventScroll: true });

  function describe() {
    if (empty() && !home.contains(content)) close(doc.activeElement === doc.body);
    if (empty() || !side.hidden) {
      name.removeAttribute('aria-expanded');
      name.removeAttribute('aria-controls');
    } else {
      name.setAttribute('aria-expanded', String(!drop.hidden));
      name.setAttribute('aria-controls', drop.id);
    }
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
  function close(returnFocus = false) {
    if (drop.hidden && side.hidden) return;
    change(home);
    if (returnFocus) focus(held.hidden ? surface : name);
  }
  function go() {
    if (!drop.hidden) move(home);
    doc.defaultView.scrollTo({ top: 0, behavior: 'instant' });
    focus(title);
  }
  const changes = new doc.defaultView.MutationObserver(describe);
  changes.observe(questions, { childList: true });
  signal.addEventListener('abort', () => changes.disconnect(), { once: true });
  listen(name, 'click', () => {
    if (empty()) go();
    else if (!side.hidden) focus(back);
    else if (drop.hidden) move(drop);
    else close(true);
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
    if (event.key !== 'Escape' || event.defaultPrevented || drop.hidden || doc.querySelector('.clew-ask-later[open]')) return;
    event.preventDefault();
    close(true);
  });
  function outside(event) {
    if (!drop.hidden && !held.contains(event.target) && !event.target.closest('.clew-ask-later')) close();
  }
  listen(doc, 'click', outside);
  listen(doc, 'focusin', outside);
  return {
    describe,
    inline() { if (!drop.hidden || !side.hidden) move(home); },
    atTitle() { if (!drop.hidden) close(); },
  };
}
