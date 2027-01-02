import { inlineNodes, literalTextAt, mark, markSourceDecoration, parseBlocks, sourceSpan, strike } from '../../web/message-format.mjs';

// A clipped address can itself contain e.g. /[part](en)/. Find the
// outer target still open on this line, then have the parser check it.
function openTarget(body, end) {
  const angled = body.lastIndexOf('](<', end - 3);
  if (angled >= 0 && /^[^<>\r\n]*>?$/.test(body.slice(angled + 3, end))) return angled;
  const open = [];
  for (let i = body.lastIndexOf('\n', end - 1) + 1; i < end; i++) {
    if (body[i] === '\\' && /[\\()]/.test(body[i + 1])) i++;
    else if (/\s/.test(body[i])) open.length = 0;
    else if (body[i] === '(') open.push(i);
    else if (body[i] === ')') open.pop();
  }
  return (open.find(i => body[i - 1] === ']') ?? 0) - 1;
}

// Read the same Markdown as the message, including escaped brackets, code
// and nested parentheses. Never resolve IDs or activate links in old text.
function linkRanges(body, doc, clipped = []) {
  const links = [];
  if (!body.includes('](')) return links;
  function read(words) {
    if (!words.text.includes('](')) return;
    inlineNodes(words, {
      doc,
      renderLink(doc, text, link, place) {
        const node = place(doc.createElement('span'));
        if (link.written) {
          const { start, end } = sourceSpan(node);
          links.push({ start, end, node });
        }
        return node;
      },
      linkLabelRanges(from, to) { links.at(-1).to = to; return true; },
    });
  }
  function visit(blocks) {
    for (const block of blocks) {
      if (block.kind === 'code') continue;
      if (block.blocks) visit(block.blocks);
      else if (block.kind === 'list') block.items.forEach(item => read(item.words));
      else if (block.kind === 'table') {
        for (const row of [block.head, ...block.rows]) row.cells.forEach(read);
      } else if (block.words) read(block.words);
    }
  }
  visit(parseBlocks(body));
  // A preview or a bounded cut can end before the closing parenthesis,
  // even inside a nested or angle-wrapped address. Let the formatter
  // check the opener with a complete inert target. Never paint the probe.
  for (const end of clipped) {
    const to = openTarget(body, end);
    if (to < 0 || links.some(link => link.start <= to && to < link.end)) continue;
    const probe = linkRanges(body.slice(0, to + 2) + '</>)', doc).at(-1);
    if (probe?.to !== to) continue;
    // An apparent inner link belongs to the unfinished address.
    for (let i = links.length - 1; i >= 0; i--) {
      if (links[i].start >= to && links[i].start < end) links.splice(i, 1);
    }
    links.push({ ...probe, end });
  }
  return links.sort((a, b) => a.start - b.start);
}

// Leave a slot for each UTF-16 unit, but count only the characters the
// formatter drew inside links. A cut can split a bold or escaped label.
function projected(body, links) {
  const chars = body.split('');
  function label(node) {
    const words = sourceSpan(node)?.words;
    if (words) {
      for (let i = 0; i < words.text.length; i++) chars[words.pos(i)] = words.text[i];
    } else for (const child of node.childNodes) label(child);
  }
  for (const { start, end, node } of links) {
    chars.fill('', start, end);
    label(node);
  }
  return {
    run(start, end) {
      while (start < end && !chars[start]?.trim()) start++;
      while (end > start && !chars[end - 1]?.trim()) end--;
      return { words: chars.slice(start, end).join(''), start, end };
    },
  };
}

export function editWords(body, changes, doc, partial = false) {
  if (!changes || Array.isArray(changes)) return changes;
  const { cuts = [], added = [] } = changes;
  if (!body.includes('[') && !cuts.some(cut => cut.words.includes('['))) return changes;

  // A cut may consist solely of an ID in the middle of a destination.
  // Put the bounded cuts back in context to find its enclosing link.
  const runs = new Map(added.map(({ start, end }) => [start, { start, end, words: '' }]));
  for (const { at, words } of cuts) runs.set(at, { start: at, end: runs.get(at)?.end ?? at, words });
  const ordered = [...runs.values()].sort((a, b) => a.start - b.start);
  const clipped = [];
  let prior = '', cursor = 0;
  for (const run of ordered) {
    prior += body.slice(cursor, run.start);
    // Core trims outer spaces. If only the target disappeared, the
    // replacement can start after the space that followed the old link.
    if (run.words.startsWith('(') && prior.trimEnd().endsWith(']')) prior = prior.trimEnd();
    run.before = prior.length;
    prior += run.words;
    if (run.words.endsWith('…')) clipped.push(prior.length);
    cursor = run.end;
  }
  prior += body.slice(cursor);
  if (partial) clipped.push(prior.length);
  const old = linkRanges(prior, doc, clipped);
  const current = linkRanges(body, doc, partial ? [body.length] : []);
  if (!old.length && !current.length) return changes;
  const result = { ...changes, cuts: [], added: [] };
  const was = projected(prior, old), now = projected(body, current);
  // Swapping two destinations can move the same words between runs
  // separated only by hidden URL text. Compare those as one visible edit.
  // Keep the original boundaries for real edits. Core omits spaces at
  // either end of a cut, so joining them can fuse separate words.
  const groups = [];
  for (const run of ordered) {
    const last = groups.at(-1)?.at(-1);
    if (!last || now.run(last.end, run.start).words ||
        was.run(last.before + last.words.length, run.before).words) groups.push([]);
    groups.at(-1).push(run);
  }
  const visible = groups.flatMap(group => {
    if (group.length === 1) return group;
    const first = group[0], last = group.at(-1);
    return was.run(first.before, last.before + last.words.length).words ===
      now.run(first.start, last.end).words ? [] : group;
  });
  for (const { start, end, before, words } of visible) {
    const removed = was.run(before, before + words.length);
    const replacement = now.run(start, end);
    if (removed.words === replacement.words) continue;
    // A clipped ID may no longer be a valid old destination. Its current
    // position still proves a replacement confined to a target is hidden.
    if (current.some(link => start > link.to && end < link.end) &&
        !old.some(link => before >= link.to && before < link.end)) continue;
    if (removed.words) {
      const at = replacement.words ? replacement.start : start;
      const link = current.find(link => link.start <= at && at < link.end);
      const position = !link ? at : at < link.to ? link.start : link.end;
      result.cuts.push({ at: position, words: removed.words });
    }
    if (replacement.words) result.added.push({ start: replacement.start, end: replacement.end });
  }
  return result;
}

// A named link is atomic for quotes. Give strike a mapped insertion point
// outside the anchor even when it is the only word in the passage.
export function showEditWords(host, item) {
  const doc = host.ownerDocument;
  const changes = editWords(item.body, item.struck, doc, item.preview);
  const gaps = [];
  if (changes?.cuts?.length && item.body.includes('](')) {
    const positions = new Set(changes.cuts.map(cut => cut.at));
    for (const link of host.querySelectorAll('.words-link')) {
      const span = sourceSpan(link);
      if (!span?.atomic) continue;
      if (positions.delete(span.start)) {
        const gap = literalTextAt(doc, ' ', span.start);
        link.before(gap);
        gaps.push({ gap, at: span.start });
      }
      if (positions.delete(span.end)) {
        const gap = literalTextAt(doc, ' ', span.end - 1);
        link.after(gap);
        gaps.push({ gap, at: span.end });
      }
    }
  }
  strike(host, changes);
  for (const { gap, at } of gaps) markSourceDecoration(gap, at);
  mark(host, changes?.added);
}
