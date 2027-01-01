import { placeLevel, rowKey } from '../../web/outline-order.mjs';

// Same tab, reader, key and schema as Opened in web/outline-rail.mjs.
// A failed storage write still changes the open folders in this tab.
export function folderState(bootstrap, tab) {
  const key = 'aim-next.folder-open.' + JSON.stringify([bootstrap.instance_id, bootstrap.actor]);
  let every = null;
  const marks = new Map();
  try {
    const saved = JSON.parse(tab().getItem(key) ?? '{}');
    const wrapped = saved?.marks && typeof saved.marks === 'object' && !Array.isArray(saved.marks);
    if (wrapped && typeof saved.every === 'boolean') every = saved.every;
    for (const [id, open] of Object.entries(wrapped ? saved.marks : saved)) {
      if (typeof open === 'boolean') marks.set(id, open);
    }
  } catch { /* No saved disclosure. */ }
  return {
    open: id => marks.get(id) ?? every ?? false,
    set(id, open) {
      marks.set(id, open);
      try { tab().setItem(key, JSON.stringify({ every, marks: Object.fromEntries(marks) })); }
      catch { /* Storage can be full or disabled. */ }
    },
  };
}

export function folderTree(rows) {
  const tree = new Map([[null, []]]);
  const depth = new Map([[null, 0]]);
  for (const row of rows) {
    if (!row?.id || typeof row.id !== 'string' || typeof row.name !== 'string' ||
        tree.has(row.id) || !tree.has(row.parent_id) || depth.get(row.parent_id) >= 8) {
      throw Error('Invalid folder tree.');
    }
    tree.get(row.parent_id).push(row);
    tree.set(row.id, []);
    depth.set(row.id, depth.get(row.parent_id) + 1);
  }
  return tree;
}

// A topic may have a home and aliases. Keep the containing level in each
// row's identity. The Core rank distinguishes even identical folder/topic IDs.
export function outlineRows(tree, levels, state) {
  const items = [];
  function append(id, depth) {
    const page = levels.get(id);
    if (!page) return;
    const folders = new Map(tree.get(id).map(row => [rowKey('folder', row.id), row]));
    const topics = new Map([...page.rows].map(([key, item]) => [rowKey('topic', key), item]));
    const saved = page.order?.ids ?? [];
    const order = page.order?.level ? saved : saved.map(key => rowKey('topic', key));
    for (const key of placeLevel([...folders.keys()], [...topics.keys()], order)) {
      const folder = folders.get(key);
      if (folder) {
        const expanded = state.open(folder.id);
        items.push({ folder, expanded, depth, ...(expanded && !levels.has(folder.id) && { unloaded: true }) });
        if (expanded) append(folder.id, depth + 1);
      } else {
        const row = topics.get(key);
        items.push(id === null ? row : { ...row, parentFolder: id, depth });
      }
    }
    if (id && page.next) items.push({ more: id, depth });
  }
  append(null, 0);
  return items;
}
