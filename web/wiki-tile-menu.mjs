import { replaceChanged } from './replace-changed.mjs';
import { menuDoor } from './menu-door.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { wikiLinkActions } from './wiki-links.mjs';

// A tile targets the Wiki. Only its pin targets the current Home page.
export function wikiTileItems(panel, wiki, canManage, links) {
  const pinItems = () => !panel.outcome && wiki.home_page_id
    ? panel.wikiWriting?.wikiPagePinItems?.(wiki.home_page_id, panel.topic.workspace_id) ?? [] : [];
  const pins = pinItems().map(item => ({ ...item, act: () => {
    // The strip may have changed since the press. Never invert a stale choice.
    return pinItems().find(now => now.label === item.label && now.glyph === item.glyph)?.act();
  } }));
  const edit = async action => {
    const frame = await panel.openWiki(wiki);
    const header = frame?.headerActions;
    if (!frame?.active() || frame.wiki.id !== wiki.id || frame.pageId || !header?.canEdit ||
        header.page || !header.trigger.isConnected || header.form) return;
    // Leave any earlier write for the header’s explicit retry prompt.
    if (header.pending.has(header.key)) return;
    frame.closePhoneContents();
    return header[action]();
  };
  return [...pins, ...links, ...(!canManage || !panel.wikiWriting ? [] : [
    { label: 'Rename…', glyph: 'pencil', act: () => edit('rename') },
    { label: 'Wiki settings…', glyph: 'settings', act: () => edit('settings') },
    { label: 'Archive wiki…', glyph: 'archive', act: () => edit('confirmArchive') },
  ])];
}

export class WikiTileMenu {
  constructor(panel) {
    this.panel = panel;
    this.cancelHold = menuDoor(panel.wikiRows, target => target.closest?.('.topic-wiki-tile'),
      (tile, at) => this.open(tile, at), { guardSheetRelease: true, clearSecondarySelection: true });
  }

  tile(open, wiki, canManage) {
    const panel = this.panel;
    const tile = panel.node('div', 'topic-wiki-tile');
    // replaceChanged compares DOM attributes. A replaced Home or a permission
    // change must replace the handlers even when the visible title is identical.
    tile.dataset.home = wiki.home_page_id ?? '';
    tile.dataset.manage = String(canManage);
    tile.wiki = wiki;
    const more = panel.button('⋯', () => this.open(tile), 'topic-wiki-menu');
    more.setAttribute('aria-label', 'Menu for ' + wiki.name);
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    tile.append(open, more);
    return tile;
  }

  focusedControl() {
    const focus = this.panel.doc.activeElement;
    return this.menu?.root.contains(focus) ? this.menu.anchor : focus;
  }

  replaceRows(rows) {
    // Compare like for like during a refresh. Opening the menu alone must
    // not count as a change to the shelf and dismiss it on the next read.
    const id = this.menu?.root.isConnected && this.menu.anchor.closest('.topic-wiki-tile').wiki.id;
    const next = id && rows.find(tile => tile.wiki.id === id)?.querySelector('.topic-wiki-menu');
    if (next) next.setAttribute('aria-expanded', 'true');
    if (!replaceChanged(this.panel.wikiRows, rows)) return false;
    this.close();
    if (next) next.setAttribute('aria-expanded', 'false');
    return true;
  }

  close(restore = false) {
    this.cancelHold();
    this.pending?.abort();
    this.menu?.close(restore);
    this.menu = null;
  }

  async open(tile, at = null) {
    const panel = this.panel, { doc } = panel, win = doc.defaultView;
    const anchor = tile.querySelector('.topic-wiki-menu');
    const active = () => panel.active() && panel.atOverview && !panel.home.hidden && !tile.hidden && anchor.isConnected;
    if (!active()) return;
    // A second press on the opener only dismisses the menu. It must still
    // work when an Outcome permission read is slow or unavailable.
    if (!at && this.menu?.root.isConnected && this.menu.anchor === anchor) return this.close(true);
    this.pending?.abort();
    const wiki = tile.wiki;
    const say = words => {
      if (!active()) return;
      const notice = panel.node('p', 'knowledge-status', words);
      notice.setAttribute('role', 'status');
      panel.wikis.querySelector('[role=status]')?.remove();
      panel.wikis.append(notice);
      win.setTimeout(() => notice.remove(), 2500);
    };
    let canManage = tile.dataset.manage === 'true';
    if (panel.outcome && panel.wikiWriting) {
      // Outcome creation rights do not describe a Wiki in another topic.
      // Resolve access for this menu only, never once per tile on page load.
      const pending = this.pending = new AbortController();
      const cancel = () => pending.abort();
      for (const name of ['pointerdown', 'keydown']) doc.addEventListener(name, cancel, { signal: pending.signal });
      try {
        const answer = await panel.view('knowledge_wiki', { wiki_id: wiki.id }, () => active() && !pending.signal.aborted);
        if (pending.signal.aborted || !active() || answer.wiki.id !== wiki.id || answer.wiki.topic_id !== wiki.topic_id) return;
        canManage = answer.can_update === true;
      } catch {
        if (!pending.signal.aborted) say('Couldn’t open this wiki’s menu.');
        return;
      } finally { cancel(); }
    }
    const sheet = panel.phone.matches;
    const { copy, share } = wikiLinkActions(win, () => wiki, null, () => wiki.name, active, say);
    const items = wikiTileItems(panel, wiki, canManage, [
      { label: 'Copy link to this wiki', glyph: 'copy', act: copy },
      ...(sheet && typeof win.navigator?.share === 'function' ? [{ label: 'Share…', glyph: 'link', act: share }] : []),
    ]);
    this.menu = openMessageMenu({
      anchor, at, heading: wiki.name, label: 'This wiki', sheet, fit: true, selectRow: false,
      requirePress: sheet && Boolean(at), doc, win,
      items: items.map(item => ({ ...item, act: () => active() && item.act() })),
    });
  }
}
