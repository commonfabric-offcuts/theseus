import { playFinish, recap, showRecap } from './thread-finish.mjs';
import { dossierUndoNotice, showDossierUndo } from '../../web/dossier-undo-notice.mjs';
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

function filed(item) {
  const position = item.stack_position;
  if (!position?.below || position.aside_keep) return;
  return position.aside_done ? { words: 'Already done', label: 'Reopen' } :
    { words: 'Already archived', label: 'Bring back' };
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
  const state = filed(item);
  const filing = state ? [option('reopen', state.label)] :
    [option('mark-done', 'Mark done', '⇧⌘→'), option('aside', 'Archive', '⌃⌘→')];
  return [
    [option('rename', 'Rename'), option('cover', 'Refresh the cover')],
    [{ ...option('pin', 'Pin'), disabled: true }, row('Open in', ...where)],
    [(item.stack_position?.can_move || item.dossier?.can_move) && !item.whisper && row('Move to', option('Move dossier to a new topic', 'New topic…'), option('Move to topic…', 'Another…')),
      row('Join', option('join-up', 'Above'), option('join-down', 'Below')),
      row('Move', option('move-up', 'Up'), option('move-down', 'Down'))],
    [link, file],
    [...filing, option('close-thread', 'Close', '⌘→')],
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
    next.stack_position?.trash_revision === item.stack_position?.trash_revision && next.acts?.trash_revision === item.acts?.trash_revision &&
    next.acts?.star_revision === item.acts?.star_revision &&
    next.acts?.cover_revision === item.acts?.cover_revision;
}

export function mountMenus(page, signal, session, { reply, refresh, list, room, life, navigate, closed, threadRows, completion }) {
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
  let threadNotice, transferring;
  function undoThread() {
    // The Meta press skips the finish. Z can arrive while we are still
    // saving the draft, before the new visit owns the Undo control.
    const pending = transferring;
    if (pending) return () => { pending.skip = 'undo'; };
    return threadNotice?.undo;
  }
  function offer(id, words, label, restore, transfer, summary) {
    threadNotice?.dismiss();
    const ticket = threadNotice = { id };
    const press = async () => {
      if (!current() || threadNotice !== ticket || ticket.busy) return;
      ticket.busy = true;
      let restored;
      try { restored = await restore(); }
      finally { ticket.busy = false; }
      if (!current() || threadNotice !== ticket) return;
      if (!restored) {
        if (ticket.retired) ticket.dismiss();
        return;
      }
      ticket.dismiss();
      if (!transfer || page.hasAttribute('data-new-thread')) return refresh();
      const url = new URL('/clew/', location.href);
      url.searchParams.set('topic', transfer.topic);
      url.searchParams.set('message', transfer.target);
      return navigate(url.href, { transfer });
    };
    function clear() {
      if (threadNotice === ticket) threadNotice = null;
    }
    if (summary) {
      // The summary owns Undo for this visit, including the gap before
      // the topic opens. A later filing supersedes this particular mark.
      const visit = new AbortController();
      const retry = doc.getElementById('retry');
      let fallback;
      ticket.undo = press;
      ticket.dismiss = () => {
        visit.abort();
        fallback?.remove();
        delete completion.failed;
        delete completion.retire;
        delete completion.present;
        clear();
      };
      completion.retire = () => {
        // A live opening can reflect our own inverse before the reply
        // arrives. Let that receipt take the reader back to the draft.
        if (ticket.busy) ticket.retired = true;
        else ticket.dismiss();
      };
      const present = () => {
        fallback?.remove();
        delete completion.failed;
        showRecap(doc, visit.signal, summary, press);
      };
      if (completion.ready) present();
      else {
        completion.present = present;
        completion.failed = () => {
          if (fallback) return;
          fallback = dossierUndoNotice(doc, words, press, label);
          retry.after(fallback);
        };
        if (!retry.hidden) completion.failed();
      }
    } else {
      ticket.dismiss = showDossierUndo(doc, words, press, undefined, label,
        { duration: 8000, dismissOnUndo: false, removed: clear,
          onNotice(node) { if (label === 'Undo') ticket.undo = () => node.querySelector('button').click(); } });
    }
    return ticket;
  }
  function notice(result, transfer) {
    const words = result.done ? 'Marked done' : result.trashed ? 'Moved to Trash' : 'Archived';
    const ticket = offer(result.message_id, words, 'Undo', () => actions.undoThread(result), transfer,
      transfer && result.summary ? result : null);
    if (result.skip === 'undo') void ticket.undo();
  }
  if (closed?.result) notice(closed.result, closed.transfer);
  // A second window may return while this visit is on another thread.
  // Only the live opener should own its notice. Never replace that visit.
  session.windowFiled = result => {
    if (!current()) return;
    notice(result);
    void refresh();
  };
  signal.addEventListener('abort', () => {
    delete session.windowFiled;
    threadNotice?.dismiss();
  }, { once: true });
  async function opener(topic_id, id) {
    const page = await actions.read('topic_messages', { topic_id, message_ids: [id] });
    const item = page?.items?.[0];
    if (page.topic_id != null && page.topic_id !== topic_id || page.items?.length !== 1 ||
        item?.id !== id || item.topic_id !== topic_id || item.stack_position?.root_id !== id) return;
    return item;
  }
  let finishing;
  async function finish(id, key, source, row = threadRows.get(source)) {
    if (finishing || key === 'mark-done' && completion.conversation) return;
    finishing = true;
    const button = doc.getElementById('mark-done');
    button.setAttribute('aria-disabled', 'true');
    try { await fileThread(id, key, source, row); }
    finally {
      transferring = null;
      finishing = false;
      button.removeAttribute('aria-disabled');
    }
  }
  async function fileThread(id, key, source, row) {
    if (!current() || !id || page.hasAttribute('data-new-thread')) return;
    const active = selected() === id;
    if (key === 'close-thread') {
      if (active) await closeThread(session, navigate, room(), id, null, current, tell);
      return;
    }
    const topic = page.dataset.topic;
    const failure = 'Couldn’t confirm this thread. Open it and try again.';
    let item = messages?.get(id);
    if (!item) {
      // More and legacy Keep rows deliberately live outside the reader's
      // message set. Fetch one root, never a page of its replies.
      try { item = await opener(topic, id); } catch { return tell(failure); }
      if (!current() || page.hasAttribute('data-new-thread')) return;
    }
    if (!available(item) || item.topic_id !== topic || item.stack_position?.root_id !== id ||
        source && (!source.isConnected || threadId(source) !== id) ||
        row && (row.id !== id || !Number.isSafeInteger(row.newest))) return tell(failure);
    const state = filed(item);
    if (state && key !== 'trash') {
      const restore = () => actions.message(item, 'reopen', messages);
      if (key !== 'reopen') return offer(id, state.words, state.label, restore);
      const prior = threadNotice;
      if (await restore() && current()) {
        if (prior?.id === id) prior.dismiss();
        void refresh();
      }
      return;
    }
    if (key === 'reopen') return tell('This thread is already open.');
    const snapshot = active && key === 'mark-done' && completion.thread;
    // A short thread can show both cover and messages. Anchor to the
    // message so Undo reserves enough space before the reply mounts.
    const line = snapshot && room().place.visible();
    const place = line && { id: line.id, top: line.top };
    const result = await actions.message(item, key, messages, undefined, row?.newest);
    if (!result || !current()) return;
    if (active && selected() === id && !page.hasAttribute('data-new-thread')) {
      transferring = result;
      threadNotice?.dismiss();
      if (result.done && snapshot?.thread.id === id) {
        result.summary = recap(snapshot, result.done_ms);
        result.loadedDone = completion.loadedDone();
        // Animation failure cannot undo a committed write or suppress Undo.
        try { await playFinish(doc, signal, result); } catch { result.started = null; }
        if (!current()) return;
        if (selected() !== id || page.hasAttribute('data-new-thread')) {
          notice(result);
          return refresh();
        }
      }
      await closeThread(session, navigate, room(), id, result, current, tell, place);
      // A failed device save can veto navigation after Core filed the
      // thread. Keep the draft open and still offer the inverse action.
      if (current() && !page.inert) notice(result);
      return;
    }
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
      if (['close-thread', 'mark-done', 'aside', 'reopen', 'trash'].includes(choice)) return finish(id, choice, rail);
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
        'Move to topic…', 'join-up', 'join-down', 'move-up', 'move-down'].includes(choice)) {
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
    dismiss, invoke: open, finish, undoThread,
    more(event, card) { open(event, null, card); },
    light: bar.show,
    controls: bar.update,
    get open() { return menu?.open || sheet?.open || bar.open; },
    topics(rows) { topics = rows; check(); },
    messages(rows, handlers) { messages = rows; tools = handlers; check(); },
  };
}
