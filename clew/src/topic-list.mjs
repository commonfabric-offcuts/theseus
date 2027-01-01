// One projection for the authenticated reader's current outcome. Visits can
// come and go while this read is in flight. Only changing outcomes, losing
// access or ending the session can retire it.
import { checkedView, readFailure, scopedChangesPage } from '../../web/freshness.mjs';
import { reloader } from '../../web/live.mjs';
import { refreshQueue } from './refresh.mjs';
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

export function topicList({ api, refreshes = refreshQueue(api), bootstrap, paint, failed, busy, changes, selected, first, lookup,
  folders = folderState(bootstrap, () => window.sessionStorage) }) {
  const limit = Math.min(30, bootstrap.limits.page_max);
  // Keep only recently visited outcomes in this session. Revalidate both
  // scopes before showing any saved rows, even when Back was immediate.
  const recent = new Map();
  let current;
  function start(workspace) {
    let pass, refresh, pending = [], behind = false, warning = null, pressing;
    const lifetime = new AbortController();
    const owner = refreshes.owner(lifetime.signal, error => {
      warning = error;
      busy(true, !pressing, pressing);
      failed(error);
    });
    let { snapshot, checkpoints } = recent.get(workspace) ?? {};
    let disclosure = 0, painted = false;
    const requested = new Map();
    if (snapshot) {
      disclosure = snapshot.disclosure + 1;
      for (const [id, page] of snapshot.levels) requested.set(id, page.loaded);
    }
    const info = async (read, signal) => {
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
    const pages = async (read, id, previous) => {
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
      return { rows, next, order, last, loaded, root };
    };
    async function roots(read) {
      const page = await pages(read, null);
      const { folders: rows = [], selected: home } = page.root;
      return { id: workspace, tree: folderTree(rows), names: new Map(rows.map(row => [row.id, row])), home,
        levels: new Map([[null, page]]) };
    }
    async function initial(read, signal) {
      // Once painted, keep one outstanding turn for this list even
      // when a projection needs rebuilding. Keep first load parallel.
      const [{ title, conversation }, loaded] = painted ? [await info(read, signal), await roots(read)] :
        await Promise.all([info(read, signal), roots(read)]);
      if (conversation) loaded.levels.get(null).rows.set(conversation.id, conversation);
      return { ...loaded, title };
    }
    async function expand(read, next, id = null) {
      for (const row of next.tree.get(id)) {
        if (!folders.open(row.id)) continue;
        if (!next.levels.has(row.id)) next.levels.set(row.id, await pages(read, row.id));
        await expand(read, next, row.id);
      }
    }
    async function update(read, signal, manual) {
      if (!workspace) {
        const choice = first ? await first() : (await read('workspaces', { limit: 1 })).items[0];
        signal.throwIfAborted();
        if (!choice) return paint([], '', false);
        workspace = choice.id;
      }
      let next = snapshot, saved;
      const observed = [];
      if (manual && checkpoints) {
        // Read just the requested page from the last confirmed outline.
        // The interrupted passive check must still cover both cursors.
        saved = checkpoints;
      } else if (!checkpoints) {
        // Obtain a baseline before loading, so a commit during either read
        // is covered by the queued refresh, even across a topic switch.
        const windows = [{ scope: { kind: 'workspace', id: workspace } },
          { scope: { kind: 'actor', id: bootstrap.actor } }];
        const answer = await read('changes', { windows, limit });
        const baseline = windows.map(({ scope }, i) =>
          scopedChangesPage(answer.windows[i], bootstrap, scope).checkpoint);
        next = await initial(read, signal);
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
        if (!next || renamed) next = await initial(read, signal);
        saved = finished;
      }
      const revision = disclosure;
      if (pending.length || next.disclosure !== revision) {
        next = { ...next, disclosure: revision, levels: new Map(next.levels) };
        await expand(read, next);
        for (const { more } of pending) {
          if (more === undefined) continue;
          const page = next.levels.get(more);
          if (page?.next) next.levels.set(more, await pages(read, more, page));
        }
      }
      signal.throwIfAborted();
      if (revision !== disclosure) return;
      if (!manual) changes?.(observed);
      checkpoints = saved;
      pending = [];
      if (snapshot !== next) {
        for (const [id, page] of next.levels) requested.set(id, page.loaded);
      }
      recent.delete(workspace);
      recent.set(workspace, { snapshot: next, checkpoints });
      if (recent.size > 4) recent.delete(recent.keys().next().value);
      if (!painted || next !== snapshot) {
        painted = true;
        snapshot = next;
        draw();
      }
    }
    function draw() {
      const items = outlineRows(snapshot.tree, snapshot.levels, folders);
      const conversation = items.find(row => row.kind === 'conversation');
      if (conversation) {
        items.splice(items.indexOf(conversation), 1);
        items.unshift({ ...conversation, title: 'Conversation' });
      }
      paint(items, snapshot.title, !!snapshot.levels.get(null).next);
    }
    // Retire the old turn even if transport is slow to settle. A press
    // does not advance cursors. Resume an interrupted check together
    // with any arrivals during the press in one passive follow-up.
    function replace(actions) {
      pass?.abort();
      pass = new AbortController();
      const { signal } = pass;
      const background = owner.forPass(signal);
      refresh = reloader(async () => {
        if (signal.aborted) return;
        const manual = pressing = actions;
        actions = null;
        const options = manual ? { signal, readClass: 'foreground' } :
          painted ? background : { signal, readClass: 'background' };
        const read = async (name, args) => {
          signal.throwIfAborted();
          const answer = await api.view(name, args, options);
          signal.throwIfAborted();
          return checkedView(answer, bootstrap.instance_id);
        };
        if (!manual) behind = true;
        busy(true, !manual && (!!warning || pending.length > 0), manual);
        try {
          try { await update(read, signal, manual); }
          catch (error) {
            if (signal.aborted || !['RESYNC_REQUIRED', 'VIEW_TOO_LARGE'].includes(readFailure(error).code)) throw error;
            checkpoints = null;
            await update(read, signal);
          }
          if (!signal.aborted) {
            if (!manual) {
              behind = false;
              warning = null;
            } else if (behind) void refresh();
            failed(warning);
          }
        } catch (error) {
          if (!signal.aborted) failed(error);
        } finally {
          if (!signal.aborted) {
            if (!manual) owner.finish();
            pressing = null;
            busy(false);
          }
        }
      });
    }
    function press(action) {
      // Keep independent presses until the whole projection is confirmed.
      if (action && !pending.some(row => row.folder === action.folder && row.more === action.more)) {
        pending = [...pending, action];
      }
      replace(pending);
      return refresh();
    }
    replace();
    return { retire() { pass.abort(); lifetime.abort(); }, refresh: () => refresh(), get id() { return workspace; },
      retry: () => pending.length ? press() : refreshes.retry(pass.signal) || refresh(),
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
      more(id) { return press({ more: id }); },
      toggle(id) {
        if (!painted || !snapshot.names.has(id)) return;
        const opening = !folders.open(id);
        folders.set(id, opening);
        draw();
        if (opening) {
          disclosure++;
          return press({ folder: id });
        }
        // A close is entirely local. A late response for this branch
        // must not repopulate its rows or leave a spurious Retry.
        const remaining = pending.filter(action => {
          let target = action.folder ?? action.more;
          while (target && target !== id) target = snapshot.names.get(target)?.parent_id;
          return target !== id;
        });
        if (remaining.length === pending.length) return;
        pending = remaining;
        if (pending.length) return press();
        replace();
        pressing = null;
        busy(false);
        failed(warning);
        if (behind) {
          const resume = refresh;
          queueMicrotask(() => { if (resume === refresh) void resume(); });
        }
      } };
  }
  function retire() {
    current?.retire();
    failed(null);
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
    retry: () => current?.retry(),
    more: (id = null) => current?.more(id),
    toggle: id => current?.toggle(id),
    get id() { return current?.id; },
    get names() { return current?.names; },
  };
}
