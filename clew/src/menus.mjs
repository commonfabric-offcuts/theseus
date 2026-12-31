import { showDossierUndo } from '../../web/dossier-undo-notice.mjs';
import { hasMessageActions, pagedThreads, rails, threadId } from './menu-targets.mjs';
import { openWikiFiling } from '../../web/wiki-filing.mjs';
import { same } from '../../web/cleanup.mjs';
import { managesTopic, topicFieldFences } from '../../web/topic-state.mjs';
import { readFailure } from '../../web/freshness.mjs';
import { topicMenuItems } from '../../web/topic-menu-items.mjs';
import { dossierMenuRoute, menuRouteHash } from '../../web/menu-route.mjs';
import { messageBar } from './message-bar.mjs';
import { presentMenu } from './menu.mjs';
import { menuActions } from './menu-actions.mjs';
import { threadWindows } from './thread-window.mjs';
export { windowView } from './thread-window.mjs';

const option = (key, text, shortcut) => ({ key, text, shortcut });
const row = (label, ...options) => ({ label, options });
export function filingRoot(item, messages, actorKind) {
  if (actorKind !== 'human' || !hasMessageActions(item) || item.whisper) return;
  const root = messages.get(item.stack_position?.root_id ?? item.id);
  if (hasMessageActions(root) && !root.whisper && root.topic_id === item.topic_id &&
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
    [option('mark-done', 'Mark done', '⇧⌘→'), option('aside', 'Archive', '⌃⌘→'), option('keep-dossier', 'Close', '⌘→')],
    [option('trash', 'Move to Trash', '⌘⌫')],
  ];
}

// A draft save or another arrival can replace the objects in the working
// set. Keep a menu across that refresh only while the addressed act is safe.
function sameMessage(item, next) {
  return hasMessageActions(next) && next.topic_id === item.topic_id && next.id === item.id &&
    next.revision === item.revision && next.whisper === item.whisper &&
    next.stack_position?.root_id === item.stack_position?.root_id &&
    next.stack_position?.can_move === item.stack_position?.can_move && next.dossier?.can_move === item.dossier?.can_move &&
    next.stack_position?.aside_revision === item.stack_position?.aside_revision &&
    next.acts?.star_revision === item.acts?.star_revision &&
    next.acts?.cover_revision === item.acts?.cover_revision;
}

// List projections also change for unread counts, badge updates and sorting.
// Only an identity, action or permission change retires this menu.
export function sameTopic(topic, next, actor) {
  return next?.id === topic.id && next.workspace_id === topic.workspace_id && next.kind === topic.kind &&
    same(topicFieldFences(topic, 'state'), topicFieldFences(next, 'state')) && !!next.archived === !!topic.archived &&
    !!next.reader_may_say === !!topic.reader_may_say && managesTopic(next, actor) === managesTopic(topic, actor);
}

export function checkedOpener(answer, topic, row) {
  const item = answer.items?.[0];
  if (Array.isArray(answer.items) && answer.items.length === 1 && !row.blocked &&
      (answer.topic_id == null || answer.topic_id === topic) && hasMessageActions(item) && item.topic_id === topic &&
      item.id === row.id && item.stack_position?.root_id === row.id && Number.isSafeInteger(item.seq) &&
      item.seq > 0 && item.seq <= row.through && !item.stack_position.below) return item;
}

