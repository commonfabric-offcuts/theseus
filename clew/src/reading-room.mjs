import { pieceFailed } from './recovery.mjs';
// Loaded on a Reader gesture. Use the same formatter, journal and sender
// as the thread. A second writer never takes over the same destination.
import { rangeOf, sourcePosition } from '../../web/message-format.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { drawWords } from './words.mjs';
import { mountReply, quoteText } from './reply.mjs';
import { faceTone, initials } from './cards.mjs';

function node(tag, name, label) {
  const el = document.createElement(tag);
  if (name) el.className = name;
  if (label) el.textContent = label;
  return el;
}
function button(label, run, name) {
  const el = node('button', name, label);
  el.type = 'button';
  el.onclick = run;
  return el;
}
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const text = item => (item.body ?? '').replace(/\s+/g, ' ').trim();

// Retry an uncertain write with the same operation and exact fence.
const stars = new Map();
function starButton(room, target, signal, notice) {
  const { id, topic_id, acts } = target;
  const { instance_id, actor, authority: { authority_id, authority_epoch } } = room.bootstrap;
  const authority = { authority_id, authority_epoch };
  const scope = JSON.stringify([instance_id, actor, authority, id]);
  const control = button('', toggle, 'room-star');
  let state = acts;
  function display(next) {
    state = next;
    control.textContent = state.starred ? '★' : '☆';
    control.setAttribute('aria-pressed', String(state.starred));
    control.setAttribute('aria-label', state.starred ? 'Unstar message' : 'Star message');
  }
  async function toggle() {
    const live = room.views.messages.get(id);
    if (signal.aborted || !live || live.removal || live.withheld || live.revision !== target.revision) return;
    if (live.acts?.star_revision > state.star_revision) {
      display(live.acts);
      return notice('The star changed. Check it before pressing again.');
    }
    control.disabled = true;
    const previous = stars.get(scope);
    const request = previous?.expected.star_revision === state.star_revision ? previous :
      { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'message.star', target: { message_id: id },
        args: { starred: !state.starred }, expected: { authority, star_revision: state.star_revision } };
    stars.set(scope, request);
    try {
      const receipt = await room.api.command(request, { signal });
      if (signal.aborted || stars.get(scope) !== request) return;
      if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== instance_id ||
          receipt.kind !== request.kind || receipt.recorded !== true) throw Error();
      const result = receipt.result;
      if (receipt.status === 'committed' && !receipt.error && result?.message_id === id &&
          result.topic_id === topic_id && result.starred === request.args.starred &&
          result.star_revision === state.star_revision + 1) {
        display(result);
        notice('');
      } else if (receipt.status === 'rejected' && receipt.error?.code && result === null) {
        notice('Couldn’t save the star. Check the latest version.');
      } else throw Error();
      stars.delete(scope);
      void room.refresh();
    } catch {
      if (!signal.aborted) notice('Star unconfirmed. Press again to check.');
    } finally { control.disabled = false; }
  }
  if (Number.isSafeInteger(acts?.star_revision) && acts.star_revision >= 0 && typeof acts.starred === 'boolean') display(acts);
  else control.hidden = true;
  return control;
}

// Use offsets in the author's Markdown, not the rendered length of a
// link or the displayed text of an image, change mark or Copy control.
export function selectedWords(body, source, selection) {
  if (!selection?.rangeCount || selection.isCollapsed) return '';
  const range = selection.getRangeAt(0);
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return '';
  const start = sourcePosition(range.startContainer, range.startOffset);
  const end = sourcePosition(range.endContainer, range.endOffset, true);
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 &&
    end > start && end <= source.length ? source.slice(start, end) : '';
}

function splitter(dialog) {
  const grip = node('div', 'room-divider');
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-label', 'Reply width');
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-valuemin', '25');
  grip.setAttribute('aria-valuemax', '55');
  let size = 35;
  function set(value) {
    size = Math.max(25, Math.min(55, Math.round(value)));
    dialog.style.setProperty('--reply-width', size + '%');
    grip.setAttribute('aria-valuenow', String(size));
  }
  set(size);
  grip.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    set(size + (event.key === 'ArrowLeft' ? 1 : -1) * (event.shiftKey ? 10 : 2));
  };
  grip.onpointerdown = event => grip.setPointerCapture(event.pointerId);
  grip.onpointermove = event => {
    if (grip.hasPointerCapture(event.pointerId)) set(100 * (1 - event.clientX / dialog.clientWidth));
  };
  return grip;
}

