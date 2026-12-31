import { showDossierUndo } from '../../web/dossier-undo-notice.mjs';
import { fileDossierKey } from '../../web/pane-keys.mjs';
import { openWikiFiling } from '../../web/wiki-filing.mjs';
import { topicMenuItems } from '../../web/topic-menu-items.mjs';
import { dossierMenuRoute, menuRouteHash } from '../../web/menu-route.mjs';
import { messageBar } from './message-bar.mjs';
import { presentMenu } from './menu.mjs';
import { menuActions } from './menu-actions.mjs';

const option = (key, text, shortcut) => ({ key, text, shortcut });
const row = (label, ...options) => ({ label, options });
const available = item => item && !item.removal && !item.withheld && !item.withdrawal &&
  !item.acts?.trashed && !item.stack_position?.trashed;

export function filingRoot(item, messages, actorKind) {
  if (actorKind !== 'human' || !available(item) || item.whisper) return;
  const root = messages.get(item.stack_position?.root_id ?? item.id);
  if (available(root) && !root.whisper && root.topic_id === item.topic_id &&
      (root.stack_position?.root_id ?? root.dossier?.root_id) === root.id) return root;
}

function choices(item, card, root, actor) {
  const link = option('link', 'Copy link'), file = root && option('wiki', 'File to wiki…', '⌥K');
  const where = [option('window', 'Window'), option('tab', 'Tab')];
  if (card) {
    const other = item.author_id !== actor;
    return [
      [option('star', item.acts?.starred ? 'Unstar' : 'Star'),
        !item.whisper && option('reply', 'Reply', 'R'),
        other && item.author_kind === 'agent' && option('update', 'Ask for update'),
        other && option('unread', 'Mark unread'),
        option('fold', card.dataset.foldLines ? 'Open message' : 'Fold', 'X')],
      [!item.whisper && row('Quote in', option('Start a new dossier', 'This topic'), option('Start a topic from this', 'New topic')),
        row('Open in', option('reader', 'Reader'), ...where)],
      [option('text', 'Copy text'), link, file],
    ];
  }
  return [
    [option('rename', 'Rename'), option('cover', 'Refresh the cover')],
    [{ ...option('pin', 'Pin'), disabled: true }, row('Open in', ...where)],
    [(item.stack_position?.can_move || item.dossier?.can_move) && !item.whisper && row('Move to', option('Move dossier to a new topic', 'New topic…'), option('Move to topic…', 'Another…')),
      row('Join', option('join-up', 'Above'), option('join-down', 'Below')),
      row('Move', option('move-up', 'Up'), option('move-down', 'Down'))],
    [link, file],
    [option('mark-done', 'Mark done', '⇧⌘→'), option('aside', 'Archive', '⌃⌘→'), option('keep-dossier', 'Close', '⌘→')],
    [option('trash', 'Move to Trash', '⌘⌫')],
  ];
}

// A draft save or another arrival can replace the objects in the working
// set. Keep a menu across that refresh only while the addressed act is safe.
function sameMessage(item, next) {
  return available(next) && next.topic_id === item.topic_id && next.id === item.id &&
    next.revision === item.revision && next.whisper === item.whisper &&
    next.stack_position?.root_id === item.stack_position?.root_id &&
    next.stack_position?.can_move === item.stack_position?.can_move && next.dossier?.can_move === item.dossier?.can_move &&
    next.stack_position?.aside_revision === item.stack_position?.aside_revision &&
    next.acts?.star_revision === item.acts?.star_revision &&
    next.acts?.cover_revision === item.acts?.cover_revision;
}

const rails = '#threads a[data-thread-id], #outline a[data-topic-id], #thread-title';
const threadId = node => node?.id === 'thread-title' ? node.ownerDocument.getElementById('messages').dataset.threadId :
  node?.dataset.threadId;
