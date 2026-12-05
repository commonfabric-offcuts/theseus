import { inlineNodes, markSourceDecoration } from './message-format.mjs';
import { timeNode } from './times.mjs';

function decisionControl(doc, row, part, makeRule) {
  if (!makeRule || part.end <= part.start) return;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'cover-settled-rule';
  button.textContent = 'Make it a rule';
  markSourceDecoration(button, part.end);
  for (const child of button.childNodes) markSourceDecoration(child, part.end);
  button.onclick = event => {
    event.stopPropagation();
    makeRule(button, part.start, part.end);
  };
  button.onkeydown = event => event.stopPropagation();
  row.append(button);
}

export function settledParagraphParts(block) {
  if (block.kind !== 'paragraph') return null;
  const { words } = block;
  const checks = [...words.text.matchAll(/^([ \t]*✓\uFE0F?[ \t]+)(\S[^\n]*)/gm)];
  if (!checks.length) return null;
  const parts = [];
  let start = 0;
  for (const match of checks) {
    const from = match.index;
    if (from > start) {
      const plain = words.slice(start, from).trim();
      parts.push({ words: plain, start: plain.pos(0), end: plain.end() });
    }
    const to = from + match[0].trimEnd().length;
    parts.push({ words: words.slice(from + match[1].length, to), start: words.pos(from), end: words.at(to) });
    start = from + match[0].length + 1;
  }
  if (start < words.text.length) {
    const plain = words.slice(start).trim();
    parts.push({ words: plain, start: plain.pos(0), end: plain.end() });
  }
  return parts;
}

export function drawSettledEntries(doc, body, nodes, blocks, evidence, makeRule) {
  const credit = doc.createElement('div');
  credit.className = 'cover-settled-credit';
  markSourceDecoration(credit);
  body.append(credit);
  for (const [index, node] of nodes.entries()) {
    if (evidence.has(index)) continue;
    const block = blocks[index];
    if (block?.kind === 'paragraph' && node.classList.contains('md-p')) {
      const parts = settledParagraphParts(block);
      for (const part of parts ?? [block]) {
        const row = doc.createElement('div');
        row.className = 'cover-settled-paragraph';
        if (parts) {
          const content = doc.createElement('span');
          content.className = 'md-block md-p';
          content.append(...inlineNodes(part.words, { doc }));
          row.append(content);
        } else row.append(node);
        decisionControl(doc, row, part, makeRule);
        body.append(row);
      }
      continue;
    }
    if (block?.kind === 'list' && !block.ordered && node.classList.contains('md-list')) {
      for (const [rowIndex, item] of block.items.entries()) {
        if (item.depth || item.task) continue;
        const row = node.children[rowIndex];
        if (!row?.classList.contains('md-item')) continue;
        row.classList.add('cover-settled-item');
        decisionControl(doc, row, item, makeRule);
      }
    }
    body.append(node);
  }
}

const shownCredit = new WeakMap();
export function refreshSettledCredit(doc, sheet, cover, context) {
  const credit = sheet.querySelector('.cover-settled-credit');
  if (!credit) return;
  if (!cover.by || !Number.isSafeInteger(cover.at_ms)) {
    if (shownCredit.delete(credit)) credit.replaceChildren();
    return;
  }
  const name = context.nameOf(cover.by);
  const stamp = JSON.stringify([name, cover.at_ms]);
  if (shownCredit.get(credit) === stamp) return;
  shownCredit.set(credit, stamp);
  const label = doc.createTextNode(`Cover updated by ${name} · `);
  const time = timeNode(cover.at_ms, doc);
  markSourceDecoration(label);
  markSourceDecoration(time);
  for (const child of time.childNodes) markSourceDecoration(child);
  credit.replaceChildren(label, time);
}
