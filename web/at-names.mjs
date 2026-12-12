// Who writing goes to when it starts with @names (docs/reader.md,
// "Naming who a message is to"). Core decides it when the writing is frozen
// to be sent (aim_next/addressing.py); this is the same rule, word for word,
// so the composer says beforehand who Core will record.
//
// A member is someone the topic's messages can be sent to (its participants
// and the outcome's team, switched on, not the writer), named by actor id or
// name in any case; an id wins over a name, and a name two members share
// names nobody. The names are read from the start, after any spaces: "@" and
// a word of letters, digits, "_", "." and "-" (a "." ending it is not part
// of it), followed by the end, a space or one of , : ; ! ? and the run stops
// at the first word that names no member, which is plain text.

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

// Who the writing goes to: the members its leading @names name, else names
// (whoever the composer offers or the person named).
export function addressedTo(body, members, names, report, kept) {
  const named = leadingNames(body ?? '', members ?? [], report);
  const recipients = named.length ? named : names;
  return kept ? [kept, ...recipients.filter(name => name !== kept)] : recipients;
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
