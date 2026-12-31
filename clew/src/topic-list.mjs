// One projection for the authenticated reader's current outcome. Visits can
// come and go while this read is in flight. Only changing outcomes, losing
// access or ending the session can retire it.
import { checkedView, readFailure, scopedChangesPage } from '../../web/freshness.mjs';
import { reloader } from '../../web/live.mjs';
import { arrangeItems, orderOf } from '../../web/outline-order.mjs';

const valid = (row, workspace) => row?.workspace_id === workspace &&
  typeof row.id === 'string' && row.id && typeof row.title === 'string';

export async function topicPage(read, workspace, limit, cursor) {
  const page = await read('workspace_topics', { workspace_id: workspace, limit, ...(cursor && { cursor }) });
  const rows = [page.conversation_topic, ...page.items].filter(item => valid(item, workspace));
  if (page.next_cursor != null && (!page.next_cursor || typeof page.next_cursor !== 'string' ||
      page.next_cursor === cursor || !page.items.length)) throw Error('Invalid topic continuation.');
  return { rows, next: page.next_cursor, order: orderOf(page)?.ids };
}

// Core projects changed rows in the same snapshot as the workspace and
// private checkpoints. A post changes the badges, not the list order.
// Re-read a page for membership/order changes or a private wait without
// a projection. Unrelated work and notebook changes only advance cursors.
function patch(snapshot, answer, keys) {
  const rows = answer.topics.length ? new Map(snapshot.rows) : snapshot.rows;
  const changed = new Set();
  for (const row of answer.topics) {
    if (!valid(row, snapshot.id)) throw Error('Invalid topic update.');
    const old = rows.get(row.id);
    if (!old) {
      if (!row.archived && row.state !== 'done' && (!snapshot.next ||
          row.list_position >= snapshot.last)) return null;
      continue;
    }
    if (row.list_position !== old.list_position || row.archived || row.state === 'done') return null;
    rows.set(row.id, row);
    changed.add(row.id);
  }
  for (const { resource_kind: kind, resource_id: id } of keys) {
    if (kind === 'topic_order' && id === snapshot.id) return null;
    if (['waiting', 'whisper', 'topic'].includes(kind) && rows.has(id) && !changed.has(id)) return null;
  }
  return changed.size ? { ...snapshot, rows } : snapshot;
}

export function topicList({ api, bootstrap, paint, failed, busy }) {
  const limit = Math.min(30, bootstrap.limits.page_max);
  let current;
  function start(workspace) {
    const controller = new AbortController(), { signal } = controller;
    const read = async (name, args) => {
      const answer = await api.view(name, args, { signal, readClass: 'background' });
      signal.throwIfAborted();
      return checkedView(answer, bootstrap.instance_id);
    };
    let snapshot, checkpoints, more = false, requested = 1;
    const info = async () => {
      const { workspace: found } = await read('workspace', { workspace_id: workspace });
      if (found?.id !== workspace || typeof found.title !== 'string') throw Error('Invalid outcome.');
      return found.title;
    };
    const pages = async (title, previous) => {
      const rows = new Map(previous?.rows);
      let next = previous?.next, order, last;
      for (let page = previous?.loaded ?? 0; page < requested; page++) {
        const part = await topicPage(read, workspace, limit, next);
        for (const row of part.rows) rows.set(row.id, row);
        order = part.order;
        next = part.next;
        last = part.rows.at(-1)?.list_position;
        if (!next) { requested = page + 1; break; }
      }
      return { id: workspace, title, rows, next, order, last, loaded: requested };
    };
    async function update() {
      if (!workspace) {
        const first = (await read('workspaces', { limit: 1 })).items[0];
        if (!first) return paint([], '', false);
        workspace = first.id;
      }
      let next = snapshot, saved;
      if (!checkpoints) {
        // Obtain a baseline before loading, so a commit during either read
        // is covered by the queued refresh, even across a topic switch.
        const windows = [{ scope: { kind: 'workspace', id: workspace } },
          { scope: { kind: 'actor', id: bootstrap.actor } }];
        const answer = await read('changes', { windows, limit });
        const baseline = windows.map(({ scope }, i) =>
          scopedChangesPage(answer.windows[i], bootstrap, scope).checkpoint);
        const [title, loaded] = await Promise.all([info(), pages('')]);
        next = { ...loaded, title };
        saved = baseline;
      } else {
        let cursors = checkpoints;
        const finished = [];
        let title = snapshot.title, renamed = false;
        while (cursors.length) {
          const windows = cursors.map(cursor => ({ scope: cursor.scope, cursor }));
          // Core needs a workspace to project private delivery/mark rows.
          // Supply a baseline only as context on actor-only continuations.
          // Never advance the completed workspace checkpoint past its window.
          if (!windows.some(window => window.scope.kind === 'workspace')) {
            windows.push({ scope: { kind: 'workspace', id: workspace } });
          }
          const answer = await read('changes', { windows, limit, project: true });
          const keys = [];
          cursors = [];
          for (const [i, { scope, cursor }] of windows.entries()) {
            const page = scopedChangesPage(answer.windows[i], bootstrap, scope, cursor);
            if (!cursor) continue;
            keys.push(...page.items);
            if (page.has_more) cursors.push(page.continuation);
            else finished.push(page.checkpoint);
          }
          renamed ||= keys.some(k => k.resource_kind === 'workspace' && k.resource_id === workspace);
          if (next) next = patch(next, answer, keys);
        }
        if (renamed) title = await info();
        if (!next) next = await pages(title);
        else if (next.title !== title) next = { ...next, title };
        saved = finished;
      }
      if (more && next.next) {
        requested = next.loaded + 1;
        next = await pages(next.title, next);
      }
      signal.throwIfAborted();
      checkpoints = saved;
      more = false;
      if (next !== snapshot) {
        snapshot = next;
        paint(arrangeItems([...next.rows.values()], next.order), next.title, !!next.next);
      }
    }
    const refresh = reloader(async () => {
      if (signal.aborted) return;
      busy(true);
      try {
        try { await update(); }
        catch (error) {
          if (signal.aborted || !['RESYNC_REQUIRED', 'VIEW_TOO_LARGE'].includes(readFailure(error).code)) throw error;
          checkpoints = null;
          await update();
        }
        if (!signal.aborted) failed(null);
      } catch (error) {
        if (!signal.aborted) failed(error);
      } finally {
        if (!signal.aborted) busy(false);
      }
    });
    return { controller, refresh, get id() { return workspace; },
      more() { more = true; return refresh(); } };
  }
  function clear() {
    current?.controller.abort();
    current = null;
    paint([], '', false);
  }
  return {
    clear,
    show(workspace) {
      if (current && (!workspace || current.id === workspace)) return;
      if (current) clear();
      current = start(workspace);
      return current.refresh();
    },
    refresh: () => current?.refresh(),
    more: () => current?.more(),
  };
}
