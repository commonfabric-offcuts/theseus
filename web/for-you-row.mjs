import { linkNode } from './links.mjs';
import { inlineLinkNodes, inlineNodes } from './message-format.mjs';
import { timeNode } from './times.mjs';
import { attachmentTitle } from './message-preview.mjs';

export const waitExcerptCharacters = 280;

function element(doc, tag, className, text = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function pillLink(doc, label, link, mark) {
  // A bare topic ID stays as words. Web addresses and authored route links open their own tab.
  if (link.bare) return mark(doc.createTextNode(label));
  if (!link.href) return linkNode(doc, label, link, mark);
  if (!link.written) {
    const address = [...label.replace(/^https?:\/\//iu, '')];
    label = address.length > 29 ? address.slice(0, 29).join('') + '…' : address.join('');
  }
  const pill = element(doc, 'a', 'for-you-link', label);
  pill.href = link.href;
  pill.target = '_blank';
  pill.rel = 'noopener noreferrer';
  pill.addEventListener('click', event => event.stopPropagation());
  return mark(pill);
}

function labelPill(link) {
  const label = element(link.ownerDocument, 'span', 'for-you-link-label');
  while (link.firstChild) label.append(link.firstChild);
  link.append(label);
}

export function forYouWords(doc, text, { partial = false } = {}) {
  const content = doc.createElement('span');
  content.append(...inlineNodes(text, { doc, partial, renderLink: pillLink }));
  for (const link of content.querySelectorAll('.for-you-link')) labelPill(link);
  return [...content.childNodes];
}

export function forYouQuestionLinks(doc, text) {
  if (!/https?:\/\/|\]\(<?\/?\?/iu.test(text)) return [];
  const links = inlineLinkNodes(text, { doc, limit: 3, renderLink: pillLink });
  for (const link of links) labelPill(link);
  return links;
}

export function forYouRow(doc, wait, open, place = null, dossierLink = null) {
  const row = element(doc, 'div', 'agent-card-wait-row');
  const words = element(doc, place ? 'strong' : 'span', 'agent-card-wait-source');
  if (wait.kind === 'release') words.textContent = wait.text;
  else if (place) {
    // Core folds the 280-character message excerpt and slices preview text at 280.
    // A bare address at the unmarked cut has no trustworthy end.
    const partial = wait.kind === 'message' || (wait.ask_id && wait.edited_ms != null) ||
      (wait.kind === 'preview' && [...wait.text].length >= waitExcerptCharacters);
    words.append(...forYouWords(doc, wait.text, { partial }));
  }
  else {
    words.append(...inlineNodes(wait.text, { doc }));
    // The agent card wraps its words in one button.
    for (const link of words.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  }
  if (!place) words.title = words.textContent;
  const meta = element(doc, 'span', 'agent-card-wait-meta');
  if (place) meta.append(place);
  else {
    const kind = wait.kind === 'preview' ? 'To accept' : wait.kind === 'message' ? 'Message' : 'Question';
    meta.append(element(doc, 'span', 'agent-card-wait-kind', kind));
  }
  const title = attachmentTitle(wait) || wait.dossier_title;
  if (title) meta.append(' · ', dossierLink ?? element(doc, 'span', 'agent-card-wait-dossier', title));
  if (Number.isFinite(wait.sent_ms)) meta.append(' · ', timeNode(wait.sent_ms, doc, { hoverHint: !place }));
  if (!place) meta.title = meta.textContent;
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
