import { linkNode } from './links.mjs';
import { fenceCopyButton } from './fence-copy.mjs';
import { formatNodes, markSourceDecoration, parseBlocks, sliceFormattedText, sourcePosition, wireCodeWords } from './message-format.mjs';

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
let choiceMessageSerial = 0;

const CHOICE_LINES = 12;

// Index the uncut source, including quoted fences. A local display fold can
// still copy the whole block, but a partial read must never copy its cut end.
function choiceFences(body, truncated) {
  const fences = new Map();
  if (!body.includes('```') && !body.includes('~~~')) return { fences };
  const blocks = parseBlocks(body, { partial: truncated });
  function collect(blocks) {
    for (const block of blocks) {
      if (block.fenced) fences.set(block.start, block);
      if (block.blocks) collect(block.blocks);
    }
  }
  collect(blocks);
  // A draft is one top-level fence with more text inside than outside.
  const block = !truncated && fences.size === 1 && blocks.find(b => b.fenced);
  if (block && block.words.text.trim().length >
      body.slice(0, block.start).trim().length + body.slice(block.end).trim().length) {
    return { fences, draft: block.words.text };
  }
  return { fences };
}

function choiceMessageNodes(doc, text, fences) {
  const nodes = formatNodes(text, { doc, copyFences: fences && (block => fences.get(block.start)) });
  for (const node of nodes) {
    const tables = node.classList?.contains('md-table-wrap') ? [node] : node.querySelectorAll?.('.md-table-wrap') ?? [];
    for (const table of tables) for (const code of table.querySelectorAll('.md-code')) {
      const words = code.firstChild;
      if (!words?.data) continue;
      const parts = [];
      let start = 0;
      for (const match of words.data.matchAll(/[/-](?=.)/gu)) {
        const end = match.index + 1;
        parts.push(sliceFormattedText(doc, words, start, end),
          markSourceDecoration(element(doc, 'wbr'), sourcePosition(words, end, false, false)));
        start = end;
      }
      if (parts.length) code.replaceChildren(...parts, sliceFormattedText(doc, words, start, words.data.length));
    }
  }
  return nodes;
}

export function drawChoiceMessage(doc, row, { body, truncated }, topicId, messageId, { cover = false, ask = false, payloadTitle } = {}) {
  const { fences, draft } = cover || ask ? choiceFences(body, truncated) : {};
  // A matching title can stand in for prose, but has no block Copy control.
  if (payloadTitle && !truncated && !fences?.size && body.trim() === payloadTitle) return;
  const words = element(doc, 'div', 'cover-words cover-choice-message');
  const paint = text => {
    words.replaceChildren(...choiceMessageNodes(doc, text, fences));
    if (cover || ask) wireCodeWords(words, { doc });
  };
  if (cover && draft) {
    paint(body);
    const copy = fenceCopyButton(doc, draft);
    copy.classList.add('cover-copy-message');
    copy.setAttribute('aria-label', 'Copy message');
    copy.append('Copy message');
    row.append(words, copy);
    return;
  }
  const lines = body.trimEnd().split('\n');
  let visible = Math.min(CHOICE_LINES, lines.length);
  // Keep a table header with its delimiter when the fold falls between them.
  if (lines.length > visible && lines[visible].includes('|')) {
    const preview = lines.slice(0, visible + 1).join('\n');
    const boundary = preview.lastIndexOf('\n');
    if (parseBlocks(preview).some(block => block.kind === 'table' &&
        block.head.start < boundary && block.head.end === boundary)) visible -= 1;
  }
  const more = lines.length - visible;
  const preview = lines.slice(0, visible).join('\n');
  paint(preview);
  row.append(words);
  if (!more && !truncated) return;

  const extra = `${more}${truncated ? '+' : ''} more ${more === 1 && !truncated ? 'line' : 'lines'}`;
  const label = more ? `Whole message · ${extra} ›` : 'Whole message ›';
  const button = element(doc, 'button', 'cover-stands-more cover-choice-more', label);
  words.id = `cover-choice-words-${++choiceMessageSerial}`;
  button.type = 'button';
  button.setAttribute('aria-controls', words.id);
  button.setAttribute('aria-expanded', 'false');
  let expanded = false;
  button.onclick = event => {
    event.stopPropagation();
    expanded = !expanded;
    paint(expanded ? body : preview);
    if (expanded && truncated) {
      words.append(linkNode(doc, 'Open the whole message', {
        route: { kind: 'topic', id: topicId, message: messageId }, written: true,
      }));
    }
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? 'Show less ‹' : label;
  };
  button.onkeydown = event => event.stopPropagation();
  row.append(button);
}
