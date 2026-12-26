import { onLayout, swipeLanding } from './after-paint.mjs';

// The New line (unanswered.mjs) can be scrolled to the top of the window, its unread messages wholly above it,
// however little of the page follows it. Since item 465 the topic's Team is in the header, not after the messages,
// and on a short window the page ended with the oldest unread message still showing above the line. The room is
// the page's own: main's ::after (aim.css) is as tall as --line-room. It sits after everything in main, so nothing
// in the feed moves, and in the page's flow, so the rails reach the page's end as they do without it.
//
// While a line shows, the room is what the window lacks below the line's top. Once no line needs it (none in the
// feed, or one faded once nothing holds it, .new-line-read, which keeps its place but is not seen) or the line needs
// less (it moved up, under a newer message), the room keeps what the view reaches past the page's content and no
// more, so the page does not get shorter under the person's view and nothing they are reading moves. As they scroll
// up, the room goes with what the view no longer reaches, and as the view never reaches past the page's end it never
// grows back: a person who has read everything is left no blank window after the Notebook once they scroll away.
// What the view reaches is taken in whole pixels up, so the page never ends short of the view and pulls it back a
// pixel at a time, and it only ever lessens the room already kept, never adds to it: at the page's end the content
// ends a fraction above the view, and a room that took the whole pixel up as more would make the page a pixel
// longer, so the next push down went a pixel further and the room grew again, without end. At the top of the page
// the window holds the view whatever the page's length, so none is kept.
//
// It is measured again as soon as the line comes, goes, moves, fades or shows again (the list's children change,
// or a line's class does, heard before the next frame is drawn), when the page scrolls while it keeps more room than
// the line needs, and when the window or anything in main changes size. A change of size asks for one measure at
// the next frame, so the room it sets, which changes main's size, is heard as a change of its own rather than inside
// the observer that heard the first. A document with no such observers (a unit test's) gets no room.
export function keepLineRoom(main, list) {
  const doc = main?.ownerDocument, win = doc?.defaultView;
  if (!win?.requestAnimationFrame || !win.MutationObserver || !win.ResizeObserver) return;
  let cancel = null, needed = 0, waiting = null;
  const kept = () => parseFloat(main.style.getPropertyValue('--line-room')) || 0;
  const read = () => {
    cancel = null;
    const landing = swipeLanding(win);
    if (landing) {
      waiting ??= landing.then(() => { waiting = null; fit(); });
      return;
    }
    const line = list.querySelector(':scope > .new-line');
    if (!line && !kept()) { needed = 0; return; }
    const shows = line?.getClientRects().length && !line.classList.contains('new-line-read') && win.getComputedStyle(line).visibility !== 'hidden';
    const end = contentEnd(main, win);
    needed = shows ? Math.max(0, Math.ceil(line.getBoundingClientRect().top + win.innerHeight - end)) : 0;
    const room = Math.max(needed, win.scrollY > 0 ? Math.min(kept(), Math.ceil(win.innerHeight - end)) : 0);
    if (room !== kept()) return () => main.style.setProperty('--line-room', `${room}px`);
  };
  const measure = () => { cancel ??= onLayout(win, read); };
  // Preserve the immediate correction when the person scrolls or resizes.
  const fit = () => { cancel?.(); read()?.(); };
  new win.MutationObserver(records => { if (records.some(record => record.type === 'childList' ? record.target === list : record.target.classList?.contains('new-line'))) measure(); })
    .observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  new win.ResizeObserver(measure).observe(main);
  win.addEventListener('resize', fit);
  win.addEventListener('scroll', () => { if (kept() > needed) fit(); }, { passive: true });
  measure();
}

// Where main's own content ends, in the window's coordinates, with its padding below and without the room: the
// end of the last box in its flow (a sheet up over the page has left it), whatever main is stretched to.
function contentEnd(main, win) {
  let end = main.getBoundingClientRect().top + parseFloat(win.getComputedStyle(main).paddingTop);
  for (const child of main.children) {
    const style = win.getComputedStyle(child);
    if (!child.getClientRects().length || ['absolute', 'fixed'].includes(style.position) || child.matches('dialog[open]')) continue;
    end = Math.max(end, child.getBoundingClientRect().bottom + parseFloat(style.marginBottom));
  }
  return end + parseFloat(win.getComputedStyle(main).paddingBottom);
}
