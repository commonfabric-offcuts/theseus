// A message shown by one line in the feed (item 447; docs/reply-stacks.md,
// "Folded messages" and "The head"): a folded message's row, and a dossier's
// short name until someone types one. The line is the author's own words, read
// as the card reads the message (message-format.mjs): the first line of the
// first block that is not a quote, without the marks that begin it (a list's
// dash or number, a task's box, a heading's #s) or inline markup. Written
// links contribute their label, and bare addresses keep their words. A message
// that is only quotes shows its first quoted line inside quote marks, so it
// reads as a quote and not as the author's words; one with only attachments
// says what is attached. Nothing is cut at a colon or a full stop: the page's
// ellipsis shortens a line too long for its row. A line over 200 characters,
// as long as a stack's name may be, ends at a word with "…".
// Pipeline titles keep their own rule (pipeline-words.mjs, firstLine).
import { inlineWords, inlineWordsAndLinks, parseBlocks } from './message-format.mjs';
import { replyBasisPresentation, replyWords } from './reply-basis.mjs';
import { isPictureAttachment } from './api.mjs';
import { webLinks } from './links.mjs';
import { pictureTime } from './times.mjs';

const LIMIT = 200;
const compact = line => line.replace(/\s+/g, ' ').trim();

// Shift the link bounds when shortening whitespace, without reading the
// result as new links. A link crossing a line break is only partly visible.
function compactLinks(line, start, links) {
  const end = start + line.length;
  const visible = links.filter(link => link.start >= start && link.end <= end);
  if (!visible.length) return [];
  const offsets = new Uint32Array(line.length + 1);
  let length = 0, space = false;
  for (let i = 0; i < line.length; i++) {
    if (/\s/.test(line[i])) {
      space = length > 0;
    } else {
      if (space) length++;
      offsets[i] = length++;
      space = false;
    }
    offsets[i + 1] = length;
  }
  const compacted = [];
  for (const link of visible) {
    let from = link.start - start, to = link.end - start;
    while (from < to && /\s/.test(line[from])) from++;
    while (to > from && /\s/.test(line[to - 1])) to--;
    if (from < to) compacted.push({ ...link, start: offsets[from], end: offsets[to] });
  }
  return compacted;
}

function lineOf(words, cut, withLinks, literal = false) {
  // A label, code span or emphasis can close after the first line. The
  // inline parser keeps line breaks, so the original line still locates the cut.
  const plain = withLinks && !literal ? inlineWordsAndLinks(words) :
    { text: literal ? words.text : inlineWords(words), links: [] };
  const lines = plain.text.split('\n');
  const raw = words.text.split('\n');
  let start = 0, plainStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], text = compact(line);
    if (text) return { text, partial: words.at(start + raw[i].trimEnd().length) === cut,
      links: compactLinks(line, plainStart, plain.links) };
    start += raw[i].length + 1;
    plainStart += line.length + 1;
  }
  return null;
}

// A block's first line of words, skipping empty items or table headings.
function blockLine(block, cut, withLinks) {
  if (block.kind === 'list') {
    for (const item of block.items) {
      const line = lineOf(item.words, cut, withLinks);
      if (line) return line;
    }
    return null;
  }
  if (block.kind === 'table') {
    const row = block.head.cells.some(cell => cell.text) ? block.head :
      block.rows.find(line => line.cells.some(cell => cell.text));
    if (!row) return null;
    let text = '';
    const links = [];
    for (const cell of row.cells) {
      const line = lineOf(cell, -1, withLinks);
      if (!line) continue;
      if (text) text += ' | ';
      const start = text.length;
      for (const link of line.links) links.push({ ...link, start: start + link.start, end: start + link.end });
      text += line.text;
    }
    return text ? { text, partial: false, links } : null;
  }
  return block.words ? lineOf(block.words, cut, withLinks, block.kind === 'code') : null;
}

// The first line of the author's own words in blocks, else that of the first quote.
function wordsOf(blocks, cut, withLinks) {
  let quote = null;
  for (const block of blocks) {
    if (block.kind === 'quote') { quote ??= block; continue; }
    const line = blockLine(block, cut, withLinks);
    if (line) return line;
  }
  if (!quote) return null;
  const inner = quote.blocks ? wordsOf(quote.blocks, cut, withLinks) : lineOf(quote.words, cut, withLinks);
  return inner && { ...inner, quoted: true };
}

