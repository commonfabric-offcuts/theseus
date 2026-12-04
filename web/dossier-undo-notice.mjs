export const DOSSIER_UNDO_MS = 6500;

export function dossierUndoNotice(doc, words, undo, label = 'Undo ⌘Z') {
  const notice = doc.createElement('div');
  notice.className = 'release-toast kept-dossier-toast';
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  status.textContent = words;
  notice.append(status);
  if (undo) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = undo;
    notice.append(' · ', button);
  }
  return notice;
}

