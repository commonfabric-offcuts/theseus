export const DOSSIER_UNDO_MS = 6500;

const titleCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function dossierNoticeWords(status, words, dossierTitle) {
  status.textContent = words;
  if (dossierTitle === undefined) return;
  status.className = 'dossier-notice-line';
  status.setAttribute('aria-label', words);

  const quoted = `“${dossierTitle}”`;
  const start = dossierTitle ? words.indexOf(quoted) : -1;
  if (start < 0) return;

  const characters = Array.from(titleCharacters.segment(dossierTitle), part => part.segment);
  const title = status.ownerDocument.createElement('span');
  title.className = 'dossier-notice-title';
  title.textContent = characters.length > 40 ? characters.slice(0, 39).join('').trimEnd() + '…' : dossierTitle;
  status.classList.add('dossier-notice-with-title');
  status.replaceChildren(words.slice(0, start + 1), title, words.slice(start + quoted.length - 1));
}

export function dossierUndoNotice(doc, words, undo, label = 'Undo ⌘Z', dossierTitle) {
  const notice = doc.createElement('div');
  notice.className = 'release-toast kept-dossier-toast';
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  dossierNoticeWords(status, words, dossierTitle);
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

