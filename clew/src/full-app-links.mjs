import { parseRoute } from '../../web/topic-navigation.mjs';
import { menuRouteHash } from '../../web/menu-route.mjs';

// Clew has its own home, outcome summaries and thread windows. Keep ordinary
// topics, messages and threads here. Let the full app interpret its other routes.
export function fullAppPath(url) {
  if (!url.search || url.username || url.password || !['/', '/clew/', '/clew'].includes(url.pathname)) return null;
  let route;
  try { route = parseRoute(url); }
  catch {
    // A bad Notebook address should get the full app’s error rather than
    // silently opening the enclosing topic. Clew-only queries stay here.
    return url.searchParams.has('page') ? '/' + url.search : null;
  }
  if (route.kind === 'root' || (route.kind === 'topic' &&
      Object.keys(route).every(key => ['kind', 'id', 'message', 'at', 'land', 'starRoot'].includes(key)))) return null;
  // Forward only validated action fragments, never Clew's private window ticket.
  return '/' + url.search + menuRouteHash(route);
}

export function fullAppLink(link) {
  return link.origin === link.ownerDocument.location.origin && fullAppPath(new URL(link.href));
}

// Keep native anchors and their mapped text for selections, copies and modified clicks.
export function handOffLinks(host) {
  for (const link of host.querySelectorAll('a[href*="?"]')) {
    const path = fullAppLink(link);
    if (!path) continue;
    link.href = link.origin + path;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
}
