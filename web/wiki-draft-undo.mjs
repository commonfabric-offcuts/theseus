import { showDossierUndo } from './dossier-undo-notice.mjs';
import { notebookStore } from './notebook-writing.mjs';

const notices = new WeakMap();

const options = { duration: 6000, stack: 'wiki-undo-tray' };

// Hold the latest discard for each sheet for the same six-second window as
// the toast. The regular journal stays clear until the reader presses Undo.
export function offerWikiDraftUndo(doc, binding, draft, reopen, navigation, words = 'Page draft discarded') {
  const scoped = notices.get(doc) ?? new Map();
  notices.set(doc, scoped);
  const scope = JSON.stringify(binding);
  scoped.get(scope)?.();
  let dismiss;
  const forget = () => {
    draft = null;
    reopen = null;
    if (scoped.get(scope) === clear) scoped.delete(scope);
  };
  const clear = () => { dismiss?.(); forget(); };
  dismiss = showDossierUndo(doc, words, async () => {
    const snapshot = draft;
    const open = reopen;
    forget();
    if (!snapshot) return;
    try {
      const journal = await notebookStore(binding, doc.defaultView);
      try {
        if (await journal.get()) throw Error('This sheet already has a newer draft.');
        await journal.put(snapshot);
      } finally {
        await journal.close();
      }
    } catch (error) {
      showDossierUndo(doc, 'Couldn’t restore the draft. ' + error.message, null, undefined, undefined, options);
      return;
    }
    const reopened = await Promise.resolve(navigation).then(open).catch(() => false);
    if (!reopened) {
      showDossierUndo(doc, 'Draft restored. Reopen the sheet to continue.', null, undefined, undefined, options);
    }
  }, undefined, 'Undo', { ...options, expired: forget, afterNavigation: navigation });
  scoped.set(scope, clear);
}
