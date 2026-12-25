import { glyph } from './glyphs.mjs';
import { placeLink } from './links.mjs';
import { copyText } from './message-menu.mjs';
import { parseRoute, routeKey, topicWikiTarget } from './topic-navigation.mjs';

export async function readWikiLink(route, read) {
  const args = route.wikiPage
    ? { kind: 'wiki_page', id: route.wikiPage, topic_id: route.id, wiki_id: route.wiki }
    : { kind: 'wiki', id: route.wiki, topic_id: route.id };
  const pageRoute = topicWikiTarget(route.id, route.wiki, route.wikiPage);
  try {
    const answer = await read('internal_link', args);
    if (typeof answer.link !== 'string' || !answer.link.startsWith('?') || typeof answer.title !== 'string' ||
        routeKey(parseRoute(new URL(answer.link, 'https://wiki.invalid/'))) !== routeKey(pageRoute))
      throw Error('The wiki link could not be confirmed.');
    return 'current';
  } catch (error) {
    const code = error?.details?.error?.code ?? error?.code;
    if (code === 'FORBIDDEN') return 'closed';
    if (code === 'PAGE_RETIRED' && route.wikiPage) return 'deleted';
    throw error;
  }
}

export function paintWikiLinkNotice(host, wikiName = null, openHome = null) {
  const doc = host.ownerDocument;
  const panel = doc.createElement('div');
  panel.className = 'wiki-link-notice';
  panel.setAttribute('role', 'status');
  const title = doc.createElement('h2');
  title.textContent = wikiName ? 'This page was deleted' : 'This wiki page isn’t open to you';
  const words = doc.createElement('p');
  words.textContent = wikiName
    ? `Its facts are still in Knowledge. The rest of ${wikiName} is here.`
    : 'It’s in a topic you’re not on. Ask whoever sent the link to add you, then open it again.';
  panel.append(title, words);
  if (openHome) {
    const open = doc.createElement('button');
    open.type = 'button';
    open.className = 'wiki-control';
    open.textContent = 'Open ' + wikiName;
    open.onclick = openHome;
    panel.append(open);
  }
  host.replaceChildren(panel);
}

export function wikiLinkTools(frame, trigger, pageId, title) {
  const doc = frame.doc, win = doc.defaultView;
  const label = pageId ? 'Copy link to this page' : 'Copy link to this wiki';
  const tools = frame.node('div', 'wiki-links-tools');
  const notice = frame.node('span', 'wiki-copy-notice');
  notice.setAttribute('role', 'status');
  let timeout;
  const say = words => {
    notice.textContent = words;
    win.clearTimeout(timeout);
    timeout = win.setTimeout(() => { notice.textContent = ''; }, 2000);
  };
  const { copy, share } = wikiLinkActions(win, () => frame.wiki, pageId, title,
    () => frame.active() && tools.isConnected, say);
  const link = frame.button('', copy, 'wiki-link-tool wiki-copy-link');
  link.setAttribute('aria-label', label);
  link.append(glyph('link', doc, 18));
  tools.append(link, trigger, notice);
  const items = phone => [
    ...(phone && typeof win.navigator.share === 'function' ? [{ label: 'Share…', glyph: 'link', act: share }] : []),
    { label: 'Copy link', glyph: 'copy', act: copy },
  ];
  return { tools, items };
}

export function wikiLinkActions(win, wiki, pageId, title, current, say) {
  const url = () => placeLink(topicWikiTarget(wiki().topic_id, wiki().id, pageId));
  let attempt;
  const copy = async () => {
    const mine = attempt = {};
    const value = url();
    const copied = await copyText(value, win.navigator);
    if (current() && attempt === mine) {
      say(copied ? 'Link copied' : 'Couldn’t copy the link');
    }
  };
  const share = async () => {
    try {
      await win.navigator.share({ url: url(), title: title() });
    } catch (error) {
      if (error.name !== 'AbortError' && current()) say('Couldn’t share the link');
    }
  };
  return { copy, share };
}
