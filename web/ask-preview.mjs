import { askNodes, inlineWordRange, inlineWords, parseBlocks, splitInlineAt, withoutInlineEmphasis } from './message-format.mjs';

const normalized = words => words.replace(/\s+/gu, ' ').trim();
const plain = source => normalized(inlineWords(source));
const word = /[\p{L}\p{N}_]/u;

function questionIndex(opening, question) {
  if (!question) return -1;
  for (let at = opening.indexOf(question); at >= 0; at = opening.indexOf(question, at + 1)) {
    const end = at + question.length;
    if (!(word.test(question[0]) && word.test(opening[at - 1] ?? '')) &&
        !(word.test(question.at(-1)) && word.test(opening[end] ?? ''))) return at;
  }
  return -1;
}

// Keep the question in the original markup, outside any line clamp. Short
// openings can stay together even if a narrow card wraps them onto more lines.
export function fillAskOpening(doc, opening, preview, nodes) {
  if (!preview.repeated || opening.classList.contains('ask-expanded')) {
    opening.append(...nodes);
    return;
  }
  opening.classList.add('ask-includes-question');
  const text = nodes.map(node => node.textContent || node.text || '').join('');
  const words = normalized(text), question = plain(preview.caption);
  const at = questionIndex(words, question);
  if (words.length <= 40 || at < 0) {
    opening.append(...nodes);
    return;
  }
  // Map the folded whitespace back to the rendered text before splitting.
  const offset = index => {
    let pos = 0;
    for (const match of text.matchAll(/\S+/gu)) {
      if (index <= pos + match[0].length) return match.index + index - pos;
      pos += match[0].length + 1;
    }
  };
  const [through, after] = splitInlineAt(doc, nodes, offset(at + question.length));
  const [before, focus] = splitInlineAt(doc, through, offset(at), { keepLinkInTail: true });
  const excerpt = parts => {
    if (!parts.length) return;
    const span = doc.createElement('span');
    span.className = 'ask-excerpt';
    span.append(...parts);
    opening.append(span);
  };
  excerpt(before);
  opening.append(...focus);
  excerpt(after);
}

// The same label needn't be the same link. When only one version marks
// code, prefer that version so the remaining question can still be copied.
function resources(doc, source) {
  const host = doc.createElement('span');
  host.append(...askNodes(source, { doc }));
  return {
    links: [...host.querySelectorAll('a')].map(node => node.href),
    code: [...host.querySelectorAll('.md-code')].map(node => node.textContent || node.text),
  };
}

const preserves = (a, b) => ['links', 'code'].every(key => b[key].every(value => a[key].includes(value)));

// Only whole prose paragraphs are candidates. A quote, table, list or
// fenced example that happens to say the same thing is still evidence.
export function askPreview(doc, context, prompt) {
  if (!context?.body?.trim()) return null;
  const { body, truncated } = context;
  if (prompt && !truncated && body.trim() === prompt.trim())
    return { caption: prompt, opening: '', repeated: false, rest: null };
  const question = plain(prompt);
  let caption = prompt, opening = '', removed = 0, rest = '';
  const blocks = parseBlocks(body, { partial: truncated });
  const first = blocks.find(block => block.kind !== 'quote');
  // A folded excerpt (notably after an edit) isn't a separate question.
  // Use the current paragraph instead of repeating a cut-down copy of it.
  if (!prompt && first?.kind !== 'paragraph')
    return { caption: body.trim(), opening: '', repeated: false, rest: null };
  let assets;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    const text = body.slice(block.start, block.end);
    const partial = truncated && block.end === body.length;
    if (question && !partial && plain(text) === question) {
      const incoming = resources(doc, text);
      assets ??= resources(doc, caption);
      if (preserves(incoming, assets) && !preserves(assets, incoming)) {
        assets = incoming;
        caption = text;
      }
      if (!preserves(assets, incoming)) continue;
    } else if (block === first) {
      opening = partial ? text.replace(/\S*$/u, '').trimEnd() + '…' : text;
    } else continue;
    rest += body.slice(removed, block.start);
    removed = block.end;
  }
  const tail = (rest + body.slice(removed)).replace(/^(?:[^\S\r\n]*\r?\n)+/, '');
  if (!prompt) {
    caption = opening;
    opening = '';
  }
  const words = plain(opening);
  const at = questionIndex(words, question);
  let repeated = at >= 0;
  if (repeated) {
    assets ??= resources(doc, caption);
    const original = resources(doc, opening);
    if (!preserves(original, assets)) {
      const markup = withoutInlineEmphasis(caption);
      // Never change the selected words, overwrite a destination, or
      // hide the only copy of a command.
      const borrow = (left, right) => {
        const from = at + left, to = at + question.length - right;
        const range = inlineWordRange(opening, from, to);
        if (!range) return null;
        const insert = value => opening.slice(0, range[0]) + value + opening.slice(range[1]);
        if (plain(insert('\uFFFC')) !== words.slice(0, from) + '\uFFFC' + words.slice(to)) return null;
        const marked = insert(markup.slice(left, markup.length - right));
        if (plain(marked) !== words) return null;
        const merged = resources(doc, marked);
        return preserves(merged, original) && preserves(merged, assets) ? marked : null;
      };
      // Emphasis can cross the question's edge ("Use *blue? Yes*").
      // Leave identical prose in place and borrow just the marked word.
      let left = 0, right = 0;
      while (left < question.length && markup[left] === question[left]) left++;
      while (right < question.length - left && markup.at(-1 - right) === question.at(-1 - right)) right++;
      const marked = borrow(0, 0) ?? ((left || right) && borrow(left, right));
      if (marked) opening = marked;
      else repeated = false;
    }
  }
  return { opening, caption, repeated, rest: tail.trim() || truncated ? { ...context, body: tail } : null };
}
