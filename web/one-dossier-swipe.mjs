import { glyph } from './glyphs.mjs';

const SPRING = 'cubic-bezier(.2,.8,.3,1)';

export function oneDossierSwipe(section, { current, capture, putAway, desktop, prepareTrash }) {
  const doc = section.ownerDocument, view = doc.defaultView;
  const band = doc.createElement('span');
  band.className = 'one-dossier-swipe-band';
  band.setAttribute('aria-hidden', 'true');
  let action = 'Dock', shift = 0, settling, tracking = false;

  function words() {
    const icon = action === 'Trash' ? 'trash' : action === 'Archive' ? 'archive' : 'dossier';
    band.replaceChildren(glyph(icon, doc, 16), action);
  }

  function modifier(meta, shifted) {
    // The Notices page shares the band but never offers Trash.
    if (!desktop && !prepareTrash) return;
    const next = !meta ? 'Dock' : shifted && prepareTrash ? 'Trash' : 'Archive';
    if (next === action) return;
    action = next;
    if (band.isConnected) words();
  }

  const changeKey = event => modifier(event.metaKey, event.shiftKey);

  function detach() {
    if (!tracking) return;
    tracking = false;
    doc.removeEventListener('keydown', changeKey, true);
    doc.removeEventListener('keyup', changeKey, true);
  }

  function clear() {
    detach();
    band.remove();
    section.style.removeProperty('--one-dossier-swipe-x');
    delete section.dataset.oneDossierSwipe;
    shift = 0;
  }

  function move(distance, ready) {
    if (!current() || distance <= 0) { clear(); return; }
    if (settling) { settling.cancel(); settling = null; clear(); }
    if (!band.isConnected) {
      const rect = section.getBoundingClientRect();
      const top = Math.max(0, rect.top);
      const bottom = Math.min(view.innerHeight, rect.bottom);
      if (bottom <= top) return;
      Object.assign(band.style, {
        left: `${rect.left}px`, top: `${top}px`, height: `${bottom - top}px`,
      });
      words();
      section.before(band);
      if (desktop || prepareTrash) {
        tracking = true;
        doc.addEventListener('keydown', changeKey, true);
        doc.addEventListener('keyup', changeKey, true);
      }
    }
    shift = distance;
    band.style.width = `${distance}px`;
    band.toggleAttribute('data-ready', ready);
    section.dataset.oneDossierSwipe = '';
    section.style.setProperty('--one-dossier-swipe-x', `${distance}px`);
  }

  function end(accepted = false) {
    if (accepted || !band.isConnected || settling) return;
    detach();
    if (!current() || view.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        typeof section.animate !== 'function') { clear(); return; }
    settling = section.animate([{ translate: `${shift}px 0` }, { translate: '0px 0' }],
      { duration: 300, easing: SPRING });
    const motion = settling;
    motion.finished.then(() => {
      if (settling === motion) { settling = null; clear(); }
    }, () => {});
  }

  const act = () => {
    if (!current()) { clear(); return; }
    const departure = action === 'Dock' ? capture(section) : null;
    clear();
    const trash = action === 'Trash' ? prepareTrash() : null;
    if (action === 'Trash' && !trash) return;
    putAway({ archived: action === 'Archive', trash, departure });
  };
  return Object.assign(act, { horizontal: true, threshold: 80,
    drag: { end, move, modifier, stopPreview: end } });
}
