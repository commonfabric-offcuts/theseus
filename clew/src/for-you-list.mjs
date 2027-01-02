// Each page recomputes the waiting set. An answer between pages can shift
// a cursor, or expose the next Ask in the same thread. Publish one complete
// walk only, with one fresh attempt if counts or thread identities drift.
export async function waitPages(read, workspace) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const items = [], cursors = new Set(), threads = new Set();
    let cursor, count, elsewhere, changed = false;
    do {
      const page = await read('for_you', { window: true, ...(workspace && { workspace_id: workspace }),
        ...(cursor != null && { cursor }) });
      count ??= page.count;
      elsewhere ??= page.elsewhere ?? 0;
      if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(elsewhere) || elsewhere < 0)
        throw Error('Invalid For you count.');
      if (count !== page.count || elsewhere !== (page.elsewhere ?? 0)) changed = true;
      for (const item of page.items) {
        if (!item.workspace_id || workspace && item.workspace_id !== workspace || !item.wait?.message_id)
          throw Error('Invalid For you row.');
        threads.add(item.root_id ?? item.wait.message_id);
        items.push(item);
      }
      cursor = page.next_cursor;
      if (cursor != null) {
        const key = JSON.stringify(cursor);
        if (!page.items.length || cursors.has(key)) throw Error('Invalid For you continuation.');
        cursors.add(key);
      }
    } while (!changed && cursor != null && items.length <= count);
    if (!changed && cursor == null && items.length === count && threads.size === count)
      return { items, total: count + elsewhere };
  }
  throw Error('For you changed while loading.');
}

// The server walks newest first. Reverse ties, then order by the time
// shown on the row (a reminder can return a much older question).
export function groupWaits(rows, workspace, rail) {
  const byOutcome = new Map();
  for (const row of [...rows].reverse()) {
    if (!byOutcome.has(row.outcome)) byOutcome.set(row.outcome, []);
    byOutcome.get(row.outcome).push(row);
  }
  const groups = new Map();
  for (const id of new Set([workspace, ...rail, ...byOutcome.keys()])) {
    const group = byOutcome.get(id);
    if (group) groups.set(id, group.sort((a, b) => a.when - b.when));
  }
  const first = groups.get(workspace)?.find(row => row.kind === 'ask') ?? groups.values().next().value?.[0];
  return { groups, first };
}
