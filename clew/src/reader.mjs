import { checkedView } from '../../web/freshness.mjs';
import { readTopicOpening } from '../../web/topic-opening.mjs';
import { TopicViews } from '../../web/topic-views.mjs';
import { TOPIC_RECORD_BUDGET } from '../../web/topic-working-set.mjs';
import { reloader } from '../../web/live.mjs';

// A topic opening is a sparse set of dossier previews. Its dossier cursor
// cannot be used as a cursor for a contiguous topic_messages read.
export function admitOpening(bootstrap, topicId, opening) {
  const page = opening?.feed;
  if (!page || opening.header.topic.id !== topicId || page.topic_id !== topicId ||
      !Number.isSafeInteger(page.newest_seq) || page.newest_seq < 0 ||
      page.items.some(item => item.seq > page.newest_seq)) throw Error('Invalid topic opening.');
  const views = new TopicViews({ instanceId: bootstrap.instance_id, reader: bootstrap.actor,
    topicId, window: () => ({}) });
  if (!views.messagesPage({ ...page, next_cursor: null }, { initial: true, sparse: true, draw: false })) {
    throw Error('Could not admit this topic.');
  }
  views.newest = page.newest_seq;
  views.topic = opening.header.topic;
  views.participants = opening.header.participants;
  return views;
}

export function workingSet(views, count) {
  return { budget: TOPIC_RECORD_BUDGET, fullRecords: views.messages.size, canonicalDOM: count,
    loaded: [...views.messages.keys()], runs: new Set(views.runs.values()).size,
    gaps: views.windowGaps.length, hints: views.windowHints.size, pressure: views.windowPressure };
}

export async function topics(api, bootstrap, workspace, signal) {
  const limit = Math.min(30, bootstrap.limits.page_max);
  const read = async (name, args) => checkedView(await api.view(name, { ...args, limit },
    { readClass: 'background', signal }), bootstrap.instance_id);
  if (!workspace) workspace = (await read('workspaces', {})).items[0]?.id;
  if (!workspace) return [];
  const page = await read('workspace_topics', { workspace_id: workspace });
  return [page.conversation_topic, ...page.items].filter(item =>
    item?.workspace_id === workspace && typeof item.id === 'string' && typeof item.title === 'string');
}

// One owner per visit. A commit while a read is outstanding schedules one
// more pass. Neither an old response nor its error can paint a later visit.
export function reader({ api, bootstrap, topicId, messageId, signal, changed, read = readTopicOpening }) {
  let commit = -1;
  return reloader(async () => {
    if (signal.aborted) return;
    const initial = commit < 0;
    const opening = await read(api, bootstrap, topicId, {
      signal, retryBusy: 'opening', whileBusy: () => !signal.aborted,
      readClass: initial ? 'foreground' : 'background',
    }, undefined, messageId);
    if (signal.aborted) return;
    if (!Number.isSafeInteger(opening?.commit) || opening.commit < 0) throw Error('The topic could not be confirmed.');
    if (opening.commit <= commit) return;
    const views = admitOpening(bootstrap, topicId, opening);
    if (messageId && !views.messages.has(messageId)) {
      const page = checkedView(await api.view('topic_messages', { topic_id: topicId, message_ids: [messageId] },
        { signal }), bootstrap.instance_id);
      if (signal.aborted) return;
      if (page.items?.length !== 1 || page.items[0].id !== messageId ||
          !views.messagesPage(page, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false }) ||
          !views.messages.has(messageId)) throw Error('This message is unavailable.');
    }
    changed({ views, opening, initial });
    commit = opening.commit;
  });
}
