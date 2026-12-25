import { askNodes, inlineWordRange, inlineWords, markSourceDecoration, parseBlocks, sourcePosition, withoutInlineEmphasis } from './message-format.mjs';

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

// Keep code and link labels atomic. Flatten only to find word boundaries,
// so a word that crosses an emphasis boundary isn't mistaken for two.
function boundaries(element) {
  const runs = [];
  let text = '';
  function visit(node) {
    // A generated dossier link can wrap an entire run of prose. Only
    // authored links and code must stay whole when fitting the opening.
    if (node.nodeType === 3 || node.matches('a:not(.wh-ask),code')) {
      runs.push({ node, start: text.length });
      text += node.nodeType === 3 ? node.data : '\uFFFC';
    } else for (const child of node.childNodes) visit(child);
  }
  visit(element);
  const ends = [];
  let index = 0;
  for (const match of text.matchAll(/\S(?=\s)/gu)) {
    while (runs[index + 1]?.start <= match.index) index++;
    const { node, start } = runs[index];
    ends.push({ node, offset: match.index + match[0].length - start });
  }
  return ends;
}

// Detach the overflow reversibly. Reusing the actual nodes preserves the
// Markdown source maps, link targets, focus keys and wired Copy buttons.
function shorten(element, end) {
  const restore = [];
  let node = end.node;
  const at = sourcePosition(node, end.offset, true, false);
  if (node.nodeType === 3) {
    const original = node.data;
    node.data = original.slice(0, end.offset);
    restore.push(() => { end.node.data = original; });
  }
  if (node.nextSibling?.classList?.contains('linked-code-controls')) node = node.nextSibling;
  do {
    const parent = node.parentNode;
    const tail = [];
    while (parent.lastChild !== node) tail.push(parent.removeChild(parent.lastChild));
    if (tail.length) restore.push(() => parent.append(...tail.reverse()));
    node = parent;
  } while (node !== element);
  const ellipsis = markSourceDecoration(element.ownerDocument.createTextNode('…'), at ?? 0);
  element.append(ellipsis);
  return () => { ellipsis.remove(); for (const undo of restore) undo(); };
}

// CSS line-clamp can cut anywhere inside a word. Measure in the actual
// card after layout, then refit on width or font changes, including phones.
export function fitAskOpening(element, repeatedPrompt = null, afterFit = null) {
  if (repeatedPrompt) repeatedPrompt.hidden = true;
  const view = element.ownerDocument?.defaultView;
  if (!view?.ResizeObserver || element.querySelector('.md-fence')) return;
  let undo, last;
  const fit = () => {
    if (!element.isConnected) {
      observer.disconnect();
      return;
    }
    if (!element.clientWidth) return;
    const style = view.getComputedStyle(element);
    const key = [element.clientWidth, style.font, style.lineHeight].join('|');
    if (last === key) return;
    last = key;
    undo?.();
    undo = null;
    const lineHeight = parseFloat(style.lineHeight);
    const fits = () => !Number.isFinite(lineHeight) || element.scrollHeight <= lineHeight * 3 + 1;
    if (!fits()) {
      const ends = boundaries(element);
      // An indivisible first link or command can itself exceed three lines.
      // Keep it whole, and add an ellipsis only if there is a tail to drop.
      let low = 0, high = ends.length;
      while (high - low > 1) {
        const mid = (low + high) >> 1;
        const restore = shorten(element, ends[mid]);
        if (fits()) low = mid;
        else high = mid;
        restore();
      }
      if (ends.length) undo = shorten(element, ends[low]);
    }
    if (repeatedPrompt) repeatedPrompt.hidden = !undo ||
      questionIndex(normalized(element.textContent.slice(0, -1)), normalized(repeatedPrompt.textContent)) >= 0;
    afterFit?.();
  };
  // Changing the observed box during delivery produces a resize loop in WebKit.
  const observer = new view.ResizeObserver(() => view.requestAnimationFrame(fit));
  observer.observe(element);
  if (element.ownerDocument.fonts?.status === 'loading')
    element.ownerDocument.fonts.ready.then(() => { last = null; fit(); });
}
