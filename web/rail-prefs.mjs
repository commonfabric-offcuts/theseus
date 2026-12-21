import { showDossierUndo } from './dossier-undo-notice.mjs';
import { newPersonLook } from './new-person-appearance.mjs';

const openKey = 'theseus-prefs-open';
const defaults = {
  density: newPersonLook['theseus-rail-spacing'], oneOutcome: '', dim: '0',
  look: newPersonLook['theseus-look'], bench: '', agentColors: newPersonLook['theseus-agent-colors'],
  agentPills: '', agentCards: '', highlight: '2', type: newPersonLook['theseus-type'],
  paragraphs: 'on', pointerLight: '', lightColour: '', foldOnSwipe: '',
};

const selected = 'button[aria-pressed="true"]';

// Use each control's existing action, including the redraw for Paragraphs
// and the synced view selector for Dim. Never rewrite the saved Dim sets.
export function resetPrefs(panel) {
  const changes = [];
  for (const group of panel.querySelectorAll('.pref-row [role="group"]')) {
    const name = group.dataset.switch ?? group.parentElement.dataset.pref;
    const before = group.querySelector(selected);
    const next = [...group.querySelectorAll('button')].find(button =>
      (button.dataset.value ?? button.dataset.dimSet) === defaults[name]);
    if (before && next && before !== next) {
      changes.push({ before, next, swatch: name === 'bench' ? before.dataset.value : undefined });
    }
  }
  if (!changes.length) return null;
  for (const { next } of changes) next.click();
  return () => {
    // Restore the look before its swatch. A third swatch in Bookends and
    // Paper uses the same button, with a different colour in each.
    for (const { before, next, swatch } of changes) {
      if (!panel.contains(before) || next.getAttribute('aria-pressed') !== 'true') continue;
      // In Black the hidden third button cannot infer its old colour from
      // the look. Its normal click will save and repaint the original tint.
      if (swatch && before.parentElement.hidden) before.dataset.value = swatch;
      before.click();
    }
  };
}

// The navigation shell can replace the foot with a listener-free copy.
export function railPrefs(doc) {
  const panel = doc.querySelector('.rail-prefs');
  if (!panel) return;
  // Only an active outline can bind a Dim selector on this page.
  const dim = panel.querySelector('.rail-dim');
  if (dim && !dim.querySelector('[data-dim-set]')?.onclick) dim.remove();
  if (!panel.dataset.initialized) {
    try { panel.open = doc.defaultView.localStorage.getItem(openKey) === '1'; } catch { /* Page only. */ }
    panel.dataset.initialized = 'true';
  }
  // Native toggle is queued and can arrive after an immediate navigation.
  new doc.defaultView.MutationObserver(() => {
    if (!panel.isConnected) return;
    try { doc.defaultView.localStorage.setItem(openKey, panel.open ? '1' : '0'); } catch { /* Page only. */ }
    if (panel.open) panel.querySelector('.prefs-group')?.scrollIntoView({ block: 'nearest' });
  }).observe(panel, { attributes: true, attributeFilter: ['open'] });
  const summary = panel.querySelector('.prefs-summary');
  const describe = () => {
    const choices = ['look', 'density', 'type'].map(name =>
      panel.querySelector(`[data-pref="${name}"] ${selected}`)?.textContent);
    const words = choices.filter(Boolean).join(' · ');
    if (words !== summary.textContent) summary.textContent = words;
  };
  describe();
  new doc.defaultView.MutationObserver(describe).observe(panel, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed'],
  });
  let dismiss;
  const reset = panel.querySelector('.prefs-footer button');
  reset.onclick = () => {
    const undo = resetPrefs(panel);
    // A second press with nothing left to reset must keep the first Undo.
    if (!undo && dismiss) return;
    dismiss?.();
    dismiss = showDossierUndo(doc, undo ? 'Preferences reset' : 'Already at defaults', undo && (() => {
      undo();
      if (panel.open) reset.focus({ preventScroll: true });
    }), undefined, 'Undo', { removed: () => { dismiss = undefined; } });
  };
}
