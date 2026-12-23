// The label alone is never a destination. Only Core's scheduled receipt
// and the same person's committed choice can open a completion follow-up.
export function completionChoice(row, ordinal) {
  const option = row.options?.[ordinal];
  return row.default === 'Looks right' && (option === 'Needs changes' || option === 'Review proposals');
}

export function completionTarget(choice) {
  try {
    const ids = JSON.parse(choice);
    if (Array.isArray(ids) && ids.length === 3 && Number.isSafeInteger(ids[1]) && ids[1] > 0 &&
        [ids[0], ids[2]].every(id => typeof id === 'string' && /^[-a-zA-Z0-9_]+$/.test(id))) return ids;
  } catch { /* Ignore an incomplete navigation. */ }
  return null;
}

export async function readCompletion(read, current, topicId, viewer, [id, revision, replyId]) {
  const feed = await read('topic_messages', { topic_id: topicId, message_ids: [id] });
  if (!current()) return;
  const ask = feed.items.find(item => item.id === id);
  const done = ask?.wiki_done;
  if (!done?.scheduled || done.topic_id !== topicId || ask.revision !== revision ||
      ask.author_kind !== 'agent' || done.keeper_id !== ask.author_id || ask.withheld || ask.withdrawal || ask.removal) return;
  const row = ask.question?.choice_rows?.find(row => row.actor_id === viewer &&
    row.answer?.reply_id === replyId && row.revision === revision);
  if (!row || !completionChoice(row, row.answer.ordinal)) return;
  const { wiki } = await read('knowledge_wiki', { wiki_id: done.wiki_id });
  if (!current() || wiki.id !== done.wiki_id || wiki.topic_id !== topicId) return;
  // The receipt identifies the author at run time. Proposals belong to
  // this Wiki even when it has since changed keepers.
  if (row.answer.option === 'Review proposals') return { wiki, ask, review: true };
  const keeper = wiki.keeper_id ?? (wiki.purpose === 'learns'
    ? (await read('knowledge_wiki_setup', { topic_id: topicId })).research_agent?.id : null);
  if (!current()) return;
  return { wiki, ask, review: false, keeper: keeper ?? null };
}
