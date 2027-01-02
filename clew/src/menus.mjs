import { showDossierUndo } from '../../web/dossier-undo-notice.mjs';
import { hasMessageActions, pagedThreads, rails, threadId } from './menu-targets.mjs';
import { openWikiFiling } from '../../web/wiki-filing.mjs';
import { same } from '../../web/cleanup.mjs';
import { managesTopic, topicFieldFences } from '../../web/topic-state.mjs';
import { readFailure } from '../../web/freshness.mjs';
import { topicMenuItems } from '../../web/topic-menu-items.mjs';
import { dossierMenuRoute, menuRouteHash } from '../../web/menu-route.mjs';
import { sentenceLight } from './sentence-light.mjs';
import { messageBar } from './message-bar.mjs';
import { presentMenu } from './menu.mjs';
import { menuActions } from './menu-actions.mjs';
import { closeThread, threadWindows } from './thread-window.mjs';
import { mountThreadRename } from './thread-rename.mjs';
export { windowView } from './thread-window.mjs';

const again = request => request?.completion === 'unchanged' && request.expires_ms > Date.now();
const option = (key, text, shortcut) => ({ key, text, shortcut });
const row = (label, ...options) => ({ label, options });
export function filingRoot(item, messages, actorKind) {
  if (actorKind !== 'human' || !hasMessageActions(item) || item.whisper) return;
  const root = messages.get(item.stack_position?.root_id ?? item.id);
  if (hasMessageActions(root) && !root.whisper && root.topic_id === item.topic_id &&
      (root.stack_position?.root_id ?? root.dossier?.root_id) === root.id) return root;
}

function filed(item) {
  const position = item.stack_position;
  if (!position?.below || position.aside_keep) return;
  return position.aside_done ? { words: 'Already done', label: 'Reopen' } :
    { words: 'Already archived', label: 'Bring back' };
}

function choices(item, card, root, actor, inReader, canAsk) {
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
        other && item.author_kind === 'agent' && canAsk && option('update', again(item.acts?.message_refresh) ? 'Ask again' : 'Ask for update'),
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
  const refresh = item.acts?.cover_refresh ?? item.stack_position?.cover_refresh ?? item.stack_position?.cover?.refresh;
  const more = [
    [canAsk && option('cover', again(refresh) ? 'Ask again' : 'Refresh the cover'), file],
    [(item.stack_position?.can_move || item.dossier?.can_move) && !item.whisper && row('Move to', option('Move dossier to a new topic', 'New topic…'), option('Move to topic…', 'Another…')),
      row('Join', option('join-up', 'Above'), option('join-down', 'Below')),
      row('Move', option('move-up', 'Up'), option('move-down', 'Down'))],
    [option('trash', 'Move to Trash', '⌘⌫')],
  ];
  return [
    [...filing, option('close-thread', 'Close', '⌘→')],
    [option('rename', 'Rename'), { ...option('pin', 'Pin'), disabled: true }],
    [where.length === 1 ? option('tab', 'Open in a tab') : { text: 'Open in', submenu: [where] }, link],
    [{ text: 'More', submenu: more }],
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
      item.seq > 0 && item.seq <= row.through && !filed(item) &&
      (!item.stack_position.below || row.kept) &&
      (row.aside == null || item.stack_position.aside_revision === row.aside)) return item;
}