export function mountMenus(page, signal, session, { reply, refresh, list, room, life, navigate, explain, request }) {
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
      return hasMessageActions(item) && item.topic_id === page.dataset.topic ? item : null;
    },
  });
  function file(root, anchor, valid = () => current() && sameMessage(root, messages?.get(root.id))) {
    if (!root || sheet?.open) return;
    filing = valid;
    sheet = openWikiFiling({ root: root.id, title: root.stack_position?.name?.text || root.body?.slice(0, 96) || 'Thread',
      // The open sheet tracks the row. A committed fact's Undo belongs
      // to the visit and must survive closing the list that supplied it.
      anchor, current, binding: { instanceId: bootstrap.instance_id, actorId: bootstrap.actor, authority: bootstrap.authority },
      read: actions.read, send: (request, signal) => api.command(request, { signal, whileBusy: current }), changed: refresh });
  }
  function open(event, key, readerCard, fetched) {
    const dialog = readerCard && event.currentTarget.closest('dialog.room[open]');
    if (!current() || event.defaultPrevented) return;
    if (readerCard && (!dialog || dialog.dataset.message !== readerCard.dataset.id)) return;
    if (!readerCard && doc.querySelector('dialog[open]')) {
      return explain('A dialog is open. Close it or reload to use actions.');
    }
    const node = event.target;
    const rail = node.closest(rails), card = readerCard ?? node.closest('.message-card');
    if (card && !key && !dialog) bar.show(card);
    const anchor = dialog ? event.currentTarget : rail ?? card?.querySelector('.message-actions') ?? card;
    if (!anchor || anchor.closest('[hidden]')) return;
    const topic = topics.find(t => t.id === rail?.dataset.topicId);
    let fresh, pinned;
    const id = card?.dataset.id ?? threadId(rail);
    const item = fetched ?? messages?.get(id);
    const row = pagedThreads.get(rail);
    if (!item && row && row.id === id) {
      event.preventDefault();
      const topicId = page.dataset.topic;
      const { type, clientX, clientY } = event;
      const point = type === 'contextmenu' ? { x: clientX, y: clientY } : null;
      menu?.close();
      return request(rail, (_, answer) => {
        if (!rail.isConnected || !page.contains(rail) || !rail.getClientRects().length ||
            rail.closest('[hidden], [inert]') || !same(pagedThreads.get(rail), row) || threadId(rail) !== id ||
            page.dataset.topic !== topicId || messages?.has(id)) return explain('The list changed. Open actions again.');
        const opener = checkedOpener(answer, topicId, row);
        if (!opener) return explain('Couldn’t confirm this thread. Open the thread to check.');
        open({ target: rail, type, clientX, clientY, preventDefault() {} }, key, null, opener);
      }, { point, retryable: !key, retried: event.retried, expires: event.expires,
        keyboard: type === 'keydown' ? rail : null,
        read: until => actions.read('topic_messages', { topic_id: topicId, message_ids: [id] }, until) });
    }
    if (!topic && (!hasMessageActions(item) || item.topic_id !== page.dataset.topic)) {
      if (rail) {
        event.preventDefault();
        explain(rail.dataset.topicId ? 'This topic is no longer in the list. Reload to check access.' :
          'Open the thread first to use its actions.');
      }
      return;
    }
    const rows = fetched ? new Map([[id, item]]) : messages;
    const root = filingRoot(item, rows, bootstrap.actor_kind);
    if (key === 'wiki' && !root || key === 'reply' && item.whisper) return;
    const valid = () => current() && (!dialog || (dialog.open && dialog.dataset.message === id && card.isConnected)) &&
      anchor.isConnected && !anchor.closest('[hidden]') &&
      (topic ? rail.dataset.topicId === topic.id && sameTopic(topic, topics.find(t => t.id === topic.id), bootstrap.actor) :
        fetched ? !messages?.has(id) && threadId(rail) === id &&
          same(pagedThreads.get(rail), row) && !rail.closest('[inert]') && page.dataset.topic === item.topic_id :
        (card ? card.dataset.id : threadId(rail)) === id && sameMessage(item, messages.get(id)) &&
        (!root || sameMessage(root, filingRoot(item, messages, bootstrap.actor_kind))));
    const choose = choice => {
      if (!valid()) return;
      if (topic) {
        if (fresh || choice === 'settings' || choice === 'copy') return actions.topic(fresh ?? topic, choice);
        return;
      }
      if (choice === 'pin' && pinned === undefined) return;
      if (dialog && choice === 'reply') return dialog.querySelector('.room-side textarea')?.focus();
      if (choice === 'reply') return reply(id);
      if (choice === 'fold') return tools.toggle(card);
      if (choice === 'reader') return tools.openReader(card);
      if (choice === 'wiki') return file(root, anchor, fetched ? valid : undefined);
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
      } else actions.message(item, choice, rows, pinned, fetched ? row.through : undefined);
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
        rail?.matches('a') ? rail.firstElementChild.textContent : rail?.textContent ?? item.body?.slice(0, 120),
      current: valid, groups, choose,
      restoreTo: event.type === 'keydown' ? node : anchor, closed: () => { menu = null; },
      point: event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : null });
    // Reserve the rows immediately. Only a matching fresh projection may
    // enable a write. Never reopen a menu after Escape or navigation.
    if (topic) {
      const timeout = AbortSignal.timeout(4500);
      const until = AbortSignal.any([shown.signal, timeout]);
      function refused() {
        shown.close(true);
        explain('Couldn’t confirm access to this topic. Reload to check.');
      }
      void actions.read('topic', { topic_id: topic.id }, until).then(answer => {
        if (!shown.open || !valid()) return;
        if (answer.topic?.id !== topic.id || answer.topic.workspace_id !== topic.workspace_id ||
            answer.topic.kind === 'conversation') return refused();
        const allowed = topicChoices(answer.topic);
        fresh = answer.topic;
        for (const entry of groups[0]) shown.confirm(entry.key, allowed.find(t => t.key === entry.key)?.label);
      }, error => {
        if (!shown.open || !valid()) return;
        const { kind } = readFailure(error);
        if (kind !== 'retry' && !(timeout.aborted && error.name === 'TimeoutError')) return refused();
        shown.unverified();
      });
    } else if (rail) {
      void actions.read('topic_pins', { topic_id: item.topic_id }, shown.signal).then(answer => {
        if (!shown.open || !valid()) return;
        if (answer.topic_id !== item.topic_id || !Array.isArray(answer.pins)) return shown.confirm('pin', null);
        pinned = answer.pins.some(pin => pin.kind === 'dossier' && pin.id === id);
        shown.confirm('pin', pinned ? 'Unpin' : 'Pin');
      }).catch(() => shown.confirm('pin', null));
    }
  }
  function check() {
    bar.check();
    if (menu && !menu.current()) {
      const topic = menu.topic;
      menu.close();
      if (topic) explain('The topic or your access changed. Open actions again.');
    }
    if (sheet?.open && !filing()) sheet.close();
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
    dismiss, invoke: open,
    more(event, card) { open(event, null, card); },
    light: bar.show,
    controls: bar.update,
    get open() { return menu?.open || sheet?.open || bar.open; },
    topics(rows) { topics = rows; check(); },
    messages(rows, handlers) { messages = rows; tools = handlers; check(); },
  };
}
