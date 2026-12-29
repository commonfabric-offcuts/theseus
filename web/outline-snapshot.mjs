// A tab's last confirmed outline is a paint aid. Core still owns the lists,
// access, ordering and continuation reads (docs/rails.md).
import { bindingOf } from './freshness.mjs';
import { TopicPages, WorkspacePages, TOPIC_LISTS } from './topic-navigation.mjs';
import { validFolderTree } from './outline-folders.mjs';
import { entriesOf } from './outline-order.mjs';

const storageKey = 'aim-next.outline-snapshot.v1';
const maxUnits = 1024 * 1024;

export function outlineSnapshotKey(bootstrap, marker) {
  const values = Object.values(bindingOf(bootstrap));
  if (!values.every(value => typeof value === 'string' && value) ||
      marker?.pending || (bootstrap.person && (!marker ||
        typeof bootstrap.outline_session !== 'string' || !bootstrap.outline_session))) return null;
  return JSON.stringify([...values, bootstrap.outline_session ?? null, marker?.value ?? null]);
}

// A release can change the list version between a press and its arrival.
// Only identify the tab here. Restoring rows still requires every check below.
export function savedOutlineKey(storage) {
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw || raw.length > maxUnits) return null;
    const saved = JSON.parse(raw);
    return typeof saved?.key === 'string' && Array.isArray(saved.topics) ? saved.key : null;
  } catch { return null; }
}

export function clearOutlineSnapshot(storage) {
  try { storage?.removeItem(storageKey); } catch { /* no accessible tab storage */ }
}

export function writeOutlineSnapshot(storage, key, version, snapshot) {
  if (!storage || !key || typeof version !== 'string' || !version) return;
  try {
    const saved = JSON.stringify({ ...snapshot, key, version });
    if (saved.length <= maxUnits) storage.setItem(storageKey, saved);
    else clearOutlineSnapshot(storage);
  } catch { clearOutlineSnapshot(storage); }
}

export function snapshotPage(pages) {
  const row = item => {
    const copy = { ...item };
    delete copy.latest_message;
    return copy;
  };
  const order = pages.order?.level
    ? { entries: entriesOf(pages.order.ids), revision: pages.order.revision }
    : pages.order;
  return {
    instance_id: pages.instanceId, items: [...pages.loaded.values()].map(row), next_cursor: pages.next,
    ...(order ? { order } : {}),
    ...(pages.groups ? { groups: pages.groups } : {}),
    ...(pages.outlineScope ? { outline_scope: pages.outlineScope } : {}),
    ...(pages.outlineScope === 'root' && pages.list === 'active' && pages.folders ? { folders: pages.folders } : {}),
    ...(pages.conversation ? { conversation_topic: row(pages.conversation) } : {}),
  };
}

export function readOutlineSnapshot(storage, key, instance, version) {
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw) return null;
    if (!key || typeof version !== 'string' || !version || raw.length > maxUnits) throw Error('Outline snapshot is unavailable.');
    const saved = JSON.parse(raw);
    if (saved.key !== key || saved.version !== version || !Array.isArray(saved.topics)) throw Error('Outline snapshot does not match.');
    const outcomes = new WorkspacePages(instance);
    outcomes.accept(saved.outcomes);
    const topics = new Map();
    for (const { id, name, page, readAt } of saved.topics) {
      if (!outcomes.loaded.has(id) || !Object.hasOwn(TOPIC_LISTS, name) ||
          !Number.isSafeInteger(readAt) || readAt < 0) throw Error('Invalid saved topic list.');
      if (page.outline_scope !== undefined && !['root', 'flat'].includes(page.outline_scope) ||
          (page.folders !== undefined || page.outline_scope === 'root' && name === 'active') &&
          (name !== 'active' || page.outline_scope !== 'root' || !validFolderTree(page.folders)))
        throw Error('Invalid saved folder tree.');
      const pages = new TopicPages(instance, id, null, name, true);
      pages.accept(page);
      pages.readAt = readAt;
      let lists = topics.get(id);
      if (!lists) { lists = new Map(); topics.set(id, lists); }
      if (lists.has(name)) throw Error('Duplicate saved topic list.');
      lists.set(name, pages);
    }
    const scrollTop = Number.isFinite(saved.scrollTop) && saved.scrollTop >= 0 ? saved.scrollTop : null;
    return { outcomes, topics, dossiers: saved.dossiers, pages: saved.pages, scrollTop };
  } catch {
    clearOutlineSnapshot(storage);
    return null;
  }
}
