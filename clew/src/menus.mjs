import { showDossierUndo } from '../../web/dossier-undo-notice.mjs';
import { rails, threadId } from './menu-targets.mjs';
import { openWikiFiling } from '../../web/wiki-filing.mjs';
import { topicMenuItems } from '../../web/topic-menu-items.mjs';
import { dossierMenuRoute, menuRouteHash } from '../../web/menu-route.mjs';
import { messageBar } from './message-bar.mjs';
import { presentMenu } from './menu.mjs';
import { menuActions } from './menu-actions.mjs';
import { closeThread, threadWindows } from './thread-window.mjs';
export { windowView } from './thread-window.mjs';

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

function choices(item, card, root, actor, inReader) {
  const link = option('link', 'Copy link'), file = root && option('wiki', 'File to wiki…', '⌥K');
  const where = [option('tab', 'Tab')];
  if (!window.matchMedia('(max-width: 760px)').matches && !document.getElementById('clew').hasAttribute('data-thread-window')) {
    where.unshift(option('window', 'Window'));
  }
  if (card) {
    const other = item.author_id !== actor;
    return [
      [option('star', item.acts?.starred ? 'Unstar' : 'Star'),
        !item.whisper && option('reply', 'Reply', 'R'),
        other && item.author_kind === 'agent' && option('update', 'Ask for update'),
        other && option('unread', 'Mark unread'),
        !inReader && option('fold', card.dataset.foldLines ? 'Open message' : 'Fold', 'X')],
      [!item.whisper && row('Quote in', option('Start a new dossier', 'This topic'), option('Start a topic from this', 'New topic')),
        row('Open in', ...(inReader ? where : [option('reader', 'Reader'), ...where]))],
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
    [option('mark-done', 'Mark done', '⇧⌘→'), option('aside', 'Archive', '⌃⌘→'), option('close-thread', 'Close', '⌘→')],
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

export function mountMenus(page, signal, session, { reply, refresh, list, room, life, navigate, closed }) {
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
  const selected = () => doc.getElementById('messages').dataset.threadId;
  let removeThreadNotice;
  function notice(result, transfer) {
    removeThreadNotice?.();
    const undo = async () => {
      const restored = await actions.undoThread(result);
      if (!restored || !current()) return;
      removeThreadNotice?.();
      if (!transfer) return refresh();
      const url = new URL('/clew/', location.href);
      url.searchParams.set('topic', transfer.topic);
      url.searchParams.set('message', transfer.target);
      return navigate(url.href, { transfer });
    };
    removeThreadNotice = showDossierUndo(doc, result.done ? 'Marked done' : 'Archived', undo,
      undefined, 'Undo', { duration: 8000, dismissOnUndo: false });
  }
  if (closed?.result) notice(closed.result, closed.transfer);
  signal.addEventListener('abort', () => removeThreadNotice?.(), { once: true });
  async function finish(id, key) {
    if (!current() || !id || page.hasAttribute('data-new-thread')) return;
    const active = selected() === id;
    if (key === 'close-thread') {
      if (active) await closeThread(session, navigate, room(), id, null, current, tell);
      return;
    }
    const item = messages?.get(id);
    if (!available(item) || item.topic_id !== page.dataset.topic) return;
    const result = await actions.message(item, key, messages);
    if (!result || !current()) return;
    if (active && selected() === id && !page.hasAttribute('data-new-thread'))
      return closeThread(session, navigate, room(), id, result, current, tell);
    notice(result);
    void refresh();
  }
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
  function open(event, key, readerCard) {
    const dialog = readerCard && event.currentTarget.closest('dialog.room[open]');
    if (!current() || event.defaultPrevented || (readerCard ?
      !dialog || dialog.dataset.message !== readerCard.dataset.id : doc.querySelector('dialog[open]'))) return;
    const node = event.target;
    const rail = node.closest(rails), card = readerCard ?? node.closest('.message-card');
    if (card && !key && !dialog) bar.show(card);
    const anchor = dialog ? event.currentTarget : rail ?? card?.querySelector('.message-actions') ?? card;
    if (!anchor || anchor.closest('[hidden]')) return;
    const topic = topics.find(t => t.id === rail?.dataset.topicId);
    let fresh, pinned;
    const id = card?.dataset.id ?? threadId(rail);
    const item = messages?.get(id);
    if (!topic && (!available(item) || item.topic_id !== page.dataset.topic)) return;
    const root = filingRoot(item, messages, bootstrap.actor_kind);
    if (key === 'wiki' && !root || key === 'reply' && item.whisper) return;
    const valid = () => current() && (!dialog || (dialog.open && dialog.dataset.message === id && card.isConnected)) &&
      anchor.isConnected && !anchor.closest('[hidden]') &&
      (topic ? topics.includes(topic) : (card ? card.dataset.id : threadId(rail)) === id && sameMessage(item, messages.get(id)) &&
        (!root || sameMessage(root, filingRoot(item, messages, bootstrap.actor_kind))));
    const choose = choice => {
      if (!valid()) return;
      if (topic) return actions.topic(fresh ?? topic, choice);
      if (['close-thread', 'mark-done', 'aside'].includes(choice)) return finish(id, choice);
      if (choice === 'pin' && pinned === undefined) return;
      if (dialog && choice === 'reply') return dialog.querySelector('.room-side textarea')?.focus();
      if (choice === 'reply') return reply(id);
      if (choice === 'fold') return tools.toggle(card);
      if (choice === 'reader') return tools.openReader(card);
      if (choice === 'wiki') return file(root, anchor);
      const address = new URLSearchParams({ topic: item.topic_id, message: id });
      if (choice === 'window') {
        session.windows ??= threadWindows(session, life, navigate);
        void session.windows.open(item, room(), dialog || page, current, tell);
      } else if (choice === 'tab') {
        win.open('/clew/?' + address, '_blank', 'noopener');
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
      disabled: !['settings', 'copy'].includes(t.key) }))] : choices(item, card, root, bootstrap.actor, Boolean(dialog));
    if (!groups[0].length) return;
    event.preventDefault();
    menu?.close();
    const shown = menu = presentMenu({ anchor, label: topic ? 'Topic' : card ? card.getAttribute('aria-label') : 'Thread',
      excerpt: rail?.id === 'held-more' || rail?.id === 'window-actions' ? doc.getElementById('thread-title').textContent :
        rail?.textContent ?? item.body?.slice(0, 120),
      current: valid, groups, choose,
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
  function check() {
    bar.check();
    if (menu && !menu.current()) menu.close();
    if (sheet?.open && (!current() || !sameMessage(filing, messages?.get(filing.id)))) sheet.close();
  }
  function dismiss() {
    bar.hide();
    removeNotice?.();
    menu?.close();
    if (sheet?.open) sheet.close();
  }
  signal.addEventListener('abort', dismiss, { once: true });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) dismiss(); }, { signal });
  return {
    dismiss, invoke: open, finish,
    more(event, card) { open(event, null, card); },
    light: bar.show,
    controls: bar.update,
    get open() { return menu?.open || sheet?.open || bar.open; },
    topics(rows) { topics = rows; check(); },
    messages(rows, handlers) { messages = rows; tools = handlers; check(); },
  };
}
