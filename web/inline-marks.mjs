// Commands work in the rendered field's UTF-16 source coordinates. The
// drawing identifies real marks, including authored underscores, escapes
// and padded code spans, without interpreting punctuation in literal text.
import { atomicLinkSpan, inlineSpanAt, sourceSpan } from './message-format.mjs';

export function inlineRuns(field) {
  const runs = [];
  for (const node of field.querySelectorAll('strong,em,s,code,.words-link,.md-pre')) {
    const span = sourceSpan(node);
    if (!span) continue; // unmapped children of an atomic label
    const {start, end} = span;
    if (span.link) {
      if (atomicLinkSpan(node)) runs.push({kind: span.atomic ? 'link' : 'unit', start, end, node});
    } else if (node.classList.contains('md-pre')) {
      runs.push({kind: 'literal', start, end});
    } else {
      const first = sourceSpan(node.firstChild), last = sourceSpan(node.lastChild);
      runs.push({kind: node.localName, start, end,
        left: first.words?.left ?? first.start, right: last.words?.end() ?? last.end});
    }
  }
  return runs;
}

// A closing delimiter can itself be the end of an enclosing mark.
export function afterMarks(runs, at) {
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i].right === at) at = runs[i].end;
  }
  return at;
}

// Pairing depends on both neighbours, including punctuation outside a
// proposed run. Check the whole line with the same parser as the drawing.
function fits(body, start, end, kind) {
  const line = body.lastIndexOf('\n', start - 1) + 1, newline = body.indexOf('\n', start);
  const span = inlineSpanAt(body.slice(line, newline < 0 ? body.length : newline), start - line);
  return span?.kind === kind && span.end + line === end;
}

export function insertAfterMarks(body, runs, at, text) {
  const end = afterMarks(runs, at);
  const edit = {start: end, end, text, caret: end + text.length};
  // A new letter can invalidate the outer pair in **_word_** as well
  // as a simple _word_. Walk only the marks closing at this edge.
  const marks = [];
  let edge = end;
  for (const run of runs) {
    if (run.end !== edge || (run.kind !== 'em' && run.kind !== 'strong')) continue;
    marks.push(run);
    edge = run.right;
  }
  if (!marks.some(run => body[run.start] === '_')) return edit;
  const {start, kind} = marks[0];
  if (fits(body.slice(0, end) + text + body.slice(end), start, end, kind)) return edit;
  // Same-width stars can close inside a word. Only rewrite mapped
  // delimiters, never underscores belonging to the words themselves.
  const source = body.slice(start, end).split('');
  for (const run of marks) {
    if (body[run.start] !== '_') continue;
    const width = run.kind === 'strong' ? 2 : 1;
    source.fill('*', run.start - start, run.start - start + width);
    source.fill('*', run.end - start - width, run.end - start);
  }
  return {...edit, start, text: source.join('') + text};
}

export function markSelection(body, runs, start, end) {
  const active = new Map(), blocked = new Set();
  const collapsed = start === end;
  if (collapsed) start = end = afterMarks(runs, start);
  else {
    const selection = body.slice(start, end);
    start += selection.length - selection.trimStart().length;
    end = Math.max(start, end - (selection.length - selection.trimEnd().length));
  }
  let writable = start < end && !/[\r\n]/.test(body.slice(start, end));
  for (const run of runs) {
    const {kind, left, right} = run;
    if (run.start >= end || run.end <= start) continue;
    if (kind === 'literal') writable = false;
    else if (kind === 'link' || kind === 'unit') {
      if (kind === 'link' && run.start === start && run.end === end) active.set(kind, run);
      blocked.add('link');
      blocked.add('code');
    } else {
      const inside = left <= start && end <= right && start < right;
      const whole = start === run.start && end === run.end;
      if (inside || whole) active.set(kind, run);
      if (kind === 'code' && inside) writable = false;
      // Don't turn hidden marks into literal syntax or cross one of a
      // pair of delimiters when wrapping a selection.
      if (!inside && (start > run.start || end < run.end)) writable = false;
      if (start <= run.start && end >= run.end) blocked.add('code');
    }
  }
  return {start, end, runs, active, can: kind => active.has(kind) || (writable && !blocked.has(kind))};
}

