// The full list and shelf pages share the rail’s cursors and row cache,
// so opening and closing this view never requests a second copy of a page.
export function renderOverview(doc, { title, total, groups, more, shelves }, ui) {
  const { element, text, link, pager, heading, reconcile } = ui;
  text(doc.getElementById('overview-title'), title);
  text(doc.getElementById('overview-path'), doc.getElementById('topic-path').textContent);
  text(doc.getElementById('thread-total'), total + (total === 1 ? ' thread' : ' threads'));

  const center = [], past = [];
  function thread(row, group) {
    const node = link(row, group, true);
    const preview = node.querySelector('p');
    if (row.count && row.preview) {
      const line = preview ?? doc.createElement('p');
      text(line, row.preview);
      if (!preview) node.append(line);
    } else preview?.remove();
    return node;
  }
  for (const { group, items } of groups) {
    const day = element('day:' + group, 'h4');
    text(day, group);
    center.push(day);
    for (const row of items) center.push(thread(row, 'Open'));
  }
  if (more) center.push(pager('Open', true));
  for (const { group, count, show, rows, more } of shelves) {
    past.push(heading(group, count, show, true));
    if (!show) continue;
    for (const row of rows) past.push(thread(row, group));
    if (more) past.push(pager(group, true));
  }
  reconcile(doc.getElementById('day-list'), center);
  reconcile(doc.getElementById('past-list'), past);
}

export async function listPage(read, topic, group, cursor, preview) {
  const open = group === 'Open', trash = group === 'Trash';
  const name = open ? 'topic_dossiers' : trash ? 'dossier_trash' : 'dossier_archive';
  const answer = await read(name, { topic_id: topic, limit: 24,
    ...(!open && !trash && { fold: group.toLowerCase() }), ...(cursor != null && { cursor }) });
  const next = answer.next_cursor;
  if (answer.topic_id !== topic || !Array.isArray(answer.items) || (!open && answer.items.length > 24) ||
      next != null && (JSON.stringify(next) === JSON.stringify(cursor) ||
        (trash ? !Number.isSafeInteger(next) || next < 1 : !Array.isArray(next))))
    throw Error('Could not confirm the thread list.');
  if (open) {
    if (!Array.isArray(answer.dossiers) || answer.dossiers.length > 24 || next != null && !answer.dossiers.length ||
        answer.items.some(item => item.topic_id !== topic))
      throw Error('Unexpected thread page.');
    return { rows: preview(answer), next };
  }
  const rows = answer.items.map(item => {
    const id = item.message_id;
    if (!id || typeof id !== 'string' || !trash && !!item.aside_done !== (group === 'Done'))
      throw Error('Unexpected thread.');
    const title = item.withheld || item.removal ? 'Thread' : item.title || item.name || item.excerpt || 'Thread';
    return { id, title, ms: item.activity_ms, count: item.unread ?? 0 };
  });
  // The two archived projections have no timestamp. Resolve the visible
  // roots in a single bounded read on expansion and retain only the dates.
  const ids = answer.items.filter(item => !item.withheld && !item.removal && !item.activity_ms)
    .map(item => item.message_id);
  if (ids.length) {
    const page = await read('topic_messages', { topic_id: topic, message_ids: ids });
    if (page.topic_id != null && page.topic_id !== topic ||
        page.items.some(item => !ids.includes(item.id) || item.topic_id != null && item.topic_id !== topic)) throw Error('Unexpected root.');
    const times = new Map(page.items.map(item => [item.id, item.sent_ms]));
    for (const row of rows) row.ms ??= times.get(row.id);
  }
  return { rows, next };
}
