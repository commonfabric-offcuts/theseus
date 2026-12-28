// On a phone the side rail gets out of the topic's way: the topic comes
// first, and "☰ Outcomes" at its top opens the rail as a drawer over it. The
// rail's notices stay above the topic while it is closed. It opens on the
// open topic, in the middle of the drawer, so a lit topic beside it shows
// whole. Anything in the rail that goes somewhere (a topic, a Notebook page,
// "← Outcomes", the logo) closes the drawer as it goes. Escape, Close on
// phones and the backdrop on wider touch screens restore the opener.
// In-place actions (New topic's title line, More topics, Retry, the Done
// group) keep the drawer open with focus on what appeared. On desktop the rail
// stays beside the topic and the control is not shown (aim.css), so the
// drawer is never open there. Inside a topic or a Conversation the drawer
// holds the outline, which says where it opens (place): on the row the keys
// or a press chose there, while no move begun elsewhere has come
// since, else on the open topic.

// Where a tap goes somewhere: a link or a row.
const GOES = 'a[href], a[data-href], .nav-item';
// What opens and closes it: "☰ Outcomes" at the top of the page, and on a
// phone the line under it that says what is new elsewhere.
const OPENS = '#rail-open, [data-opens-rail]';

// The drawer stays across moves in place (in-place-navigation.mjs): the
// control and the page are found each time, since a move puts back fresh
// ones, and the listeners are added by listen, which the shell gives so they
// stay with it.
// place(pointer): puts the focus on the row the rail's own keys keep, answering
// whether it did; while none does, the drawer opens on the open topic.
export function railDrawer(doc = document, win = doc.defaultView, listen = (target, type, listener) => target.addEventListener(type, listener), place = () => false) {
  const rail = doc.getElementById('rail'), backdrop = doc.getElementById('rail-backdrop');
  const control = () => doc.getElementById('rail-open'), main = () => doc.getElementById('main');
  if (!rail || !control() || !backdrop || !main()) throw Error('The phone rail needs its rail, its control, its backdrop and the page.');
  const phone = win.matchMedia('(max-width: 760px), (pointer: coarse)');
  const isOpen = () => rail.classList.contains('open');
  // The rail keeps its controls across openings. Async actions need to know
  // whether the same drawer opening still owns the gesture.
  let opening = isOpen() ? {} : null;
  const set = (open, restore = false, pointer = false, resume = null) => {
    if (open === isOpen()) return;
    opening = open ? {} : null;
    const inside = rail.contains(doc.activeElement);
    rail.classList.toggle('open', open);
    backdrop.hidden = !open;
    const page = main();
    if (page) page.inert = open;
    control()?.setAttribute('aria-expanded', String(open));
    if (open) {
      if (resume) {
        resume.row.focus({ preventScroll: true });
        // A wide touch screen changes from the inline rail to the drawer.
        // Apply the offset after focus has laid out the drawer's own padding.
        rail.scrollTop = resume.top;
        return;
      }
      // Of what is live and shown: a copy of the open topic in a list not drawn (the topic list the
      // outline stands in for) or kept inert while a run draws its own (outline-rail.mjs) takes no focus.
      const shown = el => typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0;
      const live = selector => [...rail.querySelectorAll(selector)].find(el => !el.closest('[inert]') && shown(el)) ?? null;
      // On the first opening after sign-in, put the recovered edit and
      // its action together in view, clear of the sticky For you header.
      const retry = live('[data-folder-session-retry]');
      if (retry) {
        retry.removeAttribute('data-folder-session-retry');
        retry.focus({ preventScroll: true });
        retry.scrollIntoView({ block: 'center', behavior: 'instant' });
        return;
      }
      const placed = place(pointer) && rail.contains(doc.activeElement) ? doc.activeElement : null;
      const here = placed ?? live('a[aria-current="page"]') ?? live('a[href], a[data-href], button:not([disabled])');
      if (!placed) here?.focus({ preventScroll: true });
      here?.scrollIntoView({ block: 'center' });
    } else if (restore || inside) control()?.focus({ preventScroll: true });
  };
  listen(doc, 'click', event => { if (event.target?.closest?.(OPENS)) set(!isOpen(), false, event.detail > 0); });
  listen(backdrop, 'click', () => set(false, true));
  listen(rail, 'click', event => {
    if (event.target.closest?.('#rail-close')) return set(false, true);
    const selecting = event.defaultPrevented && (event.metaKey || event.ctrlKey || event.shiftKey);
    if (isOpen() && !selecting && event.target.closest?.(GOES)) set(false);
  });
  listen(doc, 'keydown', event => {
    if (event.key === 'Escape' && isOpen() && !event.defaultPrevented) { event.preventDefault(); set(false, true); }
  });
  listen(phone, 'change', () => { if (!phone.matches) set(false); });
  return { open: (pointer = false) => { if (phone.matches) set(true, false, pointer); },
    close: () => set(false), isOpen,
    get opening() { return opening; },
    resume: (row, top) => { if (phone.matches && rail.contains(row)) set(true, false, false, { row, top }); } };
}
