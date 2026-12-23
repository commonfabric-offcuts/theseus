import { activeToastScope, mountToast } from './toast-tray.mjs';

export const DOSSIER_UNDO_MS = 6500;

const titleCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function shortNoticeTitle(title) {
  const characters = Array.from(titleCharacters.segment(title), part => part.segment);
  return characters.length > 40 ? characters.slice(0, 39).join('').trimEnd() + '…' : title;
}

export function dossierNoticeWords(status, words, dossierTitle) {
  status.textContent = words;
  if (dossierTitle === undefined) return;
  status.className = 'dossier-notice-line';
  status.setAttribute('aria-label', words);

  const quoted = `“${dossierTitle}”`;
  const start = dossierTitle ? words.indexOf(quoted) : -1;
  if (start < 0) return;

  const title = status.ownerDocument.createElement('span');
  title.className = 'dossier-notice-title';
  title.textContent = shortNoticeTitle(dossierTitle);
  status.classList.add('dossier-notice-with-title');
  status.replaceChildren(words.slice(0, start + 1), title, words.slice(start + quoted.length - 1));
}

export function dossierUndoNotice(doc, words, undo, label = 'Undo ⌘Z', dossierTitle) {
  const notice = doc.createElement('div');
  notice.className = 'release-toast kept-dossier-toast';
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  dossierNoticeWords(status, words, dossierTitle ?? (undo && label === 'Undo ⌘Z' ? '' : undefined));
  notice.append(status);
  if (undo) {
    const button = doc.createElement('button');
    button.type = 'button';
    const shortcut = label.endsWith(' ⌘Z');
    button.textContent = shortcut ? label.slice(0, -3) : label;
    if (shortcut) {
      const key = doc.createElement('kbd');
      key.textContent = '⌘Z';
      key.setAttribute('aria-hidden', 'true');
      button.setAttribute('aria-keyshortcuts', 'Meta+Z');
      button.append(' ', key);
    }
    button.onclick = undo;
    notice.append(button);
  }
  return notice;
}

export const wrapRailArchive = notice => notice.classList.add('rail-archive-notice');

export function showDossierUndo(doc, words, undo, title, label = 'Undo ⌘Z', { duration = DOSSIER_UNDO_MS,
  expired, removed, preserveFocus = false, onNotice, whenShown, afterNavigation, dismissOnUndo = true,
  tone = undo && label !== 'Open' ? 'done' : 'note' } = {}) {
  if (!doc?.body) return;
  let toast;
  const pressUndo = () => {
    if (dismissOnUndo) {
      toast.dismiss();
      return undo();
    }
    toast.pause();
    return Promise.resolve().then(undo).finally(() => toast.resume());
  };
  const notice = dossierUndoNotice(doc, words, undo && pressUndo, label, title);
  if (preserveFocus) notice.querySelector('button')?.addEventListener('mousedown', event => event.preventDefault());
  toast = mountToast(doc, notice, { duration, expire: expired, removed, whenShown: () => whenShown?.(notice), tone, undo: Boolean(undo && label.endsWith('Undo')) ||
    Boolean(undo && label === 'Undo ⌘Z') });
  onNotice?.(notice);
  if (afterNavigation) void afterNavigation.then(() => toast.move(activeToastScope(doc)), () => {});
  return toast.dismiss;
}
