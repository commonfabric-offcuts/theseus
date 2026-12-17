import { showDossierUndo } from './dossier-undo-notice.mjs';
import { notebookStore } from './notebook-writing.mjs';

const notices = new WeakMap();

const options = { duration: 6000 };

// Hold the latest discard for each sheet for the same six-second window as
// the toast. The regular journal stays clear until the reader presses Undo.
export function offerWikiDraftUndo(doc, binding, draft, reopen, navigation, words = 'Page draft discarded') {
  const scoped = notices.get(doc) ?? new Map();
  notices.set(doc, scoped);
  const scope = JSON.stringify(binding);
  scoped.get(scope)?.();
  let dismiss, superseded = false;
  const forget = () => {
    draft = null;
    reopen = null;
    if (scoped.get(scope) === replace) scoped.delete(scope);
  };
  const clear = () => { dismiss?.(); forget(); };
  const replace = () => {
    superseded = true;
    clear();
  };
  let status, button;
  dismiss = showDossierUndo(doc, words, async () => {
    if (!draft || button.disabled) return;
    const snapshot = draft;
    const open = reopen;
    button.disabled = true;
    let newerDraft;
    try {
      const journal = await notebookStore(binding, doc.defaultView);
      try {
        newerDraft = Boolean(await journal.get());
        // Expiry or a replacement notice may have cleared this snapshot
        // while device storage was opening.
        if (draft !== snapshot) return;
        if (!newerDraft) await journal.put(snapshot);
      } finally {
        await journal.close();
      }
    } catch {
      if (draft !== snapshot) return;
      status.textContent = 'Couldn’t restore the draft. Try Undo again.';
      status.parentElement.dataset.tone = 'trouble';
      button.disabled = false;
      return;
    }
    // A restore already written remains a success if the toast timed out
    // while the write settled. Leave any subsequent notice in place.
    const current = scoped.get(scope);
    if (superseded || (current && current !== replace)) return;
    clear();
    if (newerDraft) {
      showDossierUndo(doc, 'Couldn’t restore the draft. This sheet already has a newer draft.',
        null, undefined, undefined, { ...options, tone: 'trouble' });
      return;
    }
    const reopened = await Promise.resolve(navigation).then(open).catch(() => false);
    if (!reopened) {
      showDossierUndo(doc, 'Draft restored. Reopen the sheet to continue.',
        null, undefined, undefined, { ...options, tone: 'done' });
    }
  }, undefined, 'Undo', {
    ...options, expired: forget, afterNavigation: navigation, dismissOnUndo: false,
    onNotice: notice => {
      status = notice.querySelector('[role=status]');
      button = notice.querySelector('button');
    },
  });
  scoped.set(scope, replace);
}
