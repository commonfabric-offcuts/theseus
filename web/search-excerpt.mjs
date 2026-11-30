import { formatNodes, rangeOf } from './message-format.mjs';

// Core marks code points in its bounded excerpt. Use the existing Markdown
// rendering's source ranges to find those words after removing its syntax.
export function searchExcerpt(doc, { excerpt, kind, title, match: { start, end, field } }) {
  if (!excerpt) return ['', '', ''];
  const text = [...excerpt];
  if (kind !== 'dossier' && kind !== 'trash' && kind !== 'page') {
    return [text.slice(0, start).join(''), text.slice(start, end).join(''), text.slice(end).join('')];
  }
  const host = doc.createElement('div');
  let visible = excerpt.replace(/^…#{1,6}(?=\s)/, marker => ' '.repeat(marker.length));
  if (field === 'card') {
    // The left edge may capture just the end of the known card heading
    // and its closing marks. Keep offsets and the rest of the literal text.
    const edge = /^…([^*_~\x60\r\n]+)(\*{1,3}|_{1,3}|~~|\x60+)(?=\s)/.exec(visible);
    if (edge && edge[1].length >= 6 && title.toLowerCase().endsWith(edge[1].toLowerCase())) {
      visible = '…' + edge[1] + ' '.repeat(edge[2].length) + visible.slice(edge[0].length);
    }
  }
  for (const block of formatNodes(visible, { doc, partial: true, linkLabelRanges: true })) {
    if (host.childNodes.length) host.append(' ');
    host.append(block);
  }
  const marked = rangeOf(host, text.slice(0, start).join('').length, text.slice(0, end).join('').length, { includeDelimiters: false });
  if (!marked) return [host.textContent, '', ''];

  const before = doc.createRange(), after = doc.createRange();
  before.selectNodeContents(host);
  after.selectNodeContents(host);
  before.setEnd(marked.startContainer, marked.startOffset);
  after.setStart(marked.endContainer, marked.endOffset);
  return [before, marked, after].map(range => range.toString());
}

export function omitTitle(parts, title, clippedCard = false) {
  const words = parts.join('');
  let start = words.length - words.trimStart().length;
  const hasTitle = (at, name) => words.slice(at, at + name.length).toLowerCase() === name.toLowerCase() &&
    (!words[at + name.length] || /\s/.test(words[at + name.length]));
  if (clippedCard && words[start] === '…') {
    for (let at = 1; at + 5 < title.length; at++) {
      const ending = title.slice(at);
      if (!hasTitle(start + 1, ending)) continue;
      start += 1 + ending.length;
      while (/\s/.test(words[start] ?? '')) start++;
      break;
    }
  }
  while (title && hasTitle(start, title)) {
    start += title.length;
    while (/\s/.test(words[start] ?? '')) start++;
  }
  const [before, hit, after] = parts;
  const end = before.length + hit.length;
  const titleAt = hit && start >= end ? title.toLowerCase().indexOf(hit.toLowerCase()) : -1;
  return {
    title: titleAt < 0 ? [title, '', ''] : [title.slice(0, titleAt), title.slice(titleAt, titleAt + hit.length), title.slice(titleAt + hit.length)],
    excerpt: [before.slice(start), hit.slice(Math.max(0, start - before.length)), after.slice(Math.max(0, start - end))],
  };
}
