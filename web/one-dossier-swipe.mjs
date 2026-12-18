import { glyph } from './glyphs.mjs';

const SPRING = 'cubic-bezier(.2,.8,.3,1)';

// Both views choose from the same chord at the threshold (or touch lift).
// While a pull is held, the label also follows keys between input events.
export function dossierSwipeChoice(band, doc, { trash, modifiers = true, dock = true }) {
  let action = 'Dock', tracking = false;
  function words() {
    const icon = action === 'Trash' ? 'trash' : action === 'Archive' ? 'archive' : 'dossier';
    const label = action === 'Dock' ? (dock ? 'Close' : "Can't close this one") : action;
    band.replaceChildren(glyph(icon, doc, 16), label);
  }
  function modifier(meta, shifted) {
    if (!modifiers) return;
    const next = !meta ? 'Dock' : shifted && trash ? 'Trash' : 'Archive';
    if (next === action) return;
    action = next;
    if (band.isConnected) words();
  }
  const changeKey = event => modifier(event.metaKey, event.shiftKey);
  function show() {
    words();
    if (!modifiers || tracking) return;
    tracking = true;
    doc.addEventListener('keydown', changeKey, true);
    doc.addEventListener('keyup', changeKey, true);
  }
  function detach() {
    if (!tracking) return;
    tracking = false;
    doc.removeEventListener('keydown', changeKey, true);
    doc.removeEventListener('keyup', changeKey, true);
  }
  return { get action() { return action; }, modifier, show, detach };
}

export function oneDossierSwipe(section, { current, capture, putAway, desktop, prepareTrash }) {
  const doc = section.ownerDocument, view = doc.defaultView;
  const band = doc.createElement('span');
  band.className = 'one-dossier-swipe-band';
  band.setAttribute('aria-hidden', 'true');
  const choice = dossierSwipeChoice(band, doc, { trash: prepareTrash, modifiers: desktop || Boolean(prepareTrash) });
  let shift = 0, settling;

  function clear() {
    choice.detach();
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
      choice.show();
      section.before(band);
    }
    shift = distance;
    band.style.width = `${distance}px`;
    band.toggleAttribute('data-ready', ready);
    section.dataset.oneDossierSwipe = '';
    section.style.setProperty('--one-dossier-swipe-x', `${distance}px`);
  }

  function end(accepted = false) {
    if (accepted || !band.isConnected || settling) return;
    choice.detach();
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
    const { action } = choice;
    const departure = action === 'Dock' ? capture(section) : null;
    // Hand the shifted section to the flight before releasing the pull.
    try {
      const trash = action === 'Trash' ? prepareTrash() : null;
      if (action === 'Trash' && !trash) return;
      putAway({ archived: action === 'Archive', trash, departure });
    } finally { clear(); }
  };
  return Object.assign(act, { horizontal: true, threshold: 80,
    drag: { end, move, modifier: choice.modifier, stopPreview: end } });
}
