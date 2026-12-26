import { comingWhen } from './coming-up-clock.mjs';
import { glyph } from './glyphs.mjs';
import { followPlainLink, routeHref, topicTarget, topicWikiTarget } from './topic-navigation.mjs';

export function comingDestination({ kind, topic_id, target }) {
  if (kind === 'action' && target.root_id && target.action_id) return { ...topicTarget(topic_id, target.root_id),
    land: 'dossier', act: 'schedule', choice: target.action_id };
  if ((kind === 'wiki' || kind === 'research') && target.wiki_id) return topicWikiTarget(topic_id, target.wiki_id);
  if (kind === 'snooze' && target.message_id && ['preview', 'ask'].includes(target.snooze_kind)) return { ...topicTarget(topic_id, target.message_id),
    land: target.snooze_kind === 'preview' ? 'preview' : 'question' };
}

function where(item) {
  if (item.kind === 'snooze') return item.target.snooze_kind === 'preview' ? 'to accept' : 'snoozed ask';
  return item.kind === 'action' ? 'cover action' : item.kind + ' run';
}

// Only the visible Wheelhouse reads a scope. The rail never calls this.
export async function readComingUp({ read, workspaceId, topicId }) {
  // A topic may share its ID with an outcome or even be named "reader".
  const scope = workspaceId ? { kind: 'workspace', id: workspaceId } : { kind: 'topic', id: topicId };
  const result = await read('coming_up', { scope, limit: 3 });
  if (!Array.isArray(result?.items) || !result.items.length || !Number.isSafeInteger(result.total) ||
      result.total < result.items.length) return null;
  const rows = [];
  for (const item of result.items.slice(0, 3)) {
    if (!item?.target || !item.topic_id || typeof item.what !== 'string' || !item.what ||
        !Number.isSafeInteger(item.next_ms) || Math.abs(item.next_ms) > 8.64e15 ||
        (workspaceId ? item.workspace_id !== workspaceId : item.topic_id !== topicId)) return null;
    const route = comingDestination(item);
    if (!route) return null;
    rows.push({ item, route, href: routeHref(route), when: comingWhen(item) });
  }
  return { rows, total: result.total };
}

export function paintComingUp(section, { rows, total }, node, { workspaceId, current, openDestination, openComingUp }) {
  const heading = 'Coming up' + (workspaceId ? ' · ' + total : '');
  section.append(node('h4', 'wh-label', heading));
  for (const { item, route, href, when } of rows) {
    const row = node('a', 'wh-moving-row wh-upcoming-row');
    row.href = href;
    row.dataset.whFocus = 'coming:' + href;
    const words = node('span', 'wh-upcoming-what');
    if (workspaceId) words.append(node('strong', '', item.topic_title), ' · ');
    // Core prefixes a snooze with the author's ID. The question itself
    // needs the limited space here, especially beside the phone chip.
    const ask = item.kind === 'snooze' && item.target.snooze_kind === 'ask';
    words.append(ask ? item.what.replace(/^[^:]+: /u, '') : item.what);
    words.title = words.textContent;
    row.append(glyph('clock', section.ownerDocument, 12), node('span', 'wh-upcoming-when', when),
      words, node('span', 'wh-upcoming-where', where(item)));
    row.onclick = event => followPlainLink(event, () => {
      if (current() && row.isConnected) return openDestination(route, item.topic_title, row);
    });
    section.append(row);
  }
  if (total > 3) {
    const more = node('button', 'wh-more wh-upcoming-more', (total - 3) + ' more in For you ›');
    more.type = 'button';
    more.dataset.whFocus = 'coming-more';
    more.onclick = event => { if (current() && more.isConnected) openComingUp(more, event?.detail === 0); };
    section.append(more);
  }
  section.hidden = false;
}
