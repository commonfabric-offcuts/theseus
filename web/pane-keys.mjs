// The keys that move through the three panes, as Finder's column view does
// (docs/interaction.md, "Keys across the panes"): ↑ and ↓ within a pane,
// → and ← between them, and with ⌘ the same arrows open, fold and reorder.
// One map for every pane, so each pane names what a key means and decides for
// itself whether it acts: the outline (outline-rail.mjs), the right rail
// (things-rail.mjs) and the feed between them (rails.mjs). The feed leaves its
// ⌘ arrows to its own pieces (reply stacks), which read the same map.
//
// Keys never act in writing: in a text field, the Reader or a composer ⌘← and
// ⌘→ are the line's start and end, and ⌘↑ ⌘↓ the writing's.

// Where the keys belong to what is being written, or to an open pop-up.
export const WRITING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], dialog, .composer, .message-edit-in-card, .notebook-window, .notebook-sheet, [role="dialog"], [role="menu"]';
export function writing(target) {
  return Boolean(target?.closest?.(WRITING));
}

// Whether the focus is on the page itself, where the keys are the page's:
// nothing, the page (main), or its heading, where a move in place puts the
// focus as a load leaves it on the page (in-place-navigation.mjs).
export function pageItself(at, doc) {
  return !at || at === doc.body || at.id === 'main' || Boolean(at.matches?.('#main h1'));
}

// Capture before reach tries to focus or scroll. Its true return alone does
// not prove movement: a control can refuse focus.
export function readingMovement(doc, within = null, at = doc.activeElement) {
  const boxes = [doc.scrollingElement, ...(within ?? doc.body).querySelectorAll('*')];
  for (let box = within ?? doc.body; box; box = box.parentElement) boxes.push(box);
  const scrollers = boxes
    .filter(box => box && (box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth))
    .map(box => ({ box, top: box.scrollTop, left: box.scrollLeft }));
  return () => Boolean(doc.activeElement !== at && doc.activeElement?.isConnected && !pageItself(doc.activeElement, doc) ||
    scrollers.some(({ box, top, left }) => box.scrollTop !== top || box.scrollLeft !== left));
}

// Plain Return is resolved before the key can restore a pane's old focus.
// These are the selection surfaces drawn by aim.css and stack-look.css;
// :hover alone is not selection (in particular, a rail topic's hover).
export const plainReturn = event => event?.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;

export function focusedDossier(host, target = host.ownerDocument.activeElement) {
  if (!target?.matches?.('.stack-toggle, .stack-head, .stack-frame-head .stack-name') || target.closest('.only-new')) return null;
  const section = target.closest('.reply-stack');
  return section?.parentElement === host ? section : null;
}

