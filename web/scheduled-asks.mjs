import { glyph } from './glyphs.mjs';
import { linkNode } from './links.mjs';
import { followPlainLink, routeHref, topicTarget, topicWikiTarget } from './topic-navigation.mjs';
import { foldHeading } from './for-you-fold.mjs';

function destination({ topic_id, root_id, action_id, wiki_id, run_ask_id, run_ms }) {
  if (run_ask_id) return { ...topicTarget(topic_id), act: 'wiki-run', choice: JSON.stringify([wiki_id, run_ask_id, run_ms]) };
  if (wiki_id) return topicWikiTarget(topic_id, wiki_id);
  return { ...topicTarget(topic_id, root_id), land: 'dossier', act: 'schedule', choice: action_id };
}

export function scheduledHero(doc, info, open) {
  const link = (title, target) => {
    const route = destination(target);
    if (!open) return linkNode(doc, title, { route, written: true });
    const anchor = doc.createElement('a');
    anchor.href = routeHref(route);
    anchor.textContent = title;
    anchor.onclick = event => followPlainLink(event, () => open(route, anchor));
    return anchor;
  };
  const action = info.kind === 'action';
  const box = doc.createElement('div'), detail = doc.createElement('span');
  box.className = 'scheduled-ask';
  const source = link(info.source_title + ' ›', info.source_target);
  source.className = 'scheduled-source';
  detail.textContent = info.what_ran;
  const label = action ? 'Open the action ›' : info.kind === 'missed' ? 'Open the wiki ›' : 'See what changed ›';
  const pill = link(label, info.changes_target);
  pill.className = 'scheduled-changes';
  box.append(glyph(action ? 'clock' : 'knowledge', doc, 14), source, detail, pill);
  return box;
}

// Keep actual rows as direct list children. The window reconciles them by
// identity so a refresh cannot unmount a live editor or a pressed choice.
export function scheduleGroup(host, rows, ordered) {
  const asks = [], notices = [], titles = new Set();
  let count = 0, results = 0;
  for (const row of rows) {
    const { wait, action_notice } = row.item;
    if (!wait?.scheduled && !action_notice) continue;
    (action_notice ? notices : asks).push(row.element);
    if (!host.showsRow(row)) continue;
    if (action_notice) results++;
    else {
      titles.add(wait.scheduled.source_title);
      if (!row.scheduledWaitGone && !row.result && !host.answeredRow(row.item)) count++;
    }
  }
  if (!titles.size && !results) {
    // Keep hidden rows mounted across scope changes, including any live draft.
    ordered.push(...asks, ...notices);
    return false;
  }
  if (!titles.size) {
    for (const row of rows) {
      const name = row.item.action_notice?.text;
      if (name && host.showsRow(row)) titles.add(name);
    }
  }
  if (!host.schedules) {
    const group = host.schedules = foldHeading(host.doc, host.heightKey + ':schedules', () => host.paint());
    group.summary = host.doc.createElement('div');
    group.summary.className = 'for-you-schedule-summary';
    group.heading.classList.add('for-you-schedules');
  }
  const { heading, toggle, summary, folded } = host.schedules;
  if (host.cursor != null && host.loadedWorkspace === host.readWorkspace()) {
    const topic = host.answerTopic();
    if (!topic) count = Math.max(count, host.scheduledCount ?? 0);
    else if (host.scheduledTopic === topic) count = Math.max(count, host.scheduledTopicCount ?? 0);
  }
  toggle.textContent = 'From schedules · ' + count;
  if (results) titles.add(results + (results === 1 ? ' result' : ' results'));
  summary.textContent = [...titles].join(' · ');
  summary.hidden = !folded;
  ordered.push(heading, summary, ...asks, ...notices);
  return folded;
}
