import { busyCode } from './api.mjs';

export function folderChangeDot(doc) {
  const dot = doc.createElement('span');
  dot.className = 'ol-folder-change-dot';
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

export function folderChangeReason(answer) {
  const code = answer.error?.code;
  if (code === 'PERSON_SESSION_REQUIRED' || code === 'SESSION_REQUIRED') return 'Sign in with a passkey.';
  if (busyCode(code)) return 'Theseus is busy. Try again in a moment.';
  return answer.error?.message || 'Theseus couldn’t save this folder change.';
}

export function folderChangeFeedback(doc, act) {
  const line = doc.createElement('div');
  line.className = 'ol-folder-change-feedback';
  line.hidden = true;
  const words = doc.createElement('span');
  words.setAttribute('role', 'status');
  const button = doc.createElement('button');
  button.type = 'button';
  button.onclick = act;
  line.append(words, button);
  return {
    line, button,
    show(message, check = false) {
      button.hidden = false;
      button.textContent = check ? 'Check folder change' : 'Try again';
      line.hidden = false;
      words.textContent = message;
    },
    wait(message) {
      button.hidden = true;
      line.hidden = false;
      words.textContent = message;
    },
    hide() { line.hidden = true; },
  };
}
