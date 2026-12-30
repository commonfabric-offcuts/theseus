import { completionTarget } from './wiki-completion.mjs';
// Addresses may open UI, never execute a record-changing menu command.
export const UI_MENU_KEYS = new Set(['reply', 'Move to topic…', 'Move dossier to a new topic', 'Edit', 'Start a topic from this', 'Add to pipeline', 'Start a new dossier']);
export const dossierMenuRoute = key => key === 'rename' ? { act: 'rename' } : { act: UI_MENU_KEYS.has(key) ? 'ui' : 'menu', choice: key };
export function menuRouteValid(route) {
  if (!route.act) return !route.choice;
  if (route.act === 'agent-ask') return route.kind === 'conversation' &&
    !route.member && !route.wait && Boolean(route.choice);
  if (['topic-rename', 'topic-settings', 'topic-write'].includes(route.act)) return route.kind === 'topic' && !route.message && !route.page && !route.at && !route.land && !route.choice;
  if (['wiki-tonight', 'wiki-page', 'wiki-deadline-fact', 'wiki-fact'].includes(route.act)) return route.kind === 'topic' &&
    !route.message && !route.page && !route.at && !route.land &&
    (route.act === 'wiki-page' ? /^[^:]+:[^:]+$/u.test(route.choice ?? '') : Boolean(route.choice));
  if (['schedule', 'cover-confirm', 'cover-failure'].includes(route.act)) return route.kind === 'topic' &&
    Boolean(route.message && route.choice) && route.land === 'dossier' && !route.at && !route.page;
  if (route.act === 'discussion-answer') return route.kind === 'topic' && Boolean(route.message) &&
    /^(fact|file):.+$/u.test(route.choice ?? '') && !route.land && !route.at && !route.page;
  if (route.act === 'wiki-run') return route.kind === 'topic' && !route.message && !route.page &&
    !route.at && !route.land && !route.wiki && !route.knowledge && Boolean(wikiRunTarget(route.choice));
  if (route.act === 'wiki-completion') return route.kind === 'topic' && !route.message && !route.page &&
    !route.at && !route.land && Boolean(completionTarget(route.choice));
  if (route.act === 'wiki-contested') return route.kind === 'topic' && !route.message && !route.page &&
    !route.at && !route.land && Boolean(contestedWikiTarget(route.choice));
  if (['onboarding', 'outcome-rename'].includes(route.act)) return route.kind === 'workspace' && !route.page && !route.choice;
  if (route.kind !== 'topic' || !route.message || route.land !== true) return false;
  return route.act === 'rename' && !route.choice || route.act === 'ui' && UI_MENU_KEYS.has(route.choice) || route.act === 'menu' && typeof route.choice === 'string' && route.choice.length > 0 && route.choice.length <= 200;
}

export function wikiRunTarget(choice) {
  try {
    const ids = JSON.parse(choice);
    if (Array.isArray(ids) && ids.length === 3 && Number.isSafeInteger(ids[2]) && ids[2] > 0 &&
        ids.slice(0, 2).every(id => typeof id === 'string' && /^[-a-zA-Z0-9_]+$/.test(id))) return ids;
  } catch { /* Invalid or partial link. */ }
  return null;
}

export function contestedWikiTarget(choice) {
  if (!choice) return null;
  try {
    const ids = JSON.parse(choice);
    const valid = value => typeof value === 'string' && /^[-a-zA-Z0-9_]+$/.test(value);
    if (Array.isArray(ids) && ids.length === 2 && valid(ids[0]) && (ids[1] === null || valid(ids[1]))) return ids;
  } catch { /* The generated route must carry both slots. */ }
  return null;
}
export function menuRouteHash(route) {
  return route.act ? '#' + new URLSearchParams({ act: route.act, ...(route.choice ? { choice: route.choice } : {}) }) : '';
}
export function menuRouteRead(url) {
  const params = new URLSearchParams(url.hash.slice(1));
  if (!params.has('act')) return {};
  if ([...params.keys()].some(key => !['act', 'choice'].includes(key)) || params.getAll('act').length !== 1 || params.getAll('choice').length > 1) return { act: 'invalid' };
  return { act: params.get('act'), ...(params.has('choice') ? { choice: params.get('choice') } : {}) };
}
// Consume before opening any UI. A reload or Back to this entry cannot repeat it.
export function consumeMenuRoute(route, win = window) {
  const url = new URL(win.location.href), current = menuRouteRead(url);
  if (!route.act || current.act !== route.act || current.choice !== route.choice) return false;
  url.hash = ''; win.history.replaceState(win.history.state, '', url.href);
  return true;
}
