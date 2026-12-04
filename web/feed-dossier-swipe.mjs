import { glyph } from './glyphs.mjs';
import { CLOSE_EASE, CLOSE_SLIDE } from './fold-motion.mjs';

const spring = 'cubic-bezier(.2,.8,.3,1)';
const depart = 'cubic-bezier(.25,.7,.35,1)';
const returning = new WeakMap();

export function feedDossierSwipe(section, kept, current) {
  const doc = section.ownerDocument, view = doc.defaultView;
  const band = doc.createElement('span');
  band.className = 'dossier-swipe-band feed-dossier-swipe-band';
  band.setAttribute('aria-hidden', 'true');
  band.append(glyph(kept ? 'dossier' : 'archive', doc, 16), kept ? 'Keep' : 'Archive');

  let shift = 0, motion;
  const animate = () => typeof section.animate === 'function' && !view.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clear = () => {
    if (returning.get(section) === finish) returning.delete(section);
    motion?.cancel();
    motion = null;
    if (!band.isConnected) return;
    band.remove();
    delete section.dataset.feedDossierSwipe;
    section.style.removeProperty('--feed-swipe-x');
    shift = 0;
  };
  const finish = () => clear();
  const move = (distance, ready) => {
    if (!current()) { clear(); return; }
    const previous = returning.get(section);
    if (previous && previous !== finish) previous();
    if (distance <= 0) { clear(); return; }
    if (!band.isConnected) section.prepend(band);
    shift = distance;
    section.style.setProperty('--feed-swipe-x', `${shift}px`);
    section.dataset.feedDossierSwipe = '';
    band.toggleAttribute('data-ready', ready);
  };

  const springBack = () => {
    if (!band.isConnected || motion) return;
    if (!current() || !animate()) { clear(); return; }
    returning.set(section, finish);
    // Both edges follow the same distance, so the revealed band shrinks as
    // the folder returns and its left edge stays beside the title.
    motion = section.animate([{ '--feed-swipe-x': `${shift}px` }, { '--feed-swipe-x': '0px' }],
      { duration: 300, easing: spring, fill: 'forwards' });
    motion.finished.then(clear, () => {});
  };

  // Capture the released folder before the ordinary optimistic redraw.
  // A fixed, inert copy adds no layout height or additional message IDs.
  const release = () => {
    if (kept || !band.isConnected || !animate()) { clear(); return null; }
    const rect = section.getBoundingClientRect(), bandRect = band.getBoundingClientRect();
    const ghost = section.cloneNode(true), background = band.cloneNode(true);
    ghost.querySelector(':scope > .feed-dossier-swipe-band').remove();
    ghost.removeAttribute('data-feed-dossier-swipe');
    ghost.style.removeProperty('--feed-swipe-x');
    for (const node of [ghost, ...ghost.querySelectorAll('[id]')]) node.removeAttribute('id');
    const layer = doc.createElement('div');
    layer.className = 'feed-dossier-swipe-flight';
    layer.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
    Object.assign(background.style, { inset: 'auto', left: `${bandRect.left}px`, top: `${bandRect.top}px`,
      width: `${rect.width}px`, height: `${bandRect.height}px` });
    const distance = Math.max(0, view.innerWidth - rect.left);
    const duration = Math.min(340, Math.max(220, distance / 1.1));
    clear();

    return {
      duration,
      start(finished) {
        layer.append(background, ghost);
        doc.body.append(layer);
        const flight = ghost.animate([{ translate: '0px' }, { translate: `${distance}px` }],
          { duration, easing: depart, fill: 'forwards' });
        const fade = background.animate([{ opacity: 1 }, { opacity: 0 }],
          { duration: CLOSE_SLIDE, delay: duration, easing: CLOSE_EASE, fill: 'forwards' });
        flight.finished.then(() => ghost.remove(), () => {});
        fade.finished.then(() => { layer.remove(); finished(); }, () => {});
        return () => { layer.remove(); flight.cancel(); fade.cancel(); };
      },
    };
  };

  return { move, end: springBack, stopPreview: springBack, release };
}
