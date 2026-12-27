import { linkNode, writtenLink } from './links.mjs';
import { askNodes, inlineLinkNodes, wireCodeWords } from './message-format.mjs';
import { timeNode } from './times.mjs';
import { attachmentTitle } from './message-preview.mjs';

const waitExcerptCharacters = 280;

function element(doc, tag, className, text = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function shortAddress(url) {
  const address = [...url.replace(/^https?:\/\//iu, '')];
  return address.length > 29 ? address.slice(0, 29).join('') + '…' : address.join('');
}

function pillLink(doc, label, link, mark) {
  // A bare topic ID stays as words. Web addresses and authored route links open their own tab.
  if (link.bare) return mark(doc.createTextNode(label));
  if (!link.href) return linkNode(doc, label, link, mark);
  return mark(linkPill(doc, link.written ? label : shortAddress(label), link.href));
}

function linkPill(doc, label, href) {
  const pill = element(doc, 'a', 'for-you-link', label);
  pill.href = href;
  pill.target = '_blank';
  pill.rel = 'noopener noreferrer';
  pill.addEventListener('click', event => event.stopPropagation());
  return pill;
}

function labelPill(link) {
  const label = element(link.ownerDocument, 'span', 'for-you-link-label');
  while (link.firstChild) label.append(link.firstChild);
  link.append(label);
}

export function forYouWords(doc, text, { partial = false, partialFences = partial } = {}) {
  const content = doc.createElement('span');
  content.append(...askNodes(text, { doc, partial, partialFences, renderLink: pillLink, linkLabelRanges: true }));
  for (const link of content.querySelectorAll('.for-you-link')) labelPill(link);
  return [...content.childNodes];
}

// Only merge matching words and destinations after accounting for what
// the reader can copy. A plain caption can borrow the marked opening.
// Keep both versions when they offer different code or a different link.
export function mergeQuestionCode(heading, opening, { wire = false } = {}) {
  if (opening.querySelector('.md-fence')) return false;
  const codes = el => [...el.querySelectorAll('.md-code')].map(code => code.textContent);
  const incoming = codes(opening);
  if (!incoming.length) return true;
  const existing = codes(heading);
  if (existing.length) return JSON.stringify(existing) === JSON.stringify(incoming);
  if (heading.querySelector('.md-fence') || heading.querySelector('a')) return false;
  heading.replaceChildren(...opening.childNodes);
  if (wire) wireCodeWords(heading);
  return true;
}

export function forYouPayloadLink(doc, url) {
  const link = url && writtenLink(url);
  if (!link) return null;
  const label = link.route?.message ? 'Open dossier' : link.route?.page || link.route?.wikiPage ? 'Open page'
    : link.route?.kind === 'topic' ? 'Open topic' : shortAddress(url);
  const pill = linkPill(doc, label, link.href);
  labelPill(pill);
  return pill;
}

export function forYouSourceLinks(doc, text) {
  if (!/https?:\/\/|\]\(<?\/?\?/iu.test(text)) return [];
  const links = inlineLinkNodes(text, { doc, limit: 3, renderLink: pillLink });
  for (const link of links) labelPill(link);
  return links;
}

export function forYouRow(doc, wait, open, place = null, dossierLink = null, completeCaption = false) {
  const row = element(doc, 'div', 'agent-card-wait-row');
  const words = element(doc, place ? 'strong' : 'span', 'agent-card-wait-source');
  if (wait.kind === 'release') words.textContent = wait.text;
  else if (place) {
    // Core folds the 280-character message excerpt and slices preview text at 280.
    // A bare address at the unmarked cut has no trustworthy end.
    const partial = wait.kind === 'message' || (wait.ask_id && wait.edited_ms != null && !completeCaption) ||
      (wait.kind === 'preview' && [...wait.text].length >= waitExcerptCharacters);
    words.append(...forYouWords(doc, wait.text, { partial }));
  }
  else {
    words.append(...askNodes(wait.text, { doc, linkLabelRanges: true }));
    // The agent card opens the question. For you separates links below
    // the question and wires the assembled card after that move.
    for (const link of words.querySelectorAll('a')) link.replaceWith(...link.childNodes);
    wireCodeWords(words, { doc });
  }
  const meta = element(doc, 'span', 'agent-card-wait-meta');
  if (place) meta.append(place);
  else {
    const kind = wait.kind === 'preview' ? 'To accept' : wait.kind === 'message' ? 'Message' : 'Question';
    meta.append(element(doc, 'span', 'agent-card-wait-kind', kind));
  }
  const title = attachmentTitle(wait) || wait.dossier_title;
  if (title) meta.append(' · ', dossierLink ?? element(doc, 'span', 'agent-card-wait-dossier', title));
  if (Number.isFinite(wait.sent_ms)) meta.append(' · ', timeNode(wait.sent_ms, doc));
  if (place) row.append(meta, words);
  else {
    const button = element(doc, 'button', 'agent-card-wait-open');
    button.type = 'button';
    button.onclick = open;
    if (words.querySelector('.inline-code-copy, .fence-copy')) {
      // The Open button already covers the row. Keep Copy outside it.
      const label = element(doc, 'span', 'agent-card-wait-label');
      button.setAttribute('aria-label', words.textContent);
      button.append(meta);
      label.append(words, button);
      row.append(label);
    } else {
      button.append(words, meta);
      row.append(button);
    }
  }
  return row;
}
