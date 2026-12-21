import { linkNode, webLinks } from './links.mjs';
import { literalLinkNodes } from './message-format.mjs';

// Keep ordinary fact text literal and available for page-name matching. Only
// the message reader knows where a Markdown label and its destination end.
export function wikiFactParts(doc, text = '', protectNames = false) {
  if (!text.includes('](') && !/https?:\/\//i.test(text)) return [text];
  if (text.includes('[') || text.includes('`')) {
    // For the name matcher, keep rejected spellings separate from plain
    // strings. They become ordinary text again once the names are marked.
    return literalLinkNodes(text, { doc, includeLink: link => link.href && !link.bare, rejectedLink: raw => raw })
      .map(node => {
        if (typeof node === 'string') return protectNames ? doc.createTextNode(node) : node;
        return node.nodeType === 3 ? node.textContent : node;
      });
  }
  const parts = [];
  let start = 0;
  for (const link of webLinks(text)) {
    if (link.bare) continue;
    if (start < link.start) parts.push(text.slice(start, link.start));
    parts.push(linkNode(doc, text.slice(link.start, link.end), link));
    start = link.end;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

export const factLabel = parts => parts.map(part => typeof part === 'string' ? part : part.textContent).join('');

// Keep one keyboard stop for the fact, even if links split its prose into
// several pieces. Both named-page controls and anchors are siblings of it.
export function wikiFactControl(doc, opener, parts, className, label, fallback = 'View fact') {
  const actions = new Set(parts.filter(part => typeof part !== 'string'));
  if (!actions.size) return opener;
  actions.add(opener);
  const line = doc.createElement('span');
  line.className = 'wiki-fact-words ' + className;
  const first = parts.findIndex(part => typeof part === 'string' && /[\p{L}\p{N}]/u.test(part));
  opener.setAttribute('aria-label', label ?? 'View fact: ' + factLabel(parts));
  if (first < 0) {
    opener.textContent = fallback;
    line.append(...parts, ' ', opener);
  } else {
    const text = parts[first];
    opener.textContent = text.trim();
    line.append(...parts.slice(0, first), text.match(/^\s*/u)[0], opener, text.match(/\s*$/u)[0], ...parts.slice(first + 1));
  }
  return factGroup(doc, line, opener, actions);
}

// Structured records already have a title button. Their linked details use
// the same pointer boundary as a sentence.
export function factGroup(doc, line, opener, actions = new Set([opener])) {
  line.onclick = event => {
    // A page offer can remove its popup before this handler sees the click.
    // Records and answers can replace their links without replacing the group.
    if (event.composedPath().some(element => actions.has(element) || element.tagName === 'A')) return;
    if (doc.getSelection()?.isCollapsed !== false) opener.click();
  };
  return line;
}
