import { checkedView } from '../../web/freshness.mjs';
import { dayStart, nextDayStart, spokenTime } from '../../web/times.mjs';

export function factDay(ms, now = Date.now()) {
  const today = dayStart(now);
  if (dayStart(ms) === today) return 'Today';
  if (nextDayStart(ms) === today) return 'Yesterday';
  return spokenTime(ms, 'day', now);
}

export function webAddress(text) {
  if (typeof text !== 'string' || /[\s\x00-\x1f\x7f\\]/u.test(text)) return;
  try {
    const url = new URL(text);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Show no external link for an invalid address. */ }
}

// A saved link applies to the outcome. The newest override for a browser
// address wins, even if it removes a preview from the topic.
export function visibleLinks(previews, saved) {
  const rows = new Map(), overrides = new Map();
  for (const item of previews) {
    const key = webAddress(item.url)?.href;
    if (key && !rows.has(key)) rows.set(key, item);
  }
  for (const item of saved) {
    const key = webAddress(item.url)?.href;
    if (!key) continue;
    const prior = overrides.get(key);
    if (!prior || item.ms > prior.ms || item.ms === prior.ms && item.seq > prior.seq) overrides.set(key, item);
  }
  for (const [key, item] of overrides) {
    if (item.removed) rows.delete(key);
    else rows.set(key, item);
  }
  return [...rows.values()];
}

// A wiki has no prescribed schema. A literal progress field can be charted
// as a percentage. Otherwise compare counts, never infer completion.
export function wikiRows(page, facts) {
  const groups = new Map();
  for (const fact of facts) {
    const subject = fact.subject?.trim() || page.name;
    if (!groups.has(subject)) groups.set(subject, []);
    groups.get(subject).push(fact);
  }
  const max = Math.max(1, ...[...groups.values()].map(list => list.length));
  return [...groups].map(([name, items]) => {
    const percent = items.find(item => /^(progress|complete|completion|done|percent complete)$/i.test(item.field?.trim()) &&
      /^(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?)%$/.test(factText(item)));
    const caption = items.find(item => /^(owner|lead|status|keeper)$/i.test(item.field));
    const note = items.find(item => /^(next|next step|note|due|deadline)$/i.test(item.field));
    return { name, items, caption: caption && factText(caption), note: note && factText(note),
      label: percent ? factText(percent) : items.length + (items.length === 1 ? ' fact' : ' facts'),
      width: percent ? parseFloat(factText(percent)) : 100 * items.length / max };
  });
}

export const factText = item => String(item.value ?? item.words ?? '').trim();

export function knowledgeData({ topicId, workspaceId, bootstrap, api, signal }, current, changed) {
  const owner_scope = { kind: 'topic', id: topicId };
  const scoped = scope => scope?.kind === 'topic' && scope.id === topicId;
  const within = data => data.topic_id === topicId;
  const jobs = [];
  let running = 0;
  function schedule() {
    while (current() && running < 3 && jobs.length) {
      ++running;
      jobs.shift()().finally(() => { --running; schedule(); });
    }
  }
  async function read(name, args) {
    if (!current()) throw Error('Visit ended.');
    const answer = await api.view(name, args, { signal, whileBusy: current });
    if (!current()) throw Error('Visit ended.');
    return checkedView(answer, bootstrap.instance_id);
  }
  // Only the next bounded window of a particular list is read upon More.
  // A failed child never erases its siblings or masquerades as an empty list.
  function list(name, args, validate, key, child = () => {}, limit = 24) {
    const found = new Map();
    const state = { name, more, items: [], busy: false, error: false, cursor: undefined };
    function more() {
      if (state.busy || state.cursor === null || !current()) return;
      state.busy = true;
      state.error = false;
      jobs.push(async () => {
        try {
          const data = await read(name, { ...args, limit: Math.min(limit, bootstrap.limits.page_max),
            ...(state.cursor == null ? {} : { cursor: state.cursor }) });
          if (!Array.isArray(data.items) || !validate(data) ||
              data.items.some(item => !key(item)) || data.next_cursor === undefined ||
              (data.next_cursor !== null && JSON.stringify(data.next_cursor) === JSON.stringify(state.cursor)))
            throw Error('Unexpected result.');
          if (name === 'workspace_links') {
            if (found.size + data.items.length > (bootstrap.limits.workspace_links ?? 500) ||
                data.next_cursor !== null && (data.items.at(-1)?.seq !== data.next_cursor ||
                  state.cursor && data.next_cursor >= state.cursor)) throw Error('Invalid link continuation.');
          }
          state.info = data;
          for (const item of data.items) {
            const id = key(item);
            if (!found.has(id)) {
              found.set(id, item);
              child(item);
            }
          }
          state.items = [...found.values()];
          state.cursor = data.next_cursor;
        } catch {
          state.error = true;
        } finally {
          state.busy = false;
          // A saved outcome link can hide a topic preview. Apply all
          // overrides before showing previews, including removed ones.
          if (name === 'workspace_links' && state.cursor != null && !state.error) more();
          if (current()) changed();
        }
      });
      schedule();
    }
    more();
    return state;
  }
  function contents(wiki) {
    wiki.pages = list('knowledge_wiki_contents', { wiki_id: wiki.id },
      data => data.wiki?.id === wiki.id && within(data.wiki), page => page.id,
      page => {
        page.facts = list('knowledge_page', { wiki_id: wiki.id, page_id: page.id, sources: true },
          data => data.page?.id === page.id && data.page.topic_id === page.topic_id &&
            data.page.workspace_id === page.workspace_id, item => item.state === 'current' && item.fact_id);
      }, 6);
  }
  const topic = { topic_id: topicId };
  return {
    read, resume: schedule,
    wikis: list('knowledge_wikis', topic, within, item => item.id, contents, 3),
    pages: list('memory_items', { owner_scope }, data => data.items.every(item => scoped(item.owner_scope)), item => item.id),
    files: list('topic_files', topic, within, item => within(item) && item.source_ref?.kind === 'message' && item.attachment?.id),
    saved: list('workspace_links', { workspace_id: workspaceId },
      data => data.workspace_id === workspaceId, item => typeof item.removed === 'boolean' &&
        typeof item.title === 'string' && Number.isSafeInteger(item.revision) && item.revision > 0 &&
        Number.isSafeInteger(item.seq) && item.seq > 0 && item.seq, undefined, 100),
    links: list('topic_links', topic, within, item => item.message_id && item.url && [item.message_id, item.url].join('\n')),
  };
}