// Whether some of the element is actually drawn in the viewport and its
// scrolling ancestors. A retained .lit or DOM focus outside that area is no
// visible promise. This reads geometry only; it never scrolls or moves focus.
function returnShown(el, doc, { inertPreview = false } = {}) {
  if (!el?.isConnected) return false;
  // Saving words are deliberately inert to prevent quoting them. They can
  // still paint, but an inert ancestor (for example an open modal) wins.
  if (inertPreview ? el.hidden || el.parentElement?.closest('[inert], [hidden]') :
    el.closest('[inert], [hidden]')) return false;
  if (!el.getClientRects().length) return false;
  const win = doc.defaultView, box = el.getBoundingClientRect();
  let left = Math.max(0, box.left), right = Math.min(win.innerWidth, box.right);
  let top = Math.max(0, box.top), bottom = Math.min(win.innerHeight, box.bottom);
  for (let at = el; at; at = at.parentElement) {
    const style = win.getComputedStyle(at);
    if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none' || Number(style.opacity) === 0) return false;
    if (at === el) continue;
    const clip = at.getBoundingClientRect();
    if (/^(hidden|clip|auto|scroll|overlay)$/.test(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
    if (/^(hidden|clip|auto|scroll|overlay)$/.test(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
  }
  return right > left && bottom > top;
}

export { returnShown as visibleInViewport };

// The shell survives moves between pages with and without a feed. Remember
// input there so both Return listeners see the same prior keyboard action.
// Enter itself can give a pointer-focused element :focus-visible.
const returnInputs = new WeakMap();
export function returnInput(doc, listen = (target, ...args) => target.addEventListener(...args)) {
  let input = returnInputs.get(doc);
  if (input) return input;
  input = { keyboard: undefined };
  returnInputs.set(doc, input);
  listen(doc, 'pointerdown', () => { input.keyboard = false; }, true);
  listen(doc, 'keydown', event => {
    if (!event.isComposing && !['Enter', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) input.keyboard = true;
  }, true);
  return input;
}

// The outcome name paints its ring on the enclosing row. A lit card can
// suppress either outline even while the link still matches :focus-visible.
export function railLinkRing(link, doc) {
  if (link !== doc.activeElement || !link.matches(':focus-visible') || !returnShown(link, doc)) return false;
  const ring = link.matches('.ol-name') && link.parentElement?.matches('.ol-row') ? link.parentElement : link;
  const style = doc.defaultView.getComputedStyle(ring);
  return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
}

// null: leave the key to writing/pop-ups or an actually ringed control;
// { entry, dossier? }: this message or the dossier's existing Reply owner;
// {}: this page's pencil sheet.
// No last-target state: .lit suppresses rail/header focus rings in rails.css,
// and suppresses the old dossier chevron's ring in stack-look.css. Reading
// the computed ring respects those rules even if :focus-visible still matches.
export function returnIntent(event, doc, host, shown = entry => entry, controls = true) {
  const at = doc.activeElement;
  if (!plainReturn(event) || event.defaultPrevented || event.isComposing || writing(event.target) || writing(at) || at?.isContentEditable || doc.querySelector('dialog[open]:not([data-card-reply])')) return null;
  if (at?.matches?.('#feed-wheelhouse a[href], #feed-wheelhouse button, #messages .wheelhouse a[href], #messages .wheelhouse button, ' +
      '#messages > button[data-wh-focus], #messages .one-dossier-caught-up button') && returnShown(at, doc)) return null;
  if (at?.matches?.('.inline-code-copy, .fence-copy, .chat-more')) return null;
  if (at?.matches?.('a[href]') && at.querySelector('.inline-code-linked')) return null;
  if (at?.closest?.('.agent-card-waits, .agent-card-coordinate, .agent-day-question, .pill-wait-count, [data-topic-agent], [data-window-agent-card], [data-window-agent-trigger]')) return null;
  if (at?.closest?.('.agent-wheelhouse') && at.matches('.agent-wheelhouse-row, button, a[href]')) return null;
  if (at?.matches?.('.workspace-eyebrow-link') && returnShown(at, doc)) return null;
  if (at?.matches?.('.topic-header-tabs [role="tab"], .team-filter[role="tab"]') && returnShown(at, doc)) return null;
  if (at?.closest?.('.topic-knowledge, .topic-agent-roster') && at.matches?.('button, a[href], summary, [role="button"]')) return null;
  if (at?.closest?.('.message-window-reference') || at?.matches?.('.message-pop-out, .message-window button, .message-window a[href]')) return null;
  // Pinned cards and covers also own Return outside the message list.
  if (at?.matches?.('.topic-pin-update, .message-changes-toggle, .message-edit-history-button, .message-edit-history button')) return null;
  if (at?.matches?.('.cover-actions button, .cover-actions a[href]')) return null;
  if (at?.matches?.('.dossier-cover summary, .dossier-cover a[href], .cover-example-button, .cover-settled-rule, .cover-wait-more') && host.contains(at)) return null;
  if (at?.matches?.('.cover-evidence-toggle, .dossier-source-status a[href], .dossier-source-status button') && host.contains(at)) return null;
  if (at?.matches?.('.stack-record-toggle, .stack-cover-changes, .stack-cover-history-control, .stack-cover-revision-summary, .stack-pending-elsewhere') && host.contains(at)) return null;
  if (at?.matches?.('.stack-pending-question, .stack-pending-question > button') && host.contains(at)) return null;
  if (at?.matches?.('.stack-run, .stack-run-more, .reply-echo-marker, .stack-edit-marker, .stack-record-edit, .edit-echo-earlier') && host.contains(at)) return null;
  if (at?.closest?.('.archive-trash, .archive-shelf-head') && at.matches?.('button')) return null;
  if (at?.matches?.('.archive-shelf-more, .kept-dossier-toast button, .tag-switch, .tag-switch-more, .rail-tag-clear')) return null;
  if (at?.matches?.('.open-dossiers-below, .topic-first-message')) return null;
  // Check links first. A People strip button is both a link and a tile.
  if (at?.matches?.('#rail [data-href]')) {
    if (controls && railLinkRing(at, doc)) return null;
    return visibleFeedSelection(doc, host, shown) ?? {};
  }
  if (at?.matches?.('.ol-topic-more, .ol-tile, .ol-for-you, .rail-tile') && returnShown(at, doc)) return null;
  // The rail holds focus here while rechecking access. Return must do nothing.
  if (at?.matches?.('#things .rail-pins[data-verifying]') || at?.matches?.('#things .rail-pins > h3')) return null;
  if (at?.matches?.('#things button[data-open-dossier]') && !at.closest('[inert], [hidden]') &&
      (doc.documentElement.hasAttribute('data-things-open') || returnShown(at, doc))) return null;
  if (at?.matches?.('[data-card-image-control], .edit-echo-controls button, button[data-react="thumb"], button.ask-choice-close, button.ask-choice-reopen') &&
      host.contains(at) && returnShown(at, doc)) return null;
  const selection = at?.matches?.('.message-card, .fold-line, .stack-toggle');
  if (controls && !selection && at?.matches?.(':focus-visible') && returnShown(at, doc)) {
    const style = doc.defaultView.getComputedStyle(at);
    if (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) return null;
  }
  return visibleFeedSelection(doc, host, shown) ?? {};
}

export function visibleFeedSelection(doc, host, shown) {
  const at = doc.activeElement;
  for (const entry of host.querySelectorAll('[data-id].lit')) {
    const surface = entry.matches('.message-fold') ? entry.querySelector('.fold-line') : shown(entry);
    if (returnShown(surface, doc)) return { entry, dossier: surface !== entry && surface?.matches?.('.reply-stack') ? surface : null };
  }
  // The title-bar Reply owns Return even when a pointer press or Send
  // focused the dossier handle without drawing the keyboard ring.
  const dossier = focusedDossier(host, at);
  if (dossier && returnShown(dossier, doc)) {
    const entry = dossier.querySelector(':scope > [data-id]');
    if (entry) return { entry, dossier };
  }
  return null;
}

// What a key press means, or null when it means nothing here: 'up', 'down',
// 'first', 'last', 'left', 'right' (plain), 'open' and 'fold' (⌘→ ⌘←),
// 'open-all' and 'fold-all' (⇧⌘→ ⇧⌘←), 'move-up' and 'move-down' (⌘↑ ⌘↓),
// 'undo' (⌘Z), 'write' (⌘Return: a new message in the place the keys are on;
// in writing it stays Send), 'join-up' and 'join-down' (⇧⌘↑ ⇧⌘↓), and
// 'fold-message' (x), which only the messages' reply stacks act on (stack-feed.mjs).
// Plain Return uses the visible outline, or this page's pencil when none is
// drawn. Writing and a control showing its focus ring keep their own Return. ⌘ is the Command key, on a Mac and on an
// iPad's keyboard alike; Control and Option with an arrow mean nothing here.
export const archiveDossierKey = event => event.key === 'ArrowRight' && event.metaKey && event.ctrlKey &&
  !event.altKey && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented;

export const fileDossierKey = event => event.code === 'KeyK' && event.altKey && !event.metaKey &&
  !event.ctrlKey && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented;

// Only shortcuts for the displayed card belong to the Reader. The
// composer owns Return when focus is outside the open message menu.
export function readerMessageKey(event, { menu = false } = {}) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.target?.closest?.('input, textarea, select, [contenteditable], [role="textbox"], .composer')) return null;
  if (fileDossierKey(event)) return 'File to wiki…';
  if (event.shiftKey || event.ctrlKey || event.altKey) return null;
  if (menu && event.metaKey && event.key === 'Enter') return 'reply';
  return !event.metaKey && event.key === 'x' ? 'fold' : null;
}

export function keyAction(event) {
  if (!event || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || writing(event.target)) return null;
  const command = Boolean(event.metaKey);
  if (event.shiftKey) return command ? { ArrowRight: 'open-all', ArrowLeft: 'fold-all', ArrowUp: 'join-up', ArrowDown: 'join-down' }[event.key] ?? null : null;
  if (command) return { ArrowUp: 'move-up', ArrowDown: 'move-down', ArrowRight: 'open', ArrowLeft: 'fold', z: 'undo', Z: 'undo', Enter: 'write' }[event.key] ?? null;
  return { ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'right', ArrowLeft: 'left', Home: 'first', End: 'last', x: 'fold-message' }[event.key] ?? null;
}

// The keys, in plain words, as the outline's legend and the guide list them.
export const KEY_WORDS = [
  ['↑ ↓', 'move through the outcomes and topics; Home and End go to the first and last'],
  ['Return', 'replies to the visibly outlined message or dossier; with nothing outlined, opens New message here. Rail hover is not selection. Writing and a button or link showing its focus ring keep their own Return. On an outline row showing its focus ring, Return opens the topic at its oldest unread message when it has an unread count, or the outcome page with its topics, without folding other outcomes. On the current outcome page, Return on its name folds or unfolds its topics. On a pencil, Return opens a new topic\'s or outcome\'s title line'],
  ['⌘→ ⌘←', 'open and fold an outcome'],
  ['⌘⌫ · Ctrl+Backspace', 'archive selected left rail topics or delete folders and archive their topics. Use Ctrl+Backspace off Mac. Undo brings them back.'],
  ['⇧⌘→ ⇧⌘←', 'open every outcome, or fold every one'],
  ['→ ←', 'open or fold, then move between the outline, the messages and the right rail'],
  ['⌘Return', 'starts a new message in the topic the keys are on, or in the outcome\'s Conversation'],
  ['Option-D · Option-N · Option-S · Option-M', 'opens Dossier with Option-D. Option-N opens Note. Option-S opens Search. Option-M also opens Dossier. The shortcuts work while typing without inserting a character. Tab and Shift-Tab switch modes from the writing box after its pickers and from the search box. Use Up, Down and Return to open a search result. ⌘Return opens it in a new tab. After clicking Dossier or Note, Return or ⌘Return sends. In a text field Return makes a new line and ⌘Return sends'],
  ['⌘↑ ⌘↓', 'move an outcome, or a topic within its outcome, up or down; your order is kept wherever you sign in'],
  ['⇧⌘-click · ⇧⌘Return', 'write to a topic or Conversation in the pencil sheet. Hold ⇧⌘ and click, or hover over the destination and press ⇧⌘Return.'],
  ['⌥-click · ⇧⌥-click', 'dim or undim a topic or outcome name in the left rail with Option-click. Option-Shift-click keeps only that topic and its outcome, or the clicked outcome’s branch, bright. Command-click opens the link in a new tab.'],
  ['⌘Z', 'puts the last move back'],
];
// The same keys on a message, as the outline's legend lists them under "In the messages" (docs/reply-stacks.md).
export const MESSAGE_KEY_WORDS = [
  ['↑ ↓', 'move the light from message to message, down a stack to its newer replies and on to the stack below'],
  ['R', 'opens the focused message’s inline reply'],
  ['⌘↑', 'move the message\'s stack up; your order is yours, kept wherever you sign in'],
  ['⌘↓', 'move the message\'s stack down; your order is yours, kept wherever you sign in'],
  ['⌘→', 'close a dossier into Dossiers from its chevron or one of its messages'],
  ['⇧⌘→', 'mark the dossier done from a focused card or cover'],
  ['⌃⌘→', 'archive the dossier from a focused card, cover or title'],
  ['⌘⌫', 'move a dossier to Trash from its chevron or one of its messages'],
  ['⇧↓', 'after clicking or tapping a row in Dossiers in the right rail, press this on its feed title to select that row and the next'],
  ['→', 'shows every message in a stack, then goes to the visible right rail'],
  ['←', 'goes straight to the current topic in the visible left rail and leaves the dossier open. With the rail hidden, ← folds to latest and unread. The chevron folds the dossier in either layout'],
  ['⇧⌘↑ ⇧⌘↓', 'open a named Join choice for the stack above or below; confirm it to join for everyone here. Split back out in ⋯ takes it out again'],
  ['x', 'folds the message to one line, for you alone, and x again unfolds it; a starred message stays open'],
  ['⌘Z', 'puts back your last move, fold, rename or join'],
];

// Shortcuts on the Dock rows beside the feed.
export const DOSSIER_RAIL_KEY_WORDS = [
  ['⌘↑ ⌘↓', 'move the dossier up or down, as in the feed'],
  ['⇧⌘↑ ⇧⌘↓', 'choose the dossier above or below and confirm the Join for everyone'],
  ['⇧↑ ⇧↓', 'extend the selection from its starting row to the next row in that direction'],
  ['⌘→', 'close a dossier into Dossiers, then press again on its closed row to archive it'],
  ['⌘⌫', 'move the focused dossier or its selected set to Trash'],
  ['⌘Z', 'undo the last action, including Archive, Trash or a move'],
];
