// The two rails beside a topic and an outcome's Conversation (pipeline items
// 272 and 131; docs/rails.md): the outline of every outcome on the left
// (outline-rail.mjs) and the outcome's things on the right (things-rail.mjs).
// The shell (in-place-navigation.mjs) keeps both across moves between those
// pages; each hears every run of the page and reads through it.
import { shell as host, listen } from './in-place-navigation.mjs';
import { OutlineRail } from './outline-rail.mjs';
import { outlineSnapshotKey, savedOutlineKey } from './outline-snapshot.mjs';
import { ThingsRail } from './things-rail.mjs';
import { panes, feedKey, inMessages, messagesSideways, onStackControls } from './panes.mjs';
import { arrowReach, onNothing } from './arrow-reach.mjs';
import { RailHotkeys } from './rail-hotkeys.mjs';
import { menuDoor } from './outline-menus.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { isPeopleSessionChange, readPeopleSessionMarker } from './people-session-change.mjs';

const storage = win => { try { return win.localStorage; } catch { return null; } };
// An opener can give a new tab a copy of its sessionStorage. Leave drafts,
// recovery and other session data alone. Never clear the parent window.
export function clearCopiedRailNavigation(win) {
  try {
    const tab = win.sessionStorage;
    for (const key of Object.keys(tab)) {
      if (/^aim-next\.(outline-open|folder-open|topic-fold|topic-lists|things)\./.test(key) ||
          key === 'aim-next.outline-snapshot.v1' || key.startsWith('theseus-shelf-') || key === 'theseus-settings-section')
        tab.removeItem(key);
    }
  } catch { /* A blocked store must not prevent opening the destination. */ }
}

export function railTabStorage(win) {
  try {
    if (win.opener && win.history.length === 1 &&
        win.performance.getEntriesByType('navigation')[0]?.type === 'navigate') clearCopiedRailNavigation(win);
    return win.sessionStorage;
  } catch { return null; }
}

// Keep the first upgrade on this device and any other already open tabs.
// Each tab records its decision, even when a fresh link skips the old folds:
// reloading that link later must not turn it into a pre-upgrade tab.
export async function importRailFolds(win, bootstrap) {
  const { instance_id: instance, actor } = bootstrap;
  const scope = JSON.stringify([instance, actor]);
  const marker = 'aim-next.rail-folds-imported.' + scope;
  try {
    const device = win.localStorage, tab = win.sessionStorage;
    if (!device || !tab || device === tab || tab.getItem(marker)) return;
    const transfer = () => {
      if (tab.getItem(marker)) return;
      const upgraded = device.getItem(marker);
      if (upgraded) {
        const navigation = win.performance?.getEntriesByType?.('navigation')?.[0]?.type;
        if (navigation !== 'reload' && navigation !== 'back_forward') {
          // On a topic press across builds, leave() saves the old tab's
          // outline and assigns a URL. That is a navigation, not a reload.
          const saved = savedOutlineKey(tab);
          if (!saved || saved !== outlineSnapshotKey(bootstrap, readPeopleSessionMarker(win))) {
            tab.setItem(marker, '1');
            return;
          }
        }
      }
      const lists = 'aim-next.topic-lists.' + instance + '.' + actor;
      const keys = new Set(['aim-next.outline-open.' + scope, 'aim-next.folder-open.' + scope,
        'aim-next.things.' + instance + '.' + actor, lists,
        'theseus-shelf-topics-done', 'theseus-shelf-archive', 'theseus-shelf-trash']);
      // Ordinary lists remember More topics. Initials remember Show fewer.
      // Both exceptions can belong to the very same workspace.
      const prefixes = ['aim-next.topic-fold.' + scope + ':',
        'aim-next.topic-fold.monograms.' + scope + ':', lists + '.'];
      for (let i = 0; i < device.length; i++) {
        const key = device.key(i);
        if (prefixes.some(prefix => key?.startsWith(prefix))) keys.add(key);
      }
      const added = [];
      try {
        for (const key of keys) {
          if (tab.getItem(key) !== null) continue;
          const value = device.getItem(key);
          if (value === null) continue;
          tab.setItem(key, value);
          added.push(key);
        }
        tab.setItem(marker, '1');
        added.push(marker);
        if (!upgraded) device.setItem(marker, '1');
      } catch {
        // A full or unavailable store must not leave a half-imported outline.
        for (const key of added) tab.removeItem(key);
      }
    };
    const locks = win.navigator?.locks;
    // Only simultaneous first arrivals need to elect a device importer.
    if (!device.getItem(marker) && locks?.request) await locks.request(marker, transfer);
    else transfer();
  } catch { /* Storage or locks denied. Continue with this tab's own state. */ }
}

export const shell = host;