export function mountMenus(page, signal, session, { reply, refresh, list }) {
  const { api, bootstrap } = session;
  const doc = page.ownerDocument, win = doc.defaultView;
  const current = () => !signal.aborted && !api.peopleChecking && !page.hidden;
  let topics = [], messages, tools, menu, sheet, filing;
  const tell = text => {
    if (!current()) return;
    if (tools) tools.tell(text);
    else doc.getElementById('reader-status').textContent = text;
  };
  let removeNotice;
  const actions = menuActions(session, signal, current, tell, refresh, list, undo => {
    removeNotice?.();
    removeNotice = showDossierUndo(doc, 'Archived', undo, undefined, 'Undo');
  });
  const bar = messageBar(page, signal, session, {
    current, actions, reply, more: open, tell, busy: () => menu?.open || sheet?.open,
    lookup(card) {
      const item = messages?.get(card.dataset.id);
      return available(item) && item.topic_id === page.dataset.topic ? item : null;
    },
  });
  function file(root, anchor) {
    if (!root || sheet?.open) return;
    filing = root;
    sheet = openWikiFiling({ root: root.id, title: root.stack_position?.name?.text || root.body?.slice(0, 96) || 'Thread',
      anchor, current, binding: { instanceId: bootstrap.instance_id, actorId: bootstrap.actor, authority: bootstrap.authority },
      read: actions.read, send: (request, signal) => api.command(request, { signal, whileBusy: current }), changed: refresh });
  }
  function open(event, key) {
    if (!current() || event.defaultPrevented || doc.querySelector('dialog[open]')) return;
    const node = event.target;
    const rail = node.closest(rails), card = node.closest('.message-card');
    if (card && !key) bar.show(card);
    const anchor = rail ?? card?.querySelector('.message-actions') ?? card;
    if (!anchor || anchor.closest('[hidden]')) return;
    const topic = topics.find(t => t.id === rail?.dataset.topicId);
    let fresh, pinned;
    const id = card?.dataset.id ?? threadId(rail);
    const item = messages?.get(id);
    if (!topic && (!available(item) || item.topic_id !== page.dataset.topic)) return;
    const root = filingRoot(item, messages, bootstrap.actor_kind);
    if (key === 'wiki' && !root || key === 'reply' && item.whisper) return;
    const valid = () => current() && anchor.isConnected && !anchor.closest('[hidden]') &&
      (topic ? topics.includes(topic) : (card ? card.dataset.id : threadId(rail)) === id && sameMessage(item, messages.get(id)) &&
        (!root || sameMessage(root, filingRoot(item, messages, bootstrap.actor_kind))));
    const choose = choice => {
      if (!valid()) return;
      if (topic) return actions.topic(fresh ?? topic, choice);
      if (choice === 'pin' && pinned === undefined) return;
      if (choice === 'reply') return reply(id);
      if (choice === 'fold') return tools.toggle(card);
      if (choice === 'reader') return tools.openReader(card);
      if (choice === 'wiki') return file(root, anchor);
      const address = new URLSearchParams({ topic: item.topic_id, message: id });
      if (choice === 'tab' || choice === 'window') {
        win.open('/clew/?' + address, '_blank', choice === 'tab' ? 'noopener' : 'popup,noopener');
      } else if (['rename', 'Start a new dossier', 'Start a topic from this', 'Move dossier to a new topic',
        'Move to topic…', 'join-up', 'join-down', 'move-up', 'move-down', 'trash'].includes(choice)) {
        // The full editor owns quote selection, destinations and the confirmed
        // neighbour order. A sparse opening cannot safely infer an adjacent thread.
        address.set('land', 'only');
        win.open('/?' + address + menuRouteHash(dossierMenuRoute(choice)), '_blank', 'noopener');
      } else actions.message(item, choice, messages, pinned);
    };
    if (key) { event.preventDefault(); return choose(key); }
    const topicChoices = (source, includeUnavailable = false) =>
      topicMenuItems(source, { actor: bootstrap.actor, includeUnavailable }).map(({ key, label }) => ({
        key, label: label.replace('Mark Done', 'Mark done').replace('Copy Link', 'Copy link').replace('Back to Active', 'Back to active'),
      }));
    const groups = topic ? [topicChoices(topic, true).map(t => ({ ...option(t.key, t.label),
      disabled: !['settings', 'copy'].includes(t.key) }))] : choices(item, card, root, bootstrap.actor);
    if (!groups[0].length) return;
    event.preventDefault();
    menu?.close();
    const shown = menu = presentMenu({ anchor, label: topic ? 'Topic' : card ? card.getAttribute('aria-label') : 'Thread',
      excerpt: rail?.textContent ?? item.body?.slice(0, 120), current: valid, groups, choose,
      restoreTo: event.type === 'keydown' ? node : anchor, closed: () => { menu = null; },
      point: event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : null });
    // Reserve the rows immediately. Only a matching fresh projection may
    // enable a write. Never reopen a menu after Escape or navigation.
    function failed() {
      if (shown?.open && valid()) { shown.close(true); tell('Couldn’t verify this menu. Try again.'); }
    }
    if (topic) {
      void actions.read('topic', { topic_id: topic.id }).then(answer => {
        if (!shown.open || !valid()) return;
        if (answer.topic?.id !== topic.id || answer.topic.workspace_id !== topic.workspace_id) return failed();
        fresh = answer.topic;
        const allowed = topicChoices(fresh);
        for (const entry of groups[0]) shown.confirm(entry.key, allowed.find(t => t.key === entry.key)?.label);
      }).catch(failed);
    } else if (rail) {
      void actions.read('topic_pins', { topic_id: item.topic_id }).then(answer => {
        if (!shown.open || !valid()) return;
        if (answer.topic_id !== item.topic_id || !Array.isArray(answer.pins)) return shown.confirm('pin', null);
        pinned = answer.pins.some(pin => pin.kind === 'dossier' && pin.id === id);
        shown.confirm('pin', pinned ? 'Unpin' : 'Pin');
      }).catch(() => shown.confirm('pin', null));
    }
  }
  const narrow = win.matchMedia('(max-width: 760px)');
  let hold, held;
  function cancelHold() {
    if (hold) win.clearTimeout(hold.timer);
    hold = null;
  }
  page.addEventListener('pointerdown', event => {
    cancelHold();
    held = null;
    const row = event.target.closest(rails);
    if (!narrow.matches || !row || row.id === 'thread-title' || !event.isPrimary || event.button) return;
    const timer = win.setTimeout(() => {
      cancelHold();
      if (!current() || !row.isConnected || !narrow.matches) return;
      held = row;
      open(event);
    }, 460);
    hold = { timer, x: event.clientX, y: event.clientY };
  }, { signal });
  doc.addEventListener('pointermove', event => {
    if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 8) cancelHold();
  }, { signal, passive: true });
  for (const type of ['pointerup', 'pointercancel', 'scroll']) doc.addEventListener(type, cancelHold, { signal, capture: true });
  page.addEventListener('click', event => {
    if (held?.contains(event.target) && event.detail) {
      held = null;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const rail = event.target.closest(rails);
    if (rail && event.detail && (rail.id === 'thread-title' || !narrow.matches) &&
          event.clientX >= rail.getBoundingClientRect().right - (rail.id === 'thread-title' ? 44 : 18)) open(event);
  }, { signal, capture: true });
  // WebKit selects the word under a secondary press before contextmenu.
  // Respect an earlier selection, and leave native link and text tools alone.
  let secondary;
  page.addEventListener('pointerdown', event => {
    secondary = event.button === 2 && doc.getSelection()?.isCollapsed ? event.target : null;
  }, { signal });
  page.addEventListener('contextmenu', event => {
    if (held?.contains(event.target)) return event.preventDefault();
    cancelHold();
    const picked = secondary === event.target;
    secondary = null;
    if (!picked && doc.getSelection()?.isCollapsed === false || event.target.closest('input, textarea, select, [contenteditable], .message-words a, .message-link, .md-code, .md-pre')) return;
    open(event);
    if (picked && event.defaultPrevented) doc.getSelection()?.removeAllRanges();
  }, { signal });
  page.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.metaKey || event.ctrlKey || doc.getSelection()?.isCollapsed === false) return;
    const node = event.target;
    if (!node.matches(rails + ', .message-actions, .message-card') || node !== doc.activeElement) return;
    if (!event.altKey && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return open(event);
    if (node.id === 'thread-title' && (event.key === 'Enter' || event.key === ' ')) return open(event);
    if (!node.matches('.message-card') || event.shiftKey) return;
    if (fileDossierKey(event)) return open(event, 'wiki');
    if (event.altKey) return;
    if (event.key === 'Enter' || event.key.toLowerCase() === 'r') open(event, 'reply');
    if (event.key === ' ') open(event, 'reader');
  }, { signal });
  function check() {
    bar.check();
    if (menu && !menu.current()) menu.close();
    if (sheet?.open && (!current() || !sameMessage(filing, messages?.get(filing.id)))) sheet.close();
  }
  function dismiss() {
    cancelHold();
    bar.hide();
    removeNotice?.();
    menu?.close();
    if (sheet?.open) sheet.close();
  }
  signal.addEventListener('abort', dismiss, { once: true });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) dismiss(); }, { signal });
  return {
    dismiss,
    light: bar.show,
    controls: bar.update,
    get open() { return menu?.open || sheet?.open || bar.open; },
    topics(rows) { topics = rows; check(); },
    messages(rows, handlers) { messages = rows; tools = handlers; check(); },
  };
}
