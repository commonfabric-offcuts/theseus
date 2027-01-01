// One projection for the authenticated reader's current outcome. Visits can
// come and go while this read is in flight. Only changing outcomes, losing
// access or ending the session can retire it.
import { checkedView, readFailure, scopedChangesPage } from '../../web/freshness.mjs';
import { reloader } from '../../web/live.mjs';
import { folderState, folderTree, outlineRows } from './folders.mjs';
import { orderOf } from '../../web/outline-order.mjs';

const valid = (row, workspace) => row?.workspace_id === workspace &&
  typeof row.id === 'string' && row.id && typeof row.title === 'string';

async function topicPage(read, workspace, limit, cursor, folder, selected, flat) {
  const args = { workspace_id: workspace, limit, ...(cursor && { cursor }) };
  const page = await read('workspace_topics', flat ? args : { ...args, order_scope: 'level',
    ...(folder ? { folder_id: folder } : { scope: 'root' }),
    ...(!folder && !cursor && selected && { selected_topic_id: selected }) });
  // Match the existing outline. A partial folder tree would hide every
  // topic in an omitted folder. Fall back to the complete, flat projection.
  if (!flat && !folder && !cursor && page.folders_truncated)
    return topicPage(read, workspace, limit, cursor, folder, selected, true);
  const rows = [page.conversation_topic, ...page.items].filter(item => valid(item, workspace));
  if (page.next_cursor != null && (!page.next_cursor || typeof page.next_cursor !== 'string' ||
      page.next_cursor === cursor || !page.items.length)) throw Error('Invalid topic continuation.');
  return { rows, next: page.next_cursor, order: orderOf(page, true),
    folders: flat ? [] : page.folders, flat, selected: page.selected_home };
}

// Core projects changed rows in the same snapshot as the workspace and
// private checkpoints. A post changes the badges, not the list order.
// Re-read a page for membership/order changes or a private wait without
// a projection. Unrelated work and notebook changes only advance cursors.
function patch(snapshot, answer, keys) {
  const levels = new Map(snapshot.levels), changed = new Set();
  for (const row of answer.topics) {
    if (!valid(row, snapshot.id)) throw Error('Invalid topic update.');
    let found = false;
    for (const [id, page] of levels) {
      const old = page.rows.get(row.id);
      if (!old) continue;
      if (row.list_position !== old.list_position || 'home' in row && row.home !== old.home ||
          row.archived || row.state === 'done') return null;
      found = true;
      if (page === snapshot.levels.get(id)) levels.set(id, { ...page, rows: new Map(page.rows) });
      // Changes omit the personal folder placement. Only a folder event
      // or a fresh level page can invalidate the saved home and aliases.
      levels.get(id).rows.set(row.id, { ...old, ...row });
    }
    if (!found && row.kind !== 'conversation' && !row.archived && row.state !== 'done') {
      const home = levels.get(row.home ?? null);
      if (home && (!home.next || row.list_position >= home.last)) return null;
    }
    changed.add(row.id);
  }
  for (const { resource_kind: kind, resource_id: id } of keys) {
    if (kind === 'folder' || kind === 'topic_order' && id === snapshot.id) return null;
    if (['waiting', 'whisper', 'topic'].includes(kind) && !changed.has(id) &&
        [...levels.values()].some(page => page.rows.has(id))) return null;
  }
  return changed.size ? { ...snapshot, levels } : snapshot;
}

