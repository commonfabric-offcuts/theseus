import { linkNode } from './links.mjs';
import { formatNodes, markSourceDecoration, parseBlocks, sliceFormattedText, sourcePosition } from './message-format.mjs';

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
let choiceMessageSerial = 0;

const CHOICE_LINES = 12;

function choiceMessageNodes(doc, text) {
  const nodes = formatNodes(text, { doc });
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

export function drawChoiceMessage(doc, row, { body, truncated }, topicId, messageId) {
  const words = element(doc, 'div', 'cover-words cover-choice-message');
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
  const preview = () => choiceMessageNodes(doc, lines.slice(0, visible).join('\n'));
  words.append(...preview());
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
    words.replaceChildren(...(expanded ? choiceMessageNodes(doc, body) : preview()));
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