export function mountMenus(page, signal, session, { reply, refresh, list, room, life, navigate, renamePlace, closed, threadRows, explain, request }) {
  const { api, bootstrap } = session;
  const doc = page.ownerDocument, win = doc.defaultView;
  const current = () => !signal.aborted && !api.peopleChecking && !page.hidden;
  let topics = [], messages, tools, menu, sheet, filing;
  const tell = text => {
    if (!current()) return;
    if (tools) tools.tell(text);
    else doc.getElementById('reader-status').textContent = text;
  };
  const rename = mountThreadRename(page, signal, session, current, id => {
    const item = messages?.get(id);
    const position = item?.stack_position;
    const revision = position?.name_revision ?? item?.acts?.name_revision;
    if (hasMessageActions(item) && !item.whisper && item.topic_id === page.dataset.topic &&
        (!position?.root_id || position.root_id === id) && Number.isSafeInteger(revision) && revision >= 0 &&
        threadId(doc.getElementById('thread-title')) === id) return { revision };
  }, () => refresh(true), renamePlace);
  let removeNotice;
  const actions = menuActions(session, signal, current, tell, refresh, list, undo => {
    removeNotice?.();
    removeNotice = showDossierUndo(doc, 'Archived', undo, undefined, 'Undo');
  });
  const selected = () => doc.getElementById('messages').dataset.threadId;
  let threadNotice;
  function offer(id, words, label, restore, transfer) {
    threadNotice?.dismiss();
    const ticket = threadNotice = { id };
    const press = async () => {
      if (!current() || threadNotice !== ticket) return;
      const restored = await restore();
      if (!restored || !current() || threadNotice !== ticket) return;
      ticket.dismiss();
      if (!transfer || page.hasAttribute('data-new-thread')) return refresh();
      const url = new URL('/clew/', location.href);
      url.searchParams.set('topic', transfer.topic);
      url.searchParams.set('message', transfer.target);
      return navigate(url.href, { transfer });
    };
    ticket.dismiss = showDossierUndo(doc, words, press, undefined, label,
      { duration: 8000, dismissOnUndo: false,
        removed() { if (threadNotice === ticket) threadNotice = null; } });
  }
  function notice(result, transfer) {
    offer(result.message_id, result.done ? 'Marked done' : 'Archived', 'Undo', () => actions.undoThread(result), transfer);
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
  async function finish(id, key, source, row = threadRows.get(source), fetched) {
    if (!current() || !id || page.hasAttribute('data-new-thread')) return;
    const active = selected() === id;
    if (key === 'close-thread') {
      if (active) await closeThread(session, navigate, room(), id, null, current, tell);
      return;
    }
    const topic = page.dataset.topic;
    const failure = 'Couldn’t confirm this thread. Open it and try again.';
    let item = fetched ?? messages?.get(id);
    if (!item) {
      // More and legacy Keep rows deliberately live outside the reader's
      // message set. Fetch one root, never a page of its replies.
      try { item = await opener(topic, id); } catch { return tell(failure); }
      if (!current() || page.hasAttribute('data-new-thread')) return;
    }
    if (!hasMessageActions(item) || item.topic_id !== topic || item.stack_position?.root_id !== id ||
        source && (!source.isConnected || threadId(source) !== id) ||
        row && (row.id !== id || !Number.isSafeInteger(row.newest))) return tell(failure);
    const state = filed(item);
    if (state) {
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
    const result = await actions.message(item, key, messages, undefined, row?.newest);
    if (!result || !current()) return;
    if (active && selected() === id && !page.hasAttribute('data-new-thread')) {
      await closeThread(session, navigate, room(), id, result, current, tell);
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
      return hasMessageActions(item) && item.topic_id === page.dataset.topic ? item : null;
    },
  });
  const { clear: clearLight, point } = sentenceLight(page, signal, room, () => current() && !menu?.open && !sheet?.open && !bar.open);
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
    // The title's expanded state belongs to the cover, even when a
    // context-menu gesture starts on the title words.
    const titleMenu = !key && rail?.matches('.thread-title-button') && doc.getElementById(
      rail.id === 'thread-title' ? 'thread-more' : session.windowView ? 'window-actions' : 'held-more');
    const anchor = dialog ? event.currentTarget : titleMenu || rail || card?.querySelector('.message-actions') || card;
    if (!anchor || anchor.closest('[hidden]')) return;
    const topic = topics.find(t => t.id === rail?.dataset.topicId);
    let fresh, pinned;
    const id = card?.dataset.id ?? threadId(rail);
    const item = fetched ?? messages?.get(id);
    const row = pagedThreads.get(rail);
    if (!item && row && row.id === id && !row.blocked) {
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
        read: async until => {
          const answer = await actions.read('topic_messages', { topic_id: topicId, message_ids: [id] }, until);
          const opener = checkedOpener(answer, topicId, row);
          if (!key && opener && !until.aborted) await room().statusLine.prepareCoverMenu(opener);
          return answer;
        } });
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
      if (['close-thread', 'mark-done', 'aside', 'reopen'].includes(choice)) {
        return finish(id, choice, rail, threadRows.get(rail), fetched);
      }
      if (choice === 'pin' && pinned === undefined) return;
      if (dialog && choice === 'reply') return dialog.querySelector('.room-side textarea')?.focus();
      if (choice === 'reply') return reply(id);
      if (choice === 'fold') return tools.toggle(card);
      if (choice === 'reader') return tools.openReader(card);
      if (choice === 'update' || choice === 'cover') {
        // A paged opener isn't in the live message map. After permission
        // returns, read its act again even if the rail is unchanged.
        let latest = fetched;
        const reload = fetched && (async () => {
          if (!valid()) return false;
          const answer = await actions.read('topic_messages', { topic_id: item.topic_id, message_ids: [id] }, signal);
          latest = checkedOpener(answer, item.topic_id, row);
          return sameMessage(item, latest);
        });
        return room().statusLine.menu(doc, item, choice, () => valid() && (fetched ? latest : messages.get(id)), reload);
      }
      if (choice === 'wiki') return file(root, anchor, fetched ? valid : undefined);
      const address = new URLSearchParams({ topic: item.topic_id, message: id });
      if (choice === 'rename') {
        if (threadId(doc.getElementById('thread-title')) === id && doc.getElementById('all-threads').hidden) {
          return rename.begin(id, anchor);
        }
        const url = new URL('/clew/?' + address, win.location.href);
        if (session.windowView) url.hash = win.location.hash;
        return navigate(url.href, { renameTo: id });
      }
      if (choice === 'window') {
        session.windows ??= threadWindows(session, life, navigate);
        void session.windows.open(item, room(), dialog || page, current, tell);
      } else if (choice === 'tab') {
        win.open('/clew/?' + address, '_blank', 'noopener');
      } else if (['Start a new dossier', 'Start a topic from this', 'Move dossier to a new topic',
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
      disabled: !['settings', 'copy'].includes(t.key) }))] : choices(item, card, root, bootstrap.actor, Boolean(dialog),
        room().statusLine.canAsk(item, card ? 'update' : 'cover'));
    if (!groups[0].length) return;
    event.preventDefault();
    menu?.close();
    const shown = menu = presentMenu({ anchor, label: topic ? 'Topic' : card ? card.getAttribute('aria-label') : 'Thread',
      excerpt: rail?.matches('.thread-title-button, #thread-more, #held-more, #window-actions') ? doc.getElementById('thread-title').textContent :
        rail?.matches('a') ? rail.firstElementChild.textContent : rail?.textContent ?? item.body?.slice(0, 120),
      current: valid, groups, choose,
      restoreTo: event.type === 'keydown' || titleMenu ? rail ?? node : anchor, closed: () => { menu = null; },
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
    clearLight();
    bar.hide();
    removeNotice?.();
    menu?.close();
    if (sheet?.open) sheet.close();
  }
  signal.addEventListener('abort', dismiss, { once: true });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) dismiss(); }, { signal });
  return {
    dismiss, invoke: open, finish, rename: rename.begin,
    more(event, card) { open(event, null, card); },
    light: bar.show, point,
    controls: bar.update,
    get open() { return menu?.open || sheet?.open || bar.open; },
    topics(rows) { topics = rows; check(); },
    messages(rows, handlers) { messages = rows; tools = handlers; check(); rename.update(); },
  };
}
