import { dossierSwipeChoice } from './one-dossier-swipe.mjs';
import { CLOSE_EASE } from './fold-motion.mjs';

const spring = 'cubic-bezier(.2,.8,.3,1)';
const depart = 'cubic-bezier(.25,.7,.35,1)';
const returning = new WeakMap();
const fadeBand = band => band.animate([{ opacity: 1 }, { opacity: 0 }],
  { duration: 100, easing: CLOSE_EASE, fill: 'forwards' });

export function feedDossierSwipe(section, starred, current, options = {}) {
  const doc = section.ownerDocument, view = doc.defaultView;
  const band = doc.createElement('span');
  band.className = 'one-dossier-swipe-band feed-dossier-swipe-band';
  band.setAttribute('aria-hidden', 'true');
  const choice = dossierSwipeChoice(band, doc, options);

  let shift = 0, motion, fading;
  const animate = () => typeof section.animate === 'function' && !view.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clear = () => {
    choice.detach();
    if (returning.get(section) === finish) returning.delete(section);
    motion?.cancel();
    fading?.cancel();
    motion = fading = null;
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
    if (!band.isConnected) {
      const unframed = section.dataset.unframed === 'true';
      const tab = section.querySelector(unframed ? ':scope > [data-id]' : '.stack-head-card > .stack-head');
      if (!tab) return;
      const rect = section.getBoundingClientRect(), tabRect = tab.getBoundingClientRect();
      const top = unframed ? Math.max(0, tabRect.top) : tabRect.top;
      const bottom = unframed ? Math.min(view.innerHeight, tabRect.bottom) : tabRect.bottom;
      Object.assign(band.style, {
        left: `${tabRect.left - rect.left}px`, top: `${top - rect.top}px`,
        height: `${bottom - top}px`,
      });
      choice.show();
      section.prepend(band);
    }
    shift = distance;
    band.style.width = `${distance}px`;
    section.style.setProperty('--feed-swipe-x', `${shift}px`);
    section.dataset.feedDossierSwipe = '';
    band.toggleAttribute('data-ready', ready);
  };

  const springBack = (accepted = false) => {
    choice.detach();
    if (!band.isConnected || motion || accepted) return;
    if (!current() || !animate()) { clear(); return; }
    returning.set(section, finish);
    // The tab slides back over the stationary well.
    motion = section.animate([{ '--feed-swipe-x': `${shift}px` }, { '--feed-swipe-x': '0px' }],
      { duration: 300, easing: spring, fill: 'forwards' });
    fading = fadeBand(band);
    motion.finished.then(clear, () => {});
  };

  // Keep the well at the point it was exposed. The outgoing copy can
  // travel to the rail or slide away while the well fades in place.
  const release = (arrival = null) => {
    if (!band.isConnected || !animate()) { clear(); return null; }
    const kept = choice.action === 'Dock' || starred;
    const background = band.cloneNode(true), bandRect = band.getBoundingClientRect();
    const ghost = arrival?.ghost ?? (kept ? null : section.cloneNode(true));
    ghost?.querySelector(':scope > .feed-dossier-swipe-band')?.remove();
    const tabShift = `${shift}px`;
    if (arrival) arrival.tabShift = tabShift;
    const layer = doc.createElement('div');
    layer.className = 'feed-dossier-swipe-release';
    layer.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(background.style, { left: `${bandRect.left}px`, top: `${bandRect.top}px`,
      width: `${bandRect.width}px`, height: `${bandRect.height}px` });
    if (ghost && !arrival) for (const node of [ghost, ...ghost.querySelectorAll('[id]')]) node.removeAttribute('id');
    const rect = arrival?.rect ?? section.getBoundingClientRect();
    const distance = Math.max(0, view.innerWidth - rect.left);
    const duration = Math.min(340, Math.max(220, (distance - shift) / 1.1));
    clear();

    return {
      duration: !kept && !arrival ? duration : 0,
      start(finished, landed) {
        const slides = !kept && !landed;
        layer.append(background);
        if (slides) {
          layer.classList.add('feed-dossier-swipe-flight');
          Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
          layer.append(ghost);
        }
        doc.body.append(layer);
        const fade = fadeBand(background);
        const flight = slides ? ghost.animate([
          { translate: '0px', '--feed-swipe-x': tabShift },
          { translate: `${distance}px`, '--feed-swipe-x': '0px' },
        ], { duration, easing: depart, fill: 'forwards' }) : null;
        fade.finished.then(() => background.remove(), () => {});
        (flight ?? fade).finished.then(() => { layer.remove(); finished(); }, () => {});
        return () => { layer.remove(); flight?.cancel(); fade.cancel(); };
      },
    };
  };

  return { move, end: springBack, stopPreview: springBack, release, clear,
    modifier: choice.modifier, get action() { return choice.action; } };
}
