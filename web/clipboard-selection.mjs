// Shared by the native Copy event and the menu's rich clipboard writer.
import { clipboardList } from './message-format.mjs';

export function pasteHTML(rendered) {
  for (const link of rendered.querySelectorAll('a[href]')) link.setAttribute('href', link.href);
  const doc = rendered.ownerDocument;
  const walker = doc?.createTreeWalker?.(rendered, 4), breaks = [];
  for (let node; walker && (node = walker.nextNode());) {
    if (node.data.includes('\n') && !node.parentElement.closest('pre')) breaks.push(node);
  }
  for (const node of breaks) {
    const lines = node.data.split(/\r?\n/);
    node.replaceWith(...lines.flatMap((line, index) => index ? [doc.createElement('br'), line] : [line]));
  }
  return rendered.innerHTML;
}

const elementOf = node => node.nodeType === 1 ? node : node.parentElement;
const listMarker = row => row?.querySelector(':scope > .md-marker')?.textContent ?? '';

export function selectionHTML(range, host, doc, plain) {
  const startRow = elementOf(range.startContainer)?.closest('.md-item');
  const endRow = elementOf(range.endContainer)?.closest('.md-item');
  let fragment = range.cloneContents();
  // cloneContents omits ancestors shared by both endpoints. They can carry
  // the only formatting, such as the code block or a single list row.
  for (let node = elementOf(range.commonAncestorContainer); node && node !== host; node = node.parentElement) {
    const parent = node.cloneNode(false);
    parent.append(fragment);
    fragment = parent;
  }
  const root = doc.createElement('div');
  root.append(fragment);
  // Restore the complete label in the detached copy only. cloneContents
  // can include an empty edge when the selection ends just before a link.
  for (const label of root.querySelectorAll('[data-source-label]')) {
    if (!label.textContent) { label.remove(); continue; }
    label.textContent = label.dataset.sourceLabel;
    // A feed anchor navigates with a local query. A copied web link can
    // name another origin of this same instance, as written by the author.
    if (label.matches('a:not([data-bare-id])')) label.href = label.title;
    if (label.dataset.confirmedHref) {
      const link = doc.createElement('a');
      link.href = label.dataset.confirmedHref;
      link.textContent = label.textContent;
      label.replaceWith(link);
    }
  }
  const clippedRows = root.querySelectorAll('.md-item');
  const firstRow = startRow && clippedRows[0];
  const lastRow = endRow && clippedRows[clippedRows.length - 1];
  for (const control of root.querySelectorAll('button, input, iframe, img, .message-attachments, .fence-copy-unavailable, .source-end-line')) control.remove();
  for (const wrapper of root.querySelectorAll('.md-fence, .md-table-wrap')) wrapper.replaceWith(...wrapper.childNodes);

  // A Reader passage is a row, even when several rows belong to one list.
  let list, continues = false;
  for (const passage of root.querySelectorAll('.md-list-passage')) {
    if (continues && list.nextSibling === passage) {
      list.append(...passage.childNodes);
      passage.remove();
    } else list = passage;
    continues = passage.matches('.md-list-more');
  }
  const blocks = [...root.querySelectorAll('.md-list, .md-pre, .md-p, .md-heading, .md-quote, .md-rule')].reverse();
  for (const block of blocks) {
    if (block.matches('.md-list')) {
      const rows = [...block.querySelectorAll(':scope > .md-item')].flatMap(row => {
        const words = row.querySelector(':scope > .md-item-words');
        const original = row === firstRow ? startRow : row === lastRow ? endRow : row;
        const glyph = listMarker(original), selectedGlyph = listMarker(row);
        // A clipped edge can contain an empty text node at a caret boundary.
        if (!words?.textContent && !(selectedGlyph && selectedGlyph === glyph)) return [];
        const marker = original.dataset.mdNumber ?? glyph;
        return [{ marker, depth: Number(row.style.getPropertyValue('--md-depth')) || 0,
          task: /^[☐☑]$/.test(glyph) ? glyph : null, contents: [...(words?.childNodes ?? [])] }];
      });
      block.replaceWith(clipboardList(rows, doc));
      continue;
    }
    const heading = /\bmd-h([1-6])\b/.exec(block.className);
    const tag = heading ? `h${heading[1]}` : block.matches('.md-quote') ? 'blockquote'
      : block.matches('.md-rule') ? 'hr' : block.matches('.md-pre') ? 'pre' : 'p';
    const replacement = doc.createElement(tag);
    if (tag === 'pre') {
      const code = doc.createElement('code');
      code.append(block.textContent);
      replacement.append(code);
    } else if (tag !== 'hr') replacement.append(...block.childNodes);
    block.replaceWith(replacement);
  }
  if (!root.textContent) root.textContent = plain;
  for (const node of root.querySelectorAll('*')) {
    for (const { name } of [...node.attributes]) {
      if (!['href', 'start', 'value', 'colspan', 'rowspan'].includes(name)) node.removeAttribute(name);
    }
  }
  return pasteHTML(root);
}