let styles;
function loadStyles() {
  return styles ??= new Promise((resolve, reject) => {
    const link = node('link');
    link.rel = 'stylesheet';
    link.href = new URL('./reading-room.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); styles = undefined; reject(Error('Reader styles unavailable.')); };
    document.head.append(link);
  });
}

export async function showReader(dialog, room, host, first, signal, track) {
  await loadStyles();
  if (signal.aborted || !dialog.open) return;
  const pane = node('article', 'room-message'), bar = node('nav', 'room-bar');
  const meta = node('div', 'room-meta'), body = node('div', 'message-words room-words');
  body.tabIndex = -1;
  const side = node('aside', 'room-side'), slot = node('div', 'room-slot');
  const status = node('p', 'room-notice'), neighbors = node('nav', 'room-neighbors');
  const notice = value => { status.textContent = value; };
  status.setAttribute('role', 'status');
  side.append(node('h2', '', 'Your reply'), slot, status);
  const back = button('‹ Back', () => go(null), 'room-back');
  const up = button('↑', () => step(-1)), down = button('↓', () => step(1));
  up.setAttribute('aria-label', 'Previous message');
  down.setAttribute('aria-label', 'Next message');
  const title = node('strong', '', document.getElementById('thread-title').textContent);
  const preview = node('span', 'room-preview'), position = node('span', 'room-position');
  bar.append(back, title, preview, up, down, position);
  const cite = button('Quote', quote, 'room-quote');
  cite.onpointerdown = event => event.preventDefault();
  const editing = node('div', 'room-edit');
  editing.hidden = true;
  pane.append(bar, meta, body, editing);
  dialog.replaceChildren(pane, splitter(dialog), side, neighbors);
  dialog.classList.add('room');
  document.documentElement.classList.add('reading-room');
  let item, writer, child, restore, retire, passage, leaving = false, stay = false;
  const cards = () => [...host.querySelectorAll('.message-card')].map(card =>
    room.views.messages.get(card.dataset.id)).filter(m => m && !m.removal && !m.withheld);
  const card = id => host.querySelector('.message-card[data-id="' + CSS.escape(id) + '"]');
  const author = m => m.author_id === room.bootstrap.actor ? 'You' :
    card(m.id)?.querySelector('.message-name')?.textContent || m.author_id;
  const same = () => !signal.aborted && dialog.open;
  function retirePage() {
    stopEdit();
    retire?.();
    restore?.();
    child?.abort();
    delete room.keep;
    delete room.readerPassage;
    writer = child = restore = retire = passage = undefined;
  }
  signal.addEventListener('abort', () => {
    retirePage();
    document.documentElement.classList.remove('reading-room');
  }, { once: true });

  function quote() {
    if (edit || !writer || !passage || item.preview) return;
    quoteText(writer, item, passage);
    choose('');
  }
  function choose(value) {
    passage = value;
    cite.textContent = value ? 'Quote selection' : 'Quote';
    cite.disabled = Boolean(edit) || !writer || item.preview || writer.field.readOnly;
  }
  cite.onclick = () => {
    if (!passage) choose(item.body);
    quote();
  };
  document.addEventListener('selectionchange', () => {
    if (same() && item && !item.preview && body.contains(document.getSelection()?.anchorNode)) {
      choose(selectedWords(body, item.body, document.getSelection()));
    }
  }, { signal });
  body.onclick = event => {
    if (item.preview || event.target.closest('a,button') || !document.getSelection()?.isCollapsed) return;
    // drawPassages gives each sentence its own mapped span, including
    // trailing whitespace up to the start of the following sentence.
    const sentence = event.target.closest('[data-start][data-end]');
    if (!sentence || sentence.parentNode !== body) return;
    const start = Number(sentence.dataset.start);
    const words = item.body.slice(start, Number(sentence.dataset.end)).trimEnd();
    const range = rangeOf(sentence, start, start + words.length);
    if (!range) return;
    body.focus({ preventScroll: true });
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    choose(words);
  };
  async function go(next) {
    if (leaving || !same() || (next && edit)) return;
    leaving = true;
    try {
      if (writer && !await writer()) return;
      if (keepEdit) {
        const current = edit, version = writer?.editor.localVersion;
        if (!await keepEdit() || current !== edit || version !== writer?.editor.localVersion) return;
      }
      if (!same()) return;
      if (next && !card(next.id)) return notice('This message changed. Return to the thread.');
      retirePage();
      if (!next) dialog.close();
      else draw(room.views.messages.get(next.id));
    } finally { leaving = false; }
  }
  let loading = false;
  async function step(delta) {
    if (edit || loading || leaving || !same()) return;
    const current = child.signal;
    const gap = room.paging.gap(item.id, delta);
    if (gap) {
      loading = true;
      notice('Loading messages…');
      try {
        await room.paging.load(gap);
        if (current.aborted || !same()) return;
        // Each gesture fetches at most one bounded page. A sparse view
        // must never present the far side of a gap as the next reply.
        const remaining = room.paging.gap(item.id, delta);
        if (remaining) return notice(remaining.cursor === gap.cursor ?
          'Couldn’t open that message. Try again.' : 'More messages remain. Press again to continue.');
        notice('');
      } finally { loading = false; }
    }
    const all = cards(), index = all.findIndex(m => m.id === item.id);
    if (index >= 0 && all[index + delta]) await go(all[index + delta]);
  }
  let edit, keepEdit;
  // The card was repainted. Refresh the message without replacing the
  // reply or Edit field. A concurrent revision waits for Edit to finish.
  room.refreshReader = live => {
    if (!live || live.id !== item.id || live.topic_id !== item.topic_id || live.author_id !== item.author_id ||
        live.removal || live.withdrawal || live.withheld) return false;
    if (live.revision === item.revision) {
      // A refresh can arrive either side of the full-text read. The feed
      // owns the new permissions. Only the words and comparison are clipped.
      if (item.preview && live.preview) item = live;
      else if (live.preview) showRevision(expanded(live, item));
      else if (item.preview || live.body === item.body) showRevision(live);
      else return false;
      return true;
    }
    return Boolean(edit) && live.author_id === room.bootstrap.actor;
  };
  signal.addEventListener('abort', () => { delete room.refreshReader; }, { once: true });
  const action = button('Edit', startEdit, 'room-edit-button');
  function offerEdit() {
    dialog.toggleAttribute('data-editing', Boolean(edit));
    action.hidden = room.bootstrap.actor_kind !== 'human' || item.author_id !== room.bootstrap.actor ||
      Boolean(item.withdrawal || item.preview || item.removal || item.withheld || edit);
  }
  function stopEdit() {
    if (!edit) return;
    edit.abort();
    edit = keepEdit = undefined;
    editing.hidden = true;
    editing.replaceChildren();
    body.hidden = false;
    offerEdit();
    choose('');
  }
  // Updates elsewhere may replace the edited card. Keep the pending
  // draft, but never keep a removed, hidden or reassigned message here.
  function expanded(card, full) {
    return { ...card, body: full.body, struck: full.struck, preview: false };
  }
  function showRevision(next) {
    item = next;
    track(next.id);
    preview.textContent = text(item);
    meta.querySelector('.room-star').replaceWith(starButton(room, item, child.signal, notice));
    retire?.();
    offerEdit();
    showBody(child.signal);
    choose('');
  }
  function finishEdit(state, result) {
    const live = room.views.messages.get(item.id);
    stopEdit();
    notice('');
    if (live?.revision > item.revision) showRevision(live);
    else if (result && result.revision > item.revision) showRevision({ ...item, ...result });
    if (state === 'saved') void room.refreshSaved();
    else if (state === 'discarded') void room.refresh();
    navigation();
    meta.querySelector('.room-more').focus({ preventScroll: true });
  }
  async function startEdit() {
    if (!same() || edit || action.hidden || leaving || loading || room.api.peopleChecking) return;
    const current = edit = new AbortController();
    choose('');
    navigation();
    offerEdit();
    notice('Opening edit…');
    // A late import or edit_open must not steal focus from a newer reply.
    side.addEventListener('focusin', () => {
      if (editing.hidden) {
        stopEdit();
        notice('');
        navigation();
      }
    }, { signal: current.signal, once: true });
    let loaded = false;
    try {
      const { editWords } = await import('./room-edit.mjs');
      if (current.signal.aborted) return;
      loaded = true;
      const warning = "Your last change isn't saved yet. Try again in a moment.";
      const clear = event => {
        // Keep the warning visible while Escape tries to leave again.
        if (event.key !== 'Escape' && status.textContent === warning) notice('');
      };
      editing.addEventListener('keydown', clear, { signal: current.signal });
      editing.addEventListener('input', clear, { signal: current.signal });
      const keep = await editWords(room, item, editing, body, current.signal, finishEdit, () => notice(warning));
      if (!current.signal.aborted) {
        keepEdit = keep;
        notice('');
      }
    } catch (error) {
      if (!current.signal.aborted) {
        finishEdit();
        if (loaded) notice(error.message || 'Couldn’t open Edit.');
        else { notice(''); pieceFailed('Edit', signal, { id: item.id }); }
      }
    }
  }
  async function leave(event) {
    event.preventDefault();
    const current = edit;
    if (!current) return go(null);
    if (keepEdit && !await keepEdit()) return;
    if (current === edit) finishEdit();
  }
  dialog.oncancel = leave;
  dialog.addEventListener('keydown', event => {
    // Let the field dismiss its mention picker first. Consume an unhandled
    // Escape before repeated presses can trigger a non-cancelable dialog cancel.
    if (edit && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing &&
        event.keyCode !== 229 && !event.target.closest('[role=menu]')) void leave(event);
  }, { signal });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.target.closest('[role=menu], .room-edit')) return;
    const key = event.key, writing = event.target.matches('textarea,input,[contenteditable]');
    if (event.metaKey && ['ArrowUp', 'ArrowDown'].includes(key) && !writing) {
      event.preventDefault();
      step(key === 'ArrowUp' ? -1 : 1);
    } else if (event.metaKey && event.shiftKey && key.toLowerCase() === 'c' && !item.preview) {
      event.preventDefault();
      navigator.clipboard.writeText(item.body).catch(() => notice('Couldn’t copy these words.'));
    } else if (!writing && event.metaKey && key.toLowerCase() === 'a' && !edit && !item.preview) {
      event.preventDefault();
      body.focus({ preventScroll: true });
      document.getSelection().selectAllChildren(body);
      choose(item.body);
    } else if (key === 'Enter' && writing && (event.metaKey || event.altKey)) {
      stay = event.altKey || event.shiftKey;
      if (event.metaKey && event.shiftKey && !event.target.value && !writer?.editor.draft.attachments.length) {
        event.preventDefault();
        event.stopPropagation();
        void go(null);
      }
    } else if (key === 'Enter' && passage && !writing && !event.target.closest('button,a')) {
      event.preventDefault();
      quote();
    }
  }, { signal, capture: true });

  function neighbor(m, label, delta) {
    if (room.paging.gap(item.id, delta)) {
      const gap = button(label + ' message…', () => step(delta));
      gap.disabled = Boolean(edit);
      return gap;
    }
    if (!m) return node('span');
    const control = button('', () => step(delta));
    control.disabled = Boolean(edit);
    const note = node('span');
    note.append(node('strong', '', author(m)), ' ' + text(m));
    control.append(node('small', '', label + ', ' + time.format(m.sent_ms)), note);
    return control;
  }
  function navigation() {
    if (!same() || !item) return;
    const all = cards(), index = all.findIndex(m => m.id === item.id);
    if (index < 0) return;
    up.disabled = Boolean(edit) || index <= 0 && !room.paging.gap(item.id, -1);
    down.disabled = Boolean(edit) || index >= all.length - 1 && !room.paging.gap(item.id, 1);
    position.hidden = room.paging.sparse;
    position.textContent = position.hidden ? '' : index + 1 + ' of ' + all.length;
    neighbors.replaceChildren(neighbor(all[index - 1], 'Previous', -1), neighbor(all[index + 1], 'Next', 1));
  }
  room.navigate = navigation;
  signal.addEventListener('abort', () => {
    if (room.navigate === navigation) delete room.navigate;
  }, { once: true });
  function draw(next) {
    if (!next || next.removal || next.withheld) return dialog.close();
    item = next;
    track(item.id);
    child = new AbortController();
    const current = child.signal;
    room.readerPassage = { words: body, id: item.id, quote(excerpt) {
      if (current.aborted || !same() || edit || !writer || item.preview) return;
      choose(excerpt);
      quote();
    } };
    navigation();
    preview.textContent = text(item);
    const face = node('span', 'room-face message-face', initials(author(item)));
    face.dataset.tone = faceTone(item.writer_id || item.author_id);
    const more = button('More', async event => {
      const target = card(item.id);
      if (!target) return;
      if (room.more) return room.more(event, target);
      // The standalone thread has only its fold menu. Hand it the
      // selected message once the dialog releases its focus trap.
      await go(null);
      if (!dialog.open && target.isConnected) target.querySelector('.message-actions')?.click();
    }, 'room-more');
    more.setAttribute('aria-haspopup', 'menu');
    meta.replaceChildren(face, node('strong', '', author(item)),
      node('time', '', time.format(item.sent_ms)), cite, action, starButton(room, item, current, notice), more);
    offerEdit();
    slot.textContent = item.whisper ? 'Replies to private messages are unavailable here.' : 'Opening reply…';
    notice('');
    choose('');
    dialog.scrollTop = pane.scrollTop = side.scrollTop = 0;
    dialog.setAttribute('aria-label', 'Reader');
    dialog.dataset.message = item.id;
    showBody(current);
    if (!item.whisper) void openReply(item, current);
    body.focus({ preventScroll: true });
  }
  function showBody(current) {
    body.replaceChildren();
    if (item.preview) {
      retire = undefined;
      body.textContent = 'Loading the complete message…';
      void complete(item, current);
    } else retire = drawWords(body, item, room, () => choose(''), meta.querySelector('time'));
  }
  async function complete(target, current) {
    try {
      const source = checkedView(await room.api.view('source', { kind: 'message', id: target.id },
        { signal: current, readClass: 'foreground' }), room.bootstrap.instance_id);
      if (current.aborted || !same() || !item.preview) return;
      if (source.source_ref?.kind !== 'message' || source.source_ref.id !== target.id ||
          source.topic_id !== target.topic_id || source.revision !== target.revision ||
          source.preview || source.removal || source.withheld || typeof source.body !== 'string') throw Error();
      showRevision(item === target ? { ...target, ...source, preview: false } : expanded(item, source));
    } catch {
      if (!current.aborted && item.preview) body.replaceChildren(button('Couldn’t load message. Retry', () => {
        body.focus({ preventScroll: true });
        body.textContent = 'Loading…';
        void complete(target, current);
      }));
    }
  }
  async function openReply(target, current) {
    try {
      const primary = await room.primary;
      if (!same() || current.aborted) return;
      if (!primary) throw Error('The reply cannot be opened.');
      if (primary.target?.id === target.id) {
        const stand = node('div');
        stand.style.height = primary.host.getBoundingClientRect().height + 'px';
        stand.style.marginBlock = getComputedStyle(primary.host).marginBlock;
        primary.host.replaceWith(stand);
        slot.replaceChildren(primary.host);
        restore = () => stand.replaceWith(primary.host);
        writer = primary;
      } else {
        const host = node('div', 'room-writer');
        slot.replaceChildren(host);
        const other = await mountReply(host, { ...room, refresh: room.refreshSaved, signal: current, journal: primary.journal,
          selection: { id: target.id, remember() {} } });
        if (!same() || current.aborted) return;
        writer = other;
        room.keep = other;
      }
      writer.host.addEventListener('clew-sent', () => {
        if (!stay && !edit) void go(null);
        stay = false;
      }, { signal: current });
      writer.host.querySelector('[data-send]').addEventListener('click', () => { stay = false; }, { signal: current, capture: true });
      choose(passage);
    } catch (error) {
      if (!current.aborted) slot.textContent = error.message || 'This reply is unavailable.';
    }
  }
  draw(first);
}