export function topicList({ api, bootstrap, paint, failed, busy, changes, selected, first, lookup,
  folders = folderState(bootstrap, () => window.sessionStorage) }) {
  const limit = Math.min(30, bootstrap.limits.page_max);
  // Keep only recently visited outcomes in this session. Revalidate both
  // scopes before showing any saved rows, even when Back was immediate.
  const recent = new Map();
  let current;
  function start(workspace) {
    const controller = new AbortController(), { signal } = controller;
    const read = async (name, args) => {
      const answer = await api.view(name, args, { signal, readClass: 'background' });
      signal.throwIfAborted();
      return checkedView(answer, bootstrap.instance_id);
    };
    let { snapshot, checkpoints } = recent.get(workspace) ?? {};
    let more, disclosure = 0, painted = false, retry;
    signal.addEventListener('abort', () => clearTimeout(retry), { once: true });
    const requested = new Map(), openings = new Set();
    if (snapshot) {
      disclosure = snapshot.disclosure + 1;
      for (const [id, page] of snapshot.levels) requested.set(id, page.loaded);
    }
    const info = async () => {
      // The directory already loads outcome names and conversation IDs.
      // Reuse it on opening so the pinned row costs no extra request.
      const listed = !checkpoints && await lookup?.(workspace);
      signal.throwIfAborted();
      const found = listed || (await read('workspace', { workspace_id: workspace })).workspace;
      if (found?.id !== workspace || typeof found.title !== 'string') throw Error('Invalid outcome.');
      // Conversation is separate from the ordinary open list. Keep Build
      // topics and folder ordering in the unfiltered level pages.
      let conversation;
      if (found.conversation_id) {
        const page = await read('workspace_topics', { workspace_id: workspace, build: false, limit: 1 });
        conversation = page.conversation_topic;
        if (!valid(conversation, workspace) || conversation.kind !== 'conversation' ||
            conversation.id !== found.conversation_id) throw Error('Invalid conversation.');
      }
      return { title: found.title, conversation };
    };
    const pages = async (id, previous) => {
      const rows = new Map(previous?.rows);
      let next = previous?.next, order, last, root = previous?.root, loaded = previous?.loaded ?? 0;
      const count = requested.get(id) ?? 1;
      do {
        const part = await topicPage(read, workspace, limit, next, id, selected?.(), root?.flat ?? false);
        if (!loaded) root = part;
        for (const row of part.rows) rows.set(row.id, row);
        order = part.order;
        next = part.next;
        last = part.rows.at(-1)?.list_position;
        loaded++;
      } while (next && loaded < count);
      requested.set(id, loaded);
      return { rows, next, order, last, loaded, root };
    };
    async function roots() {
      const page = await pages(null);
      const { folders: rows = [], selected: home } = page.root;
      return { id: workspace, tree: folderTree(rows), names: new Map(rows.map(row => [row.id, row])), home,
        levels: new Map([[null, page]]) };
    }
    async function initial() {
      const [{ title, conversation }, loaded] = await Promise.all([info(), roots()]);
      if (conversation) loaded.levels.get(null).rows.set(conversation.id, conversation);
      return { ...loaded, title };
    }
    async function expand(next, id = null) {
      for (const row of next.tree.get(id)) {
        if (!folders.open(row.id)) continue;
        if (!next.levels.has(row.id)) next.levels.set(row.id, await pages(row.id));
        await expand(next, row.id);
      }
    }
    async function update() {
      if (!workspace) {
        const choice = first ? await first() : (await read('workspaces', { limit: 1 })).items[0];
        signal.throwIfAborted();
        if (!choice) return paint([], '', false);
        workspace = choice.id;
      }
      let next = snapshot, saved;
      const observed = [];
      if (!checkpoints) {
        // Obtain a baseline before loading, so a commit during either read
        // is covered by the queued refresh, even across a topic switch.
        const windows = [{ scope: { kind: 'workspace', id: workspace } },
          { scope: { kind: 'actor', id: bootstrap.actor } }];
        const answer = await read('changes', { windows, limit });
        const baseline = windows.map(({ scope }, i) =>
          scopedChangesPage(answer.windows[i], bootstrap, scope).checkpoint);
        next = await initial();
        saved = baseline;
      } else {
        let cursors = checkpoints;
        const finished = [];
        let renamed = false;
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
          observed.push(...keys);
          renamed ||= keys.some(k => k.resource_kind === 'workspace' && k.resource_id === workspace);
          if (next) next = patch(next, answer, keys);
        }
        if (!next || renamed) next = await initial();
        saved = finished;
      }
      const requestedMore = more;
      const revision = disclosure;
      const page = next.levels.get(requestedMore);
      if (page?.next || next.disclosure !== revision) {
        next = { ...next, disclosure: revision, levels: new Map(next.levels) };
        if (page?.next) next.levels.set(requestedMore, await pages(requestedMore, page));
        await expand(next);
      }
      signal.throwIfAborted();
      if (revision !== disclosure) return;
      openings.clear();
      changes?.(observed);
      checkpoints = saved;
      if (more === requestedMore) more = undefined;
      recent.delete(workspace);
      recent.set(workspace, { snapshot: next, checkpoints });
      if (recent.size > 4) recent.delete(recent.keys().next().value);
      if (!painted || next !== snapshot) {
        painted = true;
        snapshot = next;
        present();
      }
    }
    function present() {
      const items = outlineRows(snapshot.tree, snapshot.levels, folders);
      for (const item of items) if (item.unloaded && openings.has(item.folder.id)) item.loading = true;
      const conversation = items.find(row => row.kind === 'conversation');
      if (conversation) {
        items.splice(items.indexOf(conversation), 1);
        items.unshift({ ...conversation, title: 'Conversation' });
      }
      paint(items, snapshot.title, !!snapshot.levels.get(null).next);
      return items.some(item => item.unloaded);
    }
    const refresh = reloader(async () => {
      if (signal.aborted) return;
      clearTimeout(retry);
      const revision = disclosure;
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
        if (!signal.aborted) {
          // A newer toggle already queued another pass for all open folders.
          const transient = readFailure(error).kind === 'retry';
          if (revision !== disclosure && transient) return;
          if (revision === disclosure) openings.clear();
          const missing = painted && snapshot.disclosure !== disclosure && present();
          // Only a transient failure of an unfinished opening needs a
          // wake-up. Another refresh, a close or a new visit supersedes it.
          if (missing && transient) retry = setTimeout(refresh, 3000);
          else failed(error);
        }
      } finally {
        if (!signal.aborted) busy(false);
      }
    });
    return { controller, refresh, get id() { return workspace; },
      get names() { return painted ? snapshot.names : null; },
      path(id) {
        if (!snapshot) return '';
        let home = snapshot.home?.topic_id === id ? snapshot.home.home : null;
        for (const level of snapshot.levels.values()) {
          if (level.rows.has(id)) {
            home = level.rows.get(id).home;
            break;
          }
        }
        const path = [];
        // Parent links were validated by folderTree, including the depth cap.
        for (let row = snapshot.names.get(home); row; row = snapshot.names.get(row.parent_id)) path.unshift(row.name);
        return [snapshot.title, ...path].join(' / ');
      },
      more(id) { more = id; return refresh(); },
      toggle(id) {
        if (!snapshot?.tree.has(id)) return;
        const open = !folders.open(id);
        folders.set(id, open);
        if (open) openings.add(id);
        else openings.delete(id);
        disclosure++;
        // Show the turn immediately. The revision check above prevents a
        // held level from replacing a closed folder's badge on arrival.
        if (painted) present();
        return refresh();
      } };
  }
  function retire() {
    current?.controller.abort();
    current = null;
    paint([], '', false);
  }
  return {
    clear() { recent.clear(); retire(); },
    show(workspace) {
      if (current && (!workspace || current.id === workspace)) return;
      if (current) retire();
      current = start(workspace);
      return current.refresh();
    },
    path: id => current?.path(id) ?? '',
    refresh: () => current?.refresh(),
    more: (id = null) => current?.more(id),
    toggle: id => current?.toggle(id),
    get id() { return current?.id; },
    get names() { return current?.names; },
  };
}
