import { protectedMessage } from './fold-state.mjs';

// Concurrent dynamic imports can issue separate requests in WebKit.
let readerModule;
function loadReader() {
  return readerModule ??= import('./reading-room.mjs').catch(error => {
    readerModule = undefined;
    throw error;
  });
}

// Keep decisions within this reader's tab, never the words. A topic
// refresh or a visit to another thread must not undo a manual choice.
export function choices(win, bootstrap, topicId) {
  const key = JSON.stringify(['clew-fold', bootstrap.instance_id, bootstrap.actor, topicId]);
  let saved = new Map();
  try { saved = new Map(JSON.parse(win.sessionStorage.getItem(key))); } catch {}
  return {
    get: id => saved.get(id),
    set(id, folded) {
      saved.delete(id);
      if (folded !== undefined) saved.set(id, folded);
      if (saved.size > 300) saved.delete(saved.keys().next().value);
      try { win.sessionStorage.setItem(key, JSON.stringify([...saved])); } catch {}
    },
  };
}

export function mountSingleFolds(host, signal, bootstrap, topicId, room) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const single = choices(win, bootstrap, topicId);
  const menu = doc.createElement('div'), action = doc.createElement('button');
  const note = doc.createElement('div');
  menu.className = 'fold-menu';
  menu.hidden = true;
  action.type = 'button';
  const read = doc.createElement('button');
  read.type = 'button';
  read.textContent = 'Read';
  read.onclick = () => {
    const card = selected;
    hide();
    void openReader(card);
  };
  menu.append(action, read);
  note.className = 'fold-note';
  note.setAttribute('role', 'status');
  doc.body.append(note, menu);
  let items, target, reading, lit, hovered, selected, click, scrollTimer, noteTimer, touch;
  const selectedText = () => !doc.getSelection()?.isCollapsed;
  const cardAt = node => node?.closest?.('.message-card');
  const wordsOf = card => card.querySelector('.message-words');
  const old = new WeakMap();
  const tell = message => {
    win.clearTimeout(noteTimer);
    note.textContent = message;
    noteTimer = win.setTimeout(() => { note.textContent = ''; }, 2600);
  };
  function light(card) {
    lit?.classList.remove('lit');
    lit = card;
    lit?.classList.add('lit');
  }
  function setLines(card, lines) {
    if (lines) card.dataset.foldLines = lines;
    else delete card.dataset.foldLines;
    card.querySelector('.message-actions')?.setAttribute('aria-label',
      lines ? 'Message menu, folded' : 'Message menu');
  }
  function apply(card, item, idle = false) {
    if (!item) return;
    const words = wordsOf(card);
    const manual = single.get(item.id);
    if (item.acts?.starred || item.id === target || item.removal || item.withheld) {
      setLines(card, 0);
      return;
    }
    if (manual === false) return setLines(card, 0);
    if (manual || item.acts?.folded) {
      if (card.dataset.foldLines) return;
      setLines(card, words.scrollHeight > 69 ? 2 : words.scrollHeight > 45 ? 1 : 0);
      return;
    }
    if (protectedMessage(item, bootstrap.actor) || item.author_id === bootstrap.actor) {
      setLines(card, 0);
      return;
    }
    // Keep the first paragraph and omit its preceding quote. Leave the
    // original source nodes in place for expansion and text selection.
    if (old.get(card) === words.firstChild && !idle && card.dataset.foldLines === 'intro') return;
    old.set(card, words.firstChild);
    let after = false;
    for (const span of words.children) {
      span.classList.toggle('after-intro', after);
      if (span.matches('.md-quote, .reply-basis-mark')) continue;
      const tail = span.lastChild;
      if (tail?.nodeType === 3 && /^\n\n$/.test(tail.data)) {
        // Keep the mapped whitespace node intact for selection and Reader.
        const gap = doc.createElement('span');
        gap.className = 'intro-gap';
        span.append(gap);
        gap.append(tail);
      }
      if (span.querySelector('.intro-gap, .paragraph-break') || span.classList.contains('md-p')) after = true;
    }
    setLines(card, words.querySelector('.after-intro') ? 'intro' : 0);
  }
  function toggle(card) {
    const item = items.get(card.dataset.id);
    if (!item || !card.isConnected || card.hidden || item.removal || item.withheld) return;
    if (item.acts?.starred) return tell('A starred message stays open');
    if (item.id === target) return tell('Close the reply before folding this message');
    const words = wordsOf(card), folding = !card.dataset.foldLines;
    if (folding && words.scrollHeight <= 45) return;
    const height = words.scrollHeight;
    single.set(item.id, folding);
    setLines(card, folding ? height > 69 ? 2 : 1 : 0);
    if (folding && words.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  function hide() {
    menu.hidden = true;
    selected = null;
  }
  function show(card) {
    const rect = card.querySelector('.message-actions').getBoundingClientRect();
    selected = card;
    action.textContent = card.dataset.foldLines ? 'Open message' : 'Fold';
    menu.hidden = false;
    menu.style.left = Math.max(8, Math.min(win.innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(8, Math.min(win.innerHeight - menu.offsetHeight - 8, rect.bottom)) + 'px';
    action.focus({ preventScroll: true });
  }
  // The menu and double-click share this path. Escape must also work
  // while the first import is in flight. Each open owns its own dialog.
  async function openReader(card) {
    if (signal.aborted || !card?.isConnected || reading?.dialog.open) return;
    // The close event can arrive after a second gesture. Retire the
    // previous writer now, before mounting any new reply.
    reading?.stop(false);
    const item = items.get(card.dataset.id);
    if (!item || item.removal || item.withheld) return;
    const dialog = doc.createElement('dialog'), controller = new AbortController();
    const place = room.place.visible();
    const visit = reading = { dialog, card, controller, first: wordsOf(card).firstChild };
    const stop = visit.stop = (returnFocus = true) => {
      const current = visit === reading;
      if (current) reading = null;
      controller.abort();
      dialog.remove();
      if (current && returnFocus && !signal.aborted && card.isConnected &&
          (doc.activeElement === doc.body || card.contains(doc.activeElement))) {
        (card.querySelector('.message-actions') || card).focus({ preventScroll: true });
        if (place) room.place.paint(() => {}, false, null, place);
      }
    };
    dialog.className = 'fold-reader';
    dialog.setAttribute('aria-label', 'Opening message');
    dialog.textContent = 'Opening…';
    dialog.addEventListener('close', () => stop(), { once: true });
    // Keep both the loading state and the open draft under the People
    // session cover, including while the Reader module is in flight.
    host.closest('#clew').append(dialog);
    dialog.showModal();
    try {
      const { showReader } = await loadReader();
      if (!dialog.open || reading !== visit || signal.aborted) return;
      await showReader(dialog, room, host, item, controller.signal, id => {
        visit.card = host.querySelector('.message-card[data-id="' + win.CSS.escape(id) + '"]');
        visit.first = wordsOf(visit.card).firstChild;
      });
    } catch {
      if (reading === visit && !signal.aborted) tell('Couldn’t open Reader. Please try again.');
      dialog.close();
      stop();
    }
  }
  action.addEventListener('click', () => {
    const card = selected;
    hide();
    if (card?.isConnected) {
      toggle(card);
      card.querySelector('.message-actions')?.focus({ preventScroll: true });
    }
  }, { signal });
  doc.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target)) hide();
    touch = event.pointerType === 'touch';
    if (!cardAt(event.target)) light(null);
  }, { signal });
  host.addEventListener('pointerover', event => { hovered = cardAt(event.target); }, { signal });
  host.addEventListener('pointerleave', () => { hovered = null; }, { signal });
  const interactive = node => node.closest('a, button, input, textarea, select, [contenteditable], .md-code, .md-pre, .md-table-wrap');
  host.addEventListener('click', event => {
    const card = cardAt(event.target);
    if (!card || event.defaultPrevented) return;
    if (event.target.closest('.message-actions')) return show(card);
    if (interactive(event.target) || !event.target.closest('.message-words') || selectedText()) return;
    if (touch) {
      if (lit !== card) return light(card);
      toggle(card);
    } else if (event.detail < 2) {
      // A double click owns the whole gesture. Save the exact first-click
      // state, including an automatic intro with no manual preference.
      click = { card, manual: single.get(card.dataset.id), lines: card.dataset.foldLines };
      toggle(card);
    }
  }, { signal });
  host.addEventListener('dblclick', event => {
    const card = cardAt(event.target);
    if (!card || touch || interactive(event.target)) return;
    if (click?.card === card) {
      single.set(card.dataset.id, click.manual);
      setLines(card, click.lines);
    }
    click = null;
    openReader(card);
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape' && selected) {
      selected.querySelector('.message-actions')?.focus({ preventScroll: true });
      hide();
    }
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
        event.repeat || event.key.toLowerCase() !== 'x' || reading?.dialog.open || selected ||
        selectedText() || event.target.closest('textarea,input,select,[contenteditable]')) return;
    const card = cardAt(doc.activeElement) ?? hovered ?? lit;
    if (card?.isConnected) {
      event.preventDefault();
      toggle(card);
    }
  }, { signal });
  function busy() {
    return selectedText() || selected || reading?.dialog.open || !!doc.querySelector('#reply[data-writing], #reply[data-reply-target], #reply textarea:focus, dialog[open], [role=menu]:not([hidden])');
  }
  win.addEventListener('scroll', () => {
    win.clearTimeout(scrollTimer);
    scrollTimer = win.setTimeout(() => {
      if (busy()) return;
      for (const card of host.querySelectorAll('.message-card:not([hidden])')) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > win.innerHeight) apply(card, items.get(card.dataset.id), true);
      }
    }, 250);
  }, { passive: true, signal });
  signal.addEventListener('abort', () => {
    for (const id of [scrollTimer, noteTimer]) win.clearTimeout(id);
    reading?.controller.abort();
    reading?.dialog.close();
    menu.remove();
    note.remove();
    reading?.dialog.remove();
  }, { once: true });
  return {
    busy,
    update(messages, active, cards) {
      items = messages;
      target = active;
      if (selected && (!selected.isConnected || selected.hidden ||
          items.get(selected.dataset.id)?.removal || items.get(selected.dataset.id)?.withheld)) hide();
      if (reading && (!reading.card.isConnected || wordsOf(reading.card).firstChild !== reading.first)) {
        const id = reading.card.dataset.id, live = items.get(id);
        if (reading.card.isConnected && room.keepingEdit?.(live)) {
          reading.first = wordsOf(reading.card).firstChild;
          room.navigate?.();
        } else {
          reading.controller.abort();
          reading.dialog.close();
        }
      } else room.navigate?.();
      for (const card of cards) {
        const item = items.get(card.dataset.id);
        if (!item || item.removal || item.withheld) {
          card.querySelector('.message-bubble')?.replaceWith(wordsOf(card));
          delete card.dataset.foldLines;
          continue;
        }
        if (!card.querySelector('.message-actions')) {
          const button = doc.createElement('button');
          button.className = 'message-actions';
          button.type = 'button';
          button.setAttribute('aria-label', 'Message menu');
          const bubble = doc.createElement('div'), words = wordsOf(card);
          bubble.className = 'message-bubble';
          words.before(bubble);
          bubble.append(words, button);
        }
        apply(card, item);
      }
    },
  };
}