shell.extend((doc, win) => {
  const tab = railTabStorage(win);
  const left = doc.getElementById('rail');
  if (left) {
    const hotkeys = new RailHotkeys({ root:left, doc, storage:storage(win), listen, open:(target,title)=>shell.open(target,title) });
    shell.follow(hotkeys);
    // Health moved into Settings. It retains the same Key menu as the
    // non-outline rail links, on each freshly mounted dialog.
    const keyMenu = host => menuDoor(host,target=>{
      const row=target.closest?.('a[href], a[data-href]');
      return row && !row.closest('#outline') && hotkeys.describe(row) ? row : null;
    },(row,at)=>{
      const items=hotkeys.menuItems(row);
      if (!items.length) return;
      hotkeys.menu=openMessageMenu({anchor:row,at,items,label:'Rail item',sheet:true,doc,win});
      hotkeys.decorateMenu(hotkeys.menu,items,at);
    }, { clearSecondarySelection: true });
    keyMenu(left);
    shell.follow({ begin() {
      hotkeys.health = doc.getElementById('health-link');
      if (hotkeys.health) keyMenu(hotkeys.health);
    } });
  }
  const outline = doc.getElementById('outline'), things = doc.getElementById('things');
  if (outline) {
    const rail = new OutlineRail({ host: outline, listen, open: (target, title, restore) => shell.open(target, title, restore),
      read: (name, args, readClass, current, openingTrigger, openingRetry) =>
        shell.view(name, args, readClass, current, openingTrigger, openingRetry), storage: storage(win),
      tabStorage: tab, sessionMarker: () => readPeopleSessionMarker(win), sessionFenced: () => shell.peopleFenced });
    shell.follow(rail);
    listen(doc, 'visibilitychange', () => {
      if (doc.visibilityState === 'hidden') rail.saveSnapshot();
      rail.shown();
    });
    listen(win, 'pagehide', () => rail.saveSnapshot());
    listen(win, 'storage', event => { if (isPeopleSessionChange(event)) rail.clearSnapshot(); });
    panes.outline = rail;
    // The phone's drawer opens on the outline's place (rail-drawer.mjs).
    shell.drawerFocus = pointer => rail.drawerOpened(pointer);
  }
  if (things) {
    const rail = new ThingsRail({ host: things, backdrop: doc.getElementById('things-backdrop'), storage: tab });
    shell.follow(rail);
    listen(doc, 'visibilitychange', () => rail.shown());
    panes.things = rail;
  }
  // ⌘Return: a new message in the place the keys are on, or in the page's own (panes.mjs).
  panes.write = (target, title) => shell.write(target, title);
  panes.center = () => shell.handles?.centerPane ?? null;
  // → and ← in the messages move to the rails beside them, ↑ from the top
  // message to the header's buttons (panes.mjs); the shell keeps this across moves.
  listen(doc, 'keydown', event => { if (doc.documentElement.hasAttribute('data-rails')) feedKey(event, doc, () => shell.handles?.readingNavigation?.()); });
  // An arrow nothing else used lands on the nearest control that way, on
  // every page (arrow-reach.mjs). On a topic and a Conversation the panes'
  // own keys answer first: in the rails' trees, on the buttons at the top of
  // the feed, and in the messages (and from the page itself, while there are
  // messages to light and no sheet over them, under which the page is inert
  // and the arrows go to the sheet). The messages' arrows are theirs alone (↑
  // and ↓ move between them, ← goes to the outline when shown, and → opens a
  // stack before going to the right rail; on a dossier's title bar glyphs ← and → go along the title bar,
  // panes.mjs, messagesSideways), and so are ↑ and ↓ from the page itself, which light one; any
  // other arrow the panes' keys leave unused (↑ from the header's top row, ←
  // or → from nothing or past a row's end with no pane on screen that way)
  // goes on here, as everywhere in a pane off its keys (the logo block,
  // the chips, People, the right rail's name): within that pane, and ← and →
  // past its edge on to the pane beside, as from the messages.
  const feed = () => doc.documentElement.hasAttribute('data-rails');
  const PANES = [['#rail', 'outline'], ['#main', 'feed'], ['#things', 'things'], ['#notebook-sheet-dialog.notebook-docked', 'notebook']];
  arrowReach(doc, {
    listen,
    managed: (at, way) => feed() && ((way === 'up' || way === 'down') && (onNothing(at, doc) && Boolean(doc.querySelector('#messages [data-id]'))) && !doc.getElementById('main')?.inert
      || ((way === 'up' || way === 'down') ? inMessages(at, doc) && !onStackControls(at) : messagesSideways(at, doc))),
    // A message's bar is a region of its own, and so is a dossier whose title bar's glyphs hold the keys: ← and → go
    // along the title bar and the chevron, never to a control of the messages below, and past its end on to the pane beside.
    region: at => feed() ? at.closest('.message-bar') ?? at.closest('.reply-stack > .stack-tools')?.parentElement ?? at.closest(PANES.map(([pane]) => pane).join(',')) : null,
    beyond: (at, way) => {
      const pane = PANES.find(([selector]) => at.closest(selector))?.[1];
      return Boolean(pane) && (way === 'left' || way === 'right') && !at.closest('.message-bar') && panes.step(pane, way, doc);
    },
  });
});
