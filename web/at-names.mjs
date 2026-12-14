// Resolve page @mentions against active participants and enabled outcome
// members. Keep the prose and token rules in step with aim_next/addressing.py.
// The initial run also serves saved legacy whispers and the name picker.

// The spaces both copies agree on (JavaScript's \s and Python's differ).
const SPACE = ' \\t\\n\\r\\f\\v\\u00a0';
const LEAD = new RegExp(`[${SPACE}]*`, 'y');
const WORD = new RegExp(`@([A-Za-z0-9_.\\-]+)(?=[${SPACE},:;!?]|$)[${SPACE},:;]*`, 'y');

function namesOf(members) {
  const byId = new Map(), byName = new Map();
  for (const { id, name } of members) {
    if (!byId.has(id.toLowerCase())) byId.set(id.toLowerCase(), id);
    if (name) byName.set(name.toLowerCase(), new Set([...byName.get(name.toLowerCase()) ?? [], id]));
  }
  return { byId, byName };
}

function resolvedName(key, byId, byName) {
  const shared = byName.get(key);
  return byId.get(key) ?? (shared?.size === 1 ? [...shared][0] : undefined);
}

// members: [{ id, name? }]. Return the leading addressees once each, in order.
// A composer can also report the first leading mention that has no recipient.
export function leadingNames(body, members, report, onMention) {
  LEAD.lastIndex = 0; LEAD.exec(body);
  let at = LEAD.lastIndex;
  if (body?.[at] !== '@') {
    report?.(null);
    return [];
  }
  const { byId, byName } = namesOf(members);
  const named = [];
  let problem = null;
  for (;;) {
    WORD.lastIndex = at;
    const word = WORD.exec(body);
    if (!word) break;
    const key = word[1].replace(/\.+$/, '').toLowerCase(), shared = byName.get(key);
    const member = resolvedName(key, byId, byName);
    if (member === undefined) {
      if (key && report) problem = {
        token: '@' + word[1].replace(/\.+$/, ''),
        kind: shared?.size > 1 ? 'ambiguous' : 'unmatched',
        leading: named.length > 0,
        matches: [...shared ?? []],
      };
      break;
    }
    if (!named.includes(member)) {
      named.push(member);
      onMention?.('@' + word[1].replace(/\.+$/, ''), member);
    }
    at = WORD.lastIndex;
  }
  report?.(problem);
  return named;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const QUOTE = /^ {0,3}>/u;
const BLANK = new RegExp(`^[${SPACE}]*$`, 'u');
const PROSE_NAME = new RegExp(`(?<![\\p{L}\\p{N}_.@/=\\\\-])@([A-Za-z0-9_.-]+)(?=[${SPACE},:;!?)\\]}>*]|$)`, 'gu');

function escaped(prose, at) {
  let before = at;
  while (before > 0 && prose[before - 1] === '\\') before--;
  return (at - before) % 2 === 1;
}

function* outsideCode(prose) {
  const runs = [...prose.matchAll(/`+/gu)];
  const nextRun = new Map(), closesAt = new Map();
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i], length = run[0].length;
    closesAt.set(run.index, nextRun.get(length));
    nextRun.set(length, run);
  }
  let start = 0;
  for (const run of runs) {
    if (run.index < start || escaped(prose, run.index)) continue;
    const close = closesAt.get(run.index);
    if (close) {
      yield prose.slice(start, run.index);
      start = close.index + close[0].length;
    }
  }
  yield prose.slice(start);
}

function* proseParts(body) {
  let fence = null;
  const lines = [];
  for (const line of body.split(/\r\n|[\r\n]/u)) {
    const marker = FENCE.exec(line);
    if (fence !== null) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^[ \t]*$/u.test(marker[2])) fence = null;
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
    } else if (!QUOTE.test(line) && !BLANK.test(line)) {
      lines.push(line);
      continue;
    }
    if (lines.length) {
      yield* outsideCode(lines.join('\n'));
      lines.length = 0;
    }
  }
  if (lines.length) yield* outsideCode(lines.join('\n'));
}

export function proseNames(body, members, onMention) {
  if (!body?.includes('@')) return [];
  const { byId, byName } = namesOf(members);
  const named = new Set();
  for (const text of proseParts(body)) {
    for (const word of text.matchAll(PROSE_NAME)) {
      const token = word[1].replace(/\.+$/u, '');
      const member = resolvedName(token.toLowerCase(), byId, byName);
      if (member === undefined || named.has(member)) continue;
      named.add(member);
      onMention?.('@' + token, member);
    }
  }
  return [...named];
}

// Preserve explicitly named people. The saved exclusions govern inference only.
export function addressedTo(body, members, names, report, kept, exclusions = []) {
  if (report) {
    leadingNames(body ?? '', members ?? [], problem => report(problem && { ...problem, leading: false }));
  }
  const inferred = proseNames(body, members ?? []).filter(id => !exclusions.includes(id));
  return [...new Set([...(kept ? [kept] : []), ...names, ...inferred])];
}

export function excludeMention(exclusions, ...names) {
  return [...new Set([...(exclusions ?? []), ...names])];
}

export function pickedMention(draft, name) {
  const exclusions = draft.mention_exclusions;
  if (!Array.isArray(exclusions) || !exclusions.includes(name)) return {};
  const remaining = exclusions.filter(id => id !== name);
  return { mention_exclusions: remaining.length ? remaining : null };
}

// A designed card uses the same name resolution throughout its drawn words.
// Ranges are in its normalized source text, before any ranges are concealed.
export function designMentionRanges(body, members) {
  if (!members.length || !body.includes('@')) return [];
  const { byId, byName } = namesOf(members);
  const ranges = [];
  let offset = 0;
  for (const line of body.split('\n')) {
    let at = 0, leading = true;
    for (const match of line.matchAll(/(?<![\p{L}\p{N}_.@/=\\-])@([A-Za-z0-9_.-]+)(?![\p{L}\p{N}_.-])/gu)) {
      const start = match.index;
      if (/\S/u.test(line.slice(at, start))) leading = false;
      const name = match[1].replace(/\.+$/, '');
      let end = start + 1 + name.length;
      if (!name || resolvedName(name.toLowerCase(), byId, byName) === undefined) {
        leading = false;
        at = start + match[0].length;
        continue;
      }
      const gap = leading ? /^[\t \f\v\u00a0,:]*/u : /^[\t \f\v\u00a0]*/u;
      end += gap.exec(line.slice(end))[0].length;
      ranges.push([offset + start, offset + end]);
      at = end;
    }
    offset += line.length + 1;
  }
  return ranges;
}