function codeFence(words) {
  let width = 1;
  for (const ticks of words.matchAll(/`+/g)) width = Math.max(width, ticks[0].length + 1);
  return '`'.repeat(width);
}

function unwrap(body, run, {start, end, runs}) {
  const {kind, left, right} = run;
  if (kind === 'link') {
    const label = inlineSpanAt(body.slice(run.start, run.end), 0)?.inner;
    if (!label) return null;
    const words = body.slice(run.start + label[0], run.start + label[1]);
    return {body: body.slice(0, run.start) + words + body.slice(run.end),
      caret: {start: run.start, end: run.start + words.length}};
  }
  // A caret removes the whole run. For a selection preserve formatting on
  // either side and keep spaces outside the newly split delimiters.
  const collapsed = start === end;
  let a = collapsed ? left : Math.max(start, left), b = collapsed ? right : Math.min(end, right);
  // Keep a fully selected child intact. At either cut through a child,
  // close it inside out and reopen it outside in around the selected text.
  let beforeClose = '', selectedOpen = '', selectedClose = '', afterOpen = '';
  for (let i = runs.length - 1; i >= 0; i--) {
    const child = runs[i];
    if (child.left === undefined || child.start < left || child.end > right ||
        child.end <= a || child.start >= b) continue;
    const open = body.slice(child.start, child.left), close = body.slice(child.right, child.end);
    if (a <= child.left) a = Math.min(a, child.start);
    else {
      beforeClose += close;
      selectedOpen = open + selectedOpen;
    }
    if (b >= child.right) b = Math.max(b, child.end);
    else {
      selectedClose += close;
      afterOpen = open + afterOpen;
    }
  }
  const before = body.slice(left, a), after = body.slice(b, right);
  const opening = body.slice(run.start, left), closing = body.slice(right, run.end);
  const split = (open, close) => {
    const wrap = text => text ? open + text + close : '';
    const first = wrap(before.trimEnd() + beforeClose), last = wrap(afterOpen + after.trimStart());
    const prefix = body.slice(0, run.start) + first + before.slice(before.trimEnd().length) + selectedOpen;
    const middle = body.slice(a, b) + selectedClose + after.slice(0, after.length - after.trimStart().length);
    const tail = prefix.length + middle.length, next = prefix + middle + last + body.slice(run.end);
    if (first && !fits(next, run.start, run.start + first.length, kind)) return null;
    if (last && !fits(next, tail, tail + last.length, kind)) return null;
    const shift = prefix.length - a;
    return {body: next, caret: {start: Math.max(start, left) + shift, end: Math.min(end, right) + shift}};
  };
  const edit = split(opening, closing);
  if (edit || !opening.startsWith('_')) return edit;
  const stars = '*'.repeat(opening.length);
  return split(stars, stars);
}

export function toggleMark(body, selection, kind, address = '') {
  if (!selection.can(kind)) return null;
  const {start, end, active} = selection;
  if (active.has(kind)) return unwrap(body, active.get(kind), selection);
  const words = body.slice(start, end);
  if (kind === 'link') {
    address = address.trim();
    if (!address || /[\s<>\\]/.test(address)) return null;
    const host = address.split(/[/?#]/, 1)[0].replace(/:\d{1,5}$/, '');
    const labels = host.split('.');
    const suffix = labels.at(-1).normalize('NFC');
    if (labels.length > 1 && /^(?:\p{L}{2,}|xn--[a-z\d-]{2,})$/iu.test(suffix) &&
        labels.every(label => /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?$/u.test(label))) {
      address = 'https://' + address;
    }
    return wrap('[', '](' + address + ')');
  }
  if (kind === 'code') {
    const ticks = codeFence(words), pad = /^`|`$/.test(words) ? ' ' : '';
    return wrap(ticks + pad, pad + ticks);
  }
  // Prefer the other delimiter inside emphasis. An underscore cannot
  // open mid-word, so also try asterisks in the actual line context.
  const outer = active.get('em') ?? active.get('strong');
  const width = kind === 'strong' ? 2 : 1;
  if (outer && body[outer.start] === '*') {
    const nested = wrap('_'.repeat(width));
    if (nested) return nested;
  }
  return wrap('*'.repeat(width));

  function wrap(open, close = open) {
    const next = body.slice(0, start) + open + words + close + body.slice(end);
    // The renderer decides whether this is a valid named link or mark in
    // context. Never strand a pair of visible delimiters in the draft.
    const finish = end + open.length + close.length;
    if (!fits(next, start, finish, kind)) return null;
    return {body: next, caret: kind === 'link' ? {start, end: finish}
      : {start: start + open.length, end: end + open.length}};
  }
}
