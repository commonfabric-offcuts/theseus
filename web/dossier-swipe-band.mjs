import { glyph } from './glyphs.mjs';

const returning = new WeakMap();
const previewOwner = new WeakMap();

export function dossierSwipeBand(row, { icon = 'archive', label = 'Archive', direction = 1, rubber = false } = {}) {
  const item = row.parentElement, doc = row.ownerDocument;
  const band = doc.createElement('span');
  band.className = 'dossier-swipe-band';
  band.setAttribute('aria-hidden', 'true');
  if (direction < 0) band.dataset.left = '';
  if (rubber) band.dataset.rubber = '';
  else band.append(glyph(icon, doc, 16), label);
  const clear = () => {
    band.remove();
    if (previewOwner.get(row) !== clear) return;
    previewOwner.delete(row);
    delete item.dataset.swipeBand;
    row.style.removeProperty('translate');
  };
  let shift = 0;
  return {
    move(across, ready) {
      const distance = across * direction;
      const previous = returning.get(row);
      if (previous && (previous.clear === clear || row.isConnected && distance > 0)) {
        returning.delete(row);
        previous.motion.cancel();
        previous.clear();
      }
      if (!row.isConnected || distance <= 0) {
        shift = 0;
        clear();
        return;
      }
      const owner = previewOwner.get(row);
      if (owner !== clear) {
        owner?.();
        previewOwner.set(row, clear);
      }
      if (!band.isConnected) item.prepend(band);
      item.dataset.swipeBand = '';
      band.toggleAttribute('data-ready', ready);
      // Keep the far edge in view while making the band follow the gesture.
      const pull = rubber ? -24 * Math.expm1(-distance / 45)
        : distance > 200 ? 200 - 40 * Math.expm1((200 - distance) / 40) : distance;
      shift = pull * direction;
      row.style.translate = `${shift}px`;
    },
    stopPreview() { this.end(false); },
    end(accepted) {
      if (previewOwner.get(row) !== clear) {
        shift = 0;
        return;
      }
      const pending = returning.get(row);
      if (pending?.clear === clear) {
        if (!accepted) return;
        returning.delete(row);
        pending.motion.cancel();
      }
      if (!accepted && shift && row.isConnected && !doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const motion = row.animate([{ translate: `${shift}px` }, { translate: '0px' }], { duration: 160, easing: 'ease-out' });
        const returned = { motion, clear };
        returning.set(row, returned);
        motion.finished.catch(() => {}).finally(() => {
          if (returning.get(row) !== returned) return;
          returning.delete(row);
          clear();
        });
      } else clear();
      shift = 0;
    },
  };
}

// Fold the row in place while Core decides. Restore only focus that this
// fold moved, so a person can keep working elsewhere while the write runs.
export function foldDossierRow(row, focus = row.ownerDocument.activeElement, eligible = () => true) {
  const item = row.parentElement, list = item.parentElement, doc = row.ownerDocument;
  const focused = focus === row && doc.activeElement === row;
  item.hidden = true;
  if (focused) {
    const siblings = [...list.children], at = siblings.indexOf(item);
    const neighbor = [...siblings.slice(at + 1), ...siblings.slice(0, at).reverse()]
      .find(sibling => !sibling.hidden && sibling.querySelector('button') && eligible(sibling));
    const next = neighbor?.querySelector('button') ?? row.closest('dialog')?.querySelector('h2') ??
      row.closest('details')?.querySelector(':scope > summary') ?? list;
    if (next === list) list.tabIndex = -1;
    next.focus({ preventScroll: true });
  }
  const after = doc.activeElement;
  return (restoreFocus = true) => {
    item.hidden = false;
    if (restoreFocus && focused && row.isConnected && doc.activeElement === after) row.focus({ preventScroll: true });
  };
}
