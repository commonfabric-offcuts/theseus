// A move owns only the fields it changes. Typing and upload completions
// after the move belong to the current draft, including when Undo is used.
import { addressedTo, excludeMention, proseNames } from './at-names.mjs';
import { checkedView } from './freshness.mjs';
import { readMembers } from './people.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';

// Clearing the source of a move would bring a waiting reply back into
// the slot reserved for Undo. A reply already restored can move normally.
export function needsReview(editor, { retryJournal = false } = {}) {
  return editor.conflict || editor.authorityRecovery || editor.unavailable || (!retryJournal && editor.journalError) ||
    editor.dossierSendPending || editor.submissions.some(item =>
      !item.detached && (item.waitingForBox || ['preparing', 'prepared'].includes(item.status)));
}

export async function destinationPeople({ api, bootstrap }, target, names) {
  const instance = bootstrap.instance_id;
  const answer = await api.view('topic', { topic_id: target.topicId }, { readClass: 'foreground' });
  const { topic, participants } = checkedView(answer, instance);
  if (topic?.id !== target.topicId || topic.workspace_id !== target.workspaceId || !Array.isArray(participants))
    throw Error('Couldn’t check who is there.');
  const active = list => list.filter(person => person.enabled !== false &&
    !person.seat_ended && person.receiving !== false && person.actor_id !== bootstrap.actor)
    .map(person => person.actor_id);
  // Someone invited directly to a topic may not have access to its team list.
  const people = new Set(active(participants));
  if (!names.every(id => people.has(id))) {
    for (const id of active(await readMembers(api, instance, target.workspaceId))) people.add(id);
  }
  return people;
}

// Whisper normally suppresses prose names. Check the names that will
// actually appear when the draft becomes public, including those in its text.
export function moveNames(draft, members, addressees = draft.addressees) {
  return addressedTo(draft.body, members, addressees, null, null, draft.mention_exclusions ?? [], true);
}

export function planMove(draft, { to, names, members, people, label, wiki, privateReply }) {
  const patch = { pencil_destination: to ?? null }, losses = [];
  if ((to || wiki || privateReply) && (draft.whisper || privateReply)) {
    patch.whisper = false;
    patch.intent = 'tell';
    losses.push('Whisper');
  }
  if (to && draft.quotes.length) {
    patch.quotes = [];
    losses.push(draft.quotes.length === 1 ? 'Quote' : 'Quotes');
  }
  if (draft.wiki_subject && (to || wiki && (draft.wiki_subject.wiki_id !== wiki.subject.wiki_id ||
      draft.wiki_subject.page_id !== wiki.subject.page_id))) {
    patch.wiki_subject = null;
    losses.push('Wiki subject');
  }
  const missing = people ? names.filter(id => !people.has(id)) : [];
  if (missing.length) {
    losses.push('To: ' + missing.map(id => label?.(id) ?? id).join(', '));
    patch.addressees = draft.addressees.filter(id => !missing.includes(id));
    const mentioned = proseNames(draft.body, members, undefined, true).filter(id => missing.includes(id));
    if (mentioned.length) patch.mention_exclusions = excludeMention(draft.mention_exclusions, ...mentioned);
  }
  if (wiki) {
    patch.wiki_subject = wiki.subject;
    patch.addressees = [...new Set([wiki.keeper, ...(patch.addressees ?? draft.addressees)])];
    patch.intent = 'tell';
    patch.whisper = false;
  }
  const previous = Object.fromEntries(Object.keys(patch).map(key => [key, draft[key] ?? null]));
  return { patch, previous, losses };
}

export function undoMove(current, previous, moved) {
  const undo = { ...previous };
  for (const key of ['addressees', 'mention_exclusions']) {
    if (!Object.hasOwn(previous, key)) continue;
    const before = previous[key] ?? [], after = moved[key] ?? [], now = current[key] ?? [];
    const restored = before.filter(id => !after.includes(id) || now.includes(id));
    const addedSince = now.filter(id => !after.includes(id) && !before.includes(id));
    undo[key] = restored.concat(addedSince);
    if (!undo[key].length && previous[key] == null) undo[key] = null;
  }
  if (Object.hasOwn(moved, 'intent') && (current.intent !== moved.intent || current.whisper !== moved.whisper)) {
    undo.intent = current.intent;
    undo.whisper = current.whisper;
  }
  return undo;
}

