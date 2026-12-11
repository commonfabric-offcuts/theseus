import { inlineNodes } from './message-format.mjs';
import { timeNode } from './times.mjs';

function element(doc, tag, className, text = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function forYouRow(doc, wait, open, place = null) {
  const row = element(doc, 'div', 'agent-card-wait-row');
  const words = element(doc, place ? 'strong' : 'span', 'agent-card-wait-source');
  if (wait.kind === 'release') words.textContent = wait.text;
  else words.append(...inlineNodes(wait.text, { doc }));
  // Only the row's open control leaves the current view.
  for (const link of words.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  words.title = words.textContent;
  const meta = element(doc, 'span', 'agent-card-wait-meta');
  if (place) meta.append(place);
  else {
    const kind = wait.kind === 'preview' ? 'To accept' : wait.kind === 'message' ? 'Message' : 'Question';
    meta.append(element(doc, 'span', 'agent-card-wait-kind', kind));
  }
  if (wait.dossier_title) meta.append(' · ', element(doc, 'span', 'agent-card-wait-dossier', wait.dossier_title));
  if (Number.isFinite(wait.sent_ms)) meta.append(' · ', timeNode(wait.sent_ms, doc));
  meta.title = meta.textContent;
  if (place) row.append(meta, words);
  else {
    const button = element(doc, 'button', 'agent-card-wait-open');
    button.type = 'button';
    button.onclick = open;
    button.append(words, meta);
    row.append(button);
  }
  return row;
}
