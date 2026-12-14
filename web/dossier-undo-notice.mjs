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
    button.textContent = label;
    button.onclick = undo;
    notice.append(' · ', button);
  }
  return notice;
}

export function showDossierUndo(doc, words, undo, title, label = 'Undo ⌘Z', { duration = DOSSIER_UNDO_MS,
  expired = () => {}, stack, preserveFocus = false, onNotice, afterNavigation, dismissOnUndo = true } = {}) {
  if (!doc?.body) return;
  const containerIn = parent => {
    if (!stack) return parent;
    const existing = parent.querySelector(`:scope > .${stack}`);
    if (existing) return existing;
    const container = doc.createElement('div');
    container.className = stack;
    parent.append(container);
    return container;
  };
  const dismiss = () => {
    clearTimeout(timer);
    modal?.removeEventListener('close', returnToBody);
    const container = notice.parentElement;
    notice.remove();
    if (stack && container && !container.childElementCount) container.remove();
  };
  const notice = dossierUndoNotice(doc, words, undo && (() => {
    if (dismissOnUndo) dismiss();
    undo();
  }), label, title);
  if (preserveFocus) notice.querySelector('button')?.addEventListener('mousedown', event => event.preventDefault());
  const timer = setTimeout(() => { dismiss(); expired(); }, duration);
  let modal;
  const returnToBody = () => mount(null);
  const mount = nextModal => {
    if (modal === nextModal && notice.parentElement) return;
    modal?.removeEventListener('close', returnToBody);
    modal = nextModal;
    const previous = notice.parentElement;
    containerIn(modal ?? doc.body).append(notice);
    if (stack && previous && !previous.childElementCount) previous.remove();
    modal?.addEventListener('close', returnToBody, { once: true });
  };
  const currentModal = () => doc.querySelector('dialog:modal');
  mount(currentModal());
  onNotice?.(notice);
  if (afterNavigation) void afterNavigation.then(() => {
    if (notice.isConnected) mount(currentModal());
  }, () => {});
  return dismiss;
}