export function offerMove(owner, losses, restore) {
  owner.dismissMove?.();
  if (!losses.length) return;
  const words = losses.length === 1 && !losses[0].startsWith('To:') ? losses[0] + ' removed.' :
    'Removed ' + losses.join(' · ') + '.';
  // Keep the snapshot only for the lifetime of this one line.
  let restoring;
  const undo = async () => {
    try {
      if (await restore()) dismiss();
    } finally { restoring = null; }
  };
  const dismiss = showDossierUndo(owner.doc ?? owner.root?.ownerDocument, words, () => {
    if (owner.dismissMove !== dismiss) return;
    return restoring ??= undo();
  }, undefined, 'Undo', { preserveFocus: true, tone: 'note', dismissOnUndo: false,
    onNotice: notice => notice.classList.add('draft-move-notice'),
    removed: () => { owner.dismissMove = null; } });
  owner.dismissMove = dismiss;
}

// Match only the timestamps generated for an anchored release chart point.
const stamp = String.raw`\d{1,2}:\d{2}[ \u202f][AP]M (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?: (?:[A-Z]{2,5}|GMT[+-]\d{1,2}(?::\d{2})?))?`;
const chartTime = new RegExp('^ · (?:Live ' + stamp + '|(?:About ' + stamp +
  ' )?\\(forecast at ' + stamp + '\\))(?=\\n|$)', 'u');

// The editor inserts a Markdown copy as well as a quote anchor. Remove
// just intact copies, never another paragraph the reader has edited.
export function replyBody(draft, { start, end }) {
  let body = draft.body.slice(0, start) + draft.body.slice(end);
  const removed = [];
  for (const quote of draft.quotes) {
    if (!quote.excerpt) continue;
    const excerpt = quote.excerpt.split('\n').map(line => '> ' + line).join('\n');
    let at = -1, block;
    while ((at = body.indexOf(excerpt, at + 1)) !== -1) {
      if (at && body[at - 1] !== '\n') continue;
      const suffix = body.slice(at + excerpt.length);
      const timing = quote.source?.kind === 'cover' ? suffix.match(chartTime)?.[0] ?? '' : '';
      const rest = suffix.slice(timing.length);
      if (rest && !rest.startsWith('\n')) continue;
      block = excerpt + timing + rest.match(/^\n{0,2}/u)[0];
      break;
    }
    if (at === -1) continue;
    // Keep a little context to find this paragraph after intervening edits.
    removed.unshift({ at, block, left: body.slice(Math.max(0, at - 48), at),
      right: body.slice(at + block.length, at + block.length + 48) });
    body = body.slice(0, at) + body.slice(at + block.length);
    if (at < start) start = Math.max(at, start - block.length);
  }
  return { body, caret: { start, end: start, direction: 'none' }, restore(current) {
    for (const { at, block, left, right } of removed) {
      let pos = at;
      if (current.slice(at - left.length, at) !== left) {
        const suffix = right ? current.indexOf(right) : -1;
        const prefix = current.indexOf(left);
        pos = suffix >= 0 ? suffix : prefix >= 0 ? prefix + left.length : 0;
      }
      // If both sides were rewritten, put the quote before a whole line.
      if (pos && current[pos - 1] !== '\n') pos = current.lastIndexOf('\n', pos - 1) + 1;
      const tail = current.slice(pos);
      // A quote originally at the end may have no paragraph break. Add
      // only the missing newlines if new writing now follows it.
      const gap = !right && tail ? Math.max(0, 2 - block.match(/\n{0,2}$/u)[0].length - tail.match(/^\n{0,2}/u)[0].length) : 0;
      current = current.slice(0, pos) + block + '\n'.repeat(gap) + tail;
    }
    return current;
  } };
}
