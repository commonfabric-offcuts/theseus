import { ownWithdrawnQuestion } from './question-withdrawal.mjs';

// A message shown by one line in the feed (item 447; docs/reply-stacks.md,
// "Folded messages" and "The head"): a folded message's row, and a dossier's
// short name until someone types one. The line is the author's own words, read
// as the card reads the message (message-format.mjs): the first line of the
// first block that is not a quote, without the marks that begin it (a list's
// dash or number, a task's box, a heading's #s) or emphasis marks. A message
// that is only quotes shows its first quoted line inside quote marks, so it
// reads as a quote and not as the author's words; one with only attachments
// says what is attached. Nothing is cut at a colon or a full stop: the page's
// ellipsis shortens a line too long for its row. A line over 200 characters,
// as long as a stack's name may be, ends at a word with "…".
// Pipeline titles keep their own rule (pipeline-words.mjs, firstLine).
import { automaticLinks, parseBlocks, proseIdOffsets } from './message-format.mjs';
import { replyBasisPresentation, replyWords } from './reply-basis.mjs';
import { bareIds, cardPreviewLabel, webLinks } from './links.mjs';
import { isPictureAttachment } from './api.mjs';
import { pictureTime } from './times.mjs';

const LIMIT = 200;
const EMPHASIS = /\*\*|__|~~|`/g;

function dropEmphasis(line) {
  if (!line.includes('://')) return line.replace(EMPHASIS, '');
  let plain = '', start = 0;
  for (const link of webLinks(line)) {
    plain += line.slice(start, link.start).replace(EMPHASIS, '') + line.slice(link.start, link.end);
    start = link.end;
  }
  return plain + line.slice(start).replace(EMPHASIS, '');
}

// The first line of text with words, its emphasis marks dropped and its spaces folded to one.
const plainLine = line => dropEmphasis(line).replace(/\s+/g, ' ').trim();

function lineOf(words, cut) {
  for (const line of words.text.matchAll(/[^\n]+/g)) {
    const text = plainLine(line[0]);
    if (text) return { text, raw: line[0], paragraph: words.text, offset: line.index, partial: words.at(line.index + line[0].trimEnd().length) === cut };
  }
  return null;
}

// A block's first line of words, skipping empty items or table headings.
function blockLine(block, cut) {
  if (block.kind === 'list') {
    for (const item of block.items) {
      const line = lineOf(item.words, cut);
      if (line) return line;
    }
    return null;
  }
  if (block.kind === 'table') {
    const row = block.head.cells.some(cell => cell.text) ? block.head :
      block.rows.find(line => line.cells.some(cell => cell.text));
    if (!row) return null;
    const raw = row.cells.map(cell => cell.text).filter(Boolean).join(' | '), text = plainLine(raw);
    return text ? { text, raw, partial: false } : null;
  }
  const line = block.words && lineOf(block.words, cut);
  if (line && block.kind === 'code') line.code = true;
  return line;
}

// The first line of the author's own words in blocks, else that of the first quote.
function wordsOf(blocks, cut) {
  let quote = null;
  for (const block of blocks) {
    if (block.kind === 'quote') { quote ??= block; continue; }
    const line = blockLine(block, cut);
    if (line) return line;
  }
  if (!quote) return null;
  const inner = quote.blocks ? wordsOf(quote.blocks, cut) : lineOf(quote.words, cut);
  return inner && { ...inner, quoted: true };
}

// A long line ends at a word near LIMIT, with "…", and is never longer than LIMIT.
function bounded(line) {
  if (line.length <= LIMIT) return line;
  const cut = line.slice(0, LIMIT - 1), space = cut.lastIndexOf(' ');
  return `${(space > LIMIT * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function previewLine(item) {
  const original = item?.body ?? '', basis = item?.reply_basis;
  const agentReply = item?.author_kind === 'agent' && Boolean(item?.reply_to);
  const projected = item?.preview === true ? item.reply_words_preview : null;
  const replyBody = agentReply && (basis || replyBasisPresentation(original, { agentReply }))
    ? replyWords(original, basis, agentReply) : original;
  const body = projected ? replyBody + projected.tail : replyBody;
  const partial = projected?.partial ?? (item?.preview === true);
  return wordsOf(parseBlocks(body, { partial }), partial ? body.trimEnd().length : -1) ?? {};
}

function previewText(item, { text, quoted }) {
  if (text) return bounded(quoted ? `“${text}”` : text);
  const attached = (item?.attachments ?? []).map(attachment => attachment?.name || 'a file');
  return attached.length ? bounded(`Attached: ${attached.join(', ')}`) : '';
}

// Dropping backticks for the fold must not turn a code sample into a
// link. Project only complete ID spans from the original first line.
function foldedIds(line, text, partial) {
  if (line.code) return new Map();
  if (!/[`*~_\[]/.test(line.paragraph ?? line.raw) || !bareIds(text).length) return null;
  const prose = proseIdOffsets(line.paragraph ?? line.raw, { partial }), positions = new Map();
  for (const { start, end } of bareIds(line.raw)) {
    if (prose.get((line.offset ?? 0) + start) !== (line.offset ?? 0) + end) continue;
    const right = plainLine(line.raw.slice(0, end)).length + (line.quoted ? 1 : 0);
    if (right > text.length) break;
    // Removing marks can join more hex digits to an otherwise valid prefix.
    const left = right - (end - start);
    if (text.slice(left, right) === line.raw.slice(start, end)) positions.set(left, right);
  }
  return positions;
}

// A folded row parses links before adding the closing quote. The synthesized
// mark cannot complete an address that runs to the end of the stored excerpt.
export function messagePreviewParts(item, { folded = false } = {}) {
  const line = previewLine(item), text = folded && !line.text ? foldedAttachmentPreview(item) : previewText(item, line);
  if (!line.text) return { text, suffix: '', partial: text.endsWith('…') };
  const full = line.quoted ? `“${line.text}”` : line.text;
  const suffix = line.quoted && text === full ? '”' : '';
  const cutsWord = text === full ? line.partial : full[text.length - 1] !== ' ';
  return { text: suffix ? text.slice(0, -1) : text, suffix, partial: cutsWord, idOffsets: foldedIds(line, text, item?.preview === true) };
}

export function messagePreview(item) {
  return previewText(item, previewLine(item));
}

// A two-line Jump bubble has room for the rest of a short paragraph.
// Keep the folded preview's block selection, quote marks and length bound.
export function messageParagraphPreview(item) {
  const line = previewLine(item);
  if (line.paragraph) line.text = plainLine(line.paragraph);
  return previewText(item, line);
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
export function dossierPreview(item, { card = false, onNamed, viewer } = {}) {
  // Compact openings carry the viewer's fact. Full messages keep the original
  // words for direct reading, even when those words cannot title the dossier.
  if (item?.own_withdrawn || ownWithdrawnQuestion(item, viewer)) return 'Dossier';
  const line = previewLine(item);
  if (card && !line.code && line.text && (line.raw.includes('://') || line.raw.includes('t-'))) {
    const source = line.paragraph ?? line.raw;
    const marked = /[`\[\\]/.test(source), base = marked ? line.offset ?? 0 : 0;
    const links = marked ? automaticLinks(source, { partial: line.partial })
      : webLinks(line.raw, { partial: line.partial });
    let start = 0, result = '';
    for (const link of links) {
      if (link.start < base || link.end > base + line.raw.length) continue;
      const label = cardPreviewLabel(link, onNamed);
      if (!label) continue;
      result += dropEmphasis(line.raw.slice(start, link.start - base)) + label;
      start = link.end - base;
    }
    if (start) line.text = (result + dropEmphasis(line.raw.slice(start))).replace(/\s+/g, ' ').trim();
  }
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