// A long line ends at a word near LIMIT, with "…", and is never longer than LIMIT.
function bounded(line) {
  if (line.length <= LIMIT) return line;
  const cut = line.slice(0, LIMIT - 1), space = cut.lastIndexOf(' ');
  return `${(space > LIMIT * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function previewLine(item, withLinks = false) {
  const original = item?.body ?? '', basis = item?.reply_basis;
  const agentReply = item?.author_kind === 'agent' && Boolean(item?.reply_to);
  const projected = item?.preview === true ? item.reply_words_preview : null;
  const replyBody = agentReply && (basis || replyBasisPresentation(original, { agentReply }))
    ? replyWords(original, basis, agentReply) : original;
  const body = projected ? replyBody + projected.tail : replyBody;
  const partial = projected?.partial ?? (item?.preview === true);
  return wordsOf(parseBlocks(body, { partial }), partial ? body.trimEnd().length : -1, withLinks) ?? {};
}

function previewText(item, { text, quoted }) {
  if (text) return bounded(quoted ? `“${text}”` : text);
  const attached = (item?.attachments ?? []).map(attachment => attachment?.name || 'a file');
  return attached.length ? bounded(`Attached: ${attached.join(', ')}`) : '';
}

// A folded row parses links before adding the closing quote. The synthesized
// mark cannot complete an address that runs to the end of the stored excerpt.
export function messagePreviewParts(item, { folded = false } = {}) {
  const line = previewLine(item, true), text = folded && !line.text ? foldedAttachmentPreview(item) : previewText(item, line);
  if (!line.text) return { text, suffix: '', partial: text.endsWith('…'), links: [] };
  const full = line.quoted ? `“${line.text}”` : line.text;
  const suffix = line.quoted && text === full ? '”' : '';
  const cutsWord = text === full ? line.partial : full[text.length - 1] !== ' ';
  const shown = suffix ? text.slice(0, -1) : text;
  const parts = { text: shown, suffix, partial: cutsWord, links: [] };
  if (!line.links.length) return parts;
  const start = line.quoted ? 1 : 0;
  const limit = shown.length - start - (text === full ? 0 : 1);
  // A bare address at a partial edge is text. Match these only against
  // the mapped source links so neither a label nor code becomes a link.
  const bare = new Map(webLinks(shown.slice(start), { partial: cutsWord }).map(link => [link.start, link]));
  for (const link of line.links) {
    if (link.end > limit || link.start === link.end) continue;
    const address = bare.get(link.start);
    if (link.written || address?.end === link.end && address.href === link.href)
      parts.links.push({ ...link, start: link.start + start, end: link.end + start });
  }
  return parts;
}

export function messagePreview(item) {
  return previewText(item, previewLine(item));
}

function visibleAttachments(item) {
  if (item?.withheld || item?.removal) return [];
  return (item?.attachments ?? []).filter(file => file && !file.removal && !item.unavailable_file_ids?.includes(file.id));
}

export function attachmentTitle(item) {
  if (item?.withheld || item?.removal) return '';
  if (item?.attachment_name) return bounded(item.attachment_name);
  const title = item?.title_from;
  if (Number.isSafeInteger(title?.sent_ms) && title.sender)
    return bounded(`${title.sender}, ${pictureTime(title.sent_ms)}`);
  return '';
}

// A projected label is sent only for a wordless opening. A typed name and
// the opening's own words keep their precedence on full-message surfaces.
export function dossierPreview(item) {
  const line = previewLine(item);
  if (line.text) return previewText(item, line);
  return attachmentTitle(item) || fallbackAttachmentPreview(visibleAttachments(item));
}

function fallbackAttachmentPreview(attachments) {
  const file = attachments.find(file => !isPictureAttachment(file));
  return file ? bounded(file.name || 'A file') : attachments.length ? pictureCount(attachments) : '';
}

function foldedAttachmentPreview(item) {
  const attachments = visibleAttachments(item);
  if (attachments.length && attachments.every(isPictureAttachment)) return pictureCount(attachments);
  return attachmentTitle(item) || fallbackAttachmentPreview(attachments);
}

export function foldedPictures(item) {
  const attachments = visibleAttachments(item);
  return attachments.length && attachments.every(isPictureAttachment) && !previewLine(item).text ? attachments : [];
}

export const pictureCount = pictures => pictures.length === 1 ? 'Picture' : `${pictures.length} pictures`;

export function foldedMessagePreview(item) {
  const line = previewLine(item);
  return line.text ? previewText(item, line) : foldedAttachmentPreview(item);
}
