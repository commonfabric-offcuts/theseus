const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function renderView({ host, view, items, hasMore, openFact, addSources }) {
  const doc = host.ownerDocument;
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  const canFindNext = view.order === 'date' || !hasMore || items.at(-1)?.date_ms < today;
  const next = canFindNext && items.reduce((nearest, item) => {
    if (item.kind === 'task' || item.date_ms < today) return nearest;
    if (!nearest || item.date_ms < nearest.date_ms ||
        (item.date_ms === nearest.date_ms && item.fact_id < nearest.fact_id)) return item;
    return nearest;
  }, null);
  const list = doc.createElement('ol');
  list.className = 'wiki-timeline';
  for (const item of items) {
    const row = doc.createElement('li');
    const task = item.kind === 'task';
    const status = (task ? item.done_ms != null : item.date_ms < today) ? 'done' :
      task ? 'task' : item === next ? 'next' : 'later';
    row.dataset.timelineStatus = status;
    const marker = doc.createElement('span');
    marker.className = 'wiki-timeline-marker';
    marker.setAttribute('aria-hidden', 'true');
    const words = doc.createElement('div');
    const fact = doc.createElement('button');
    fact.type = 'button';
    fact.className = 'wiki-timeline-fact';
    fact.dataset.factId = item.fact_id;
    fact.textContent = item.value ?? item.words;
    fact.onclick = () => openFact(item.fact_id, fact);
    words.append(fact);
    if (item.sources?.length) {
      const sources = doc.createElement('div');
      sources.className = 'wiki-timeline-sources';
      addSources(sources, item.sources);
      words.append(sources);
    }
    const when = doc.createElement('div');
    when.className = 'wiki-timeline-when';
    const time = doc.createElement('time');
    const timestamp = new Date(item.date_ms);
    if (Number.isFinite(timestamp.getTime())) {
      time.dateTime = timestamp.toISOString().split('T')[0];
      time.textContent = date.format(timestamp);
    } else time.textContent = 'Date unavailable';
    const tag = doc.createElement('span');
    tag.textContent = status;
    when.append(time, tag);
    row.append(marker, words, when);
    list.append(row);
  }
  host.replaceChildren(list);
  if (!items.length) {
    const empty = doc.createElement('p');
    empty.className = 'knowledge-status';
    empty.textContent = 'No dated facts or tasks match this view.';
    host.append(empty);
  }
}
