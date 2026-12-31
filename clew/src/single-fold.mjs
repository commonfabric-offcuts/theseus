import { protectedMessage } from './fold-state.mjs';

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

export function mountSingleFolds(host, signal, bootstrap, topicId, menus) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const single = choices(win, bootstrap, topicId);
  const note = doc.createElement('div'), reader = doc.createElement('dialog');
  note.className = 'fold-note';
  note.setAttribute('role', 'status');
  reader.className = 'fold-reader';
  reader.setAttribute('aria-label', 'Reader');
  const close = doc.createElement('button'), body = doc.createElement('div');
  close.type = 'button';
  close.textContent = 'Close';
  body.className = 'message-words';
  reader.append(close, body);
  doc.getElementById('clew').append(note, reader);
  let items, target, reading, lit, hovered, click, noteTimer, touch;
  const selectedText = () => !doc.getSelection()?.isCollapsed;
  const cardAt = node => node?.closest?.('.message-card');
  const wordsOf = card => card.querySelector('.message-words');
  const old = new WeakMap(), seen = new WeakSet();
  const tell = message => {
    win.clearTimeout(noteTimer);
    note.textContent = message;
    noteTimer = win.setTimeout(() => { note.textContent = ''; }, 2600);
  };
  function light(card) {
    lit?.classList.remove('lit');
    lit = card;
    lit?.classList.add('lit');
    menus.light(card);
  }
  function setLines(card, lines) {
    if (lines) card.dataset.foldLines = lines;
    else delete card.dataset.foldLines;
    card.querySelector('.message-actions')?.setAttribute('aria-label',
      lines ? 'Message menu, folded' : 'Message menu');
  }
  function apply(card, item, allowFold) {
    if (!item) return;
    const words = wordsOf(card);
    const manual = single.get(item.id);
    if (item.acts?.starred || item.id === target || item.removal || item.withheld) {
      setLines(card, 0);
      return;
    }
    if (manual === false) return setLines(card, 0);
    // The card can become read or lose a pin during an update. Leave
    // its full text in place until it is off screen and scrolling stops.
    if (!allowFold && !card.dataset.foldLines) return;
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
    if (old.get(card) === words.firstChild && card.dataset.foldLines === 'intro') return;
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
  function openReader(card) {
    reading = { card, first: wordsOf(card).firstChild };
    const copy = wordsOf(card).cloneNode(true);
    for (const node of copy.querySelectorAll('button, .inline-code-badge')) node.remove();
    body.replaceChildren(...copy.childNodes);
    reader.showModal();
  }
  close.addEventListener('click', () => reader.close(), { signal });
  reader.addEventListener('close', () => {
    // A queued close from Escape can arrive after Space on a different card.
    if (reader.open) return;
    reading = null;
    body.replaceChildren();
  }, { signal });
  doc.addEventListener('pointerdown', event => {
    if (event.target.closest('.clew-menu, .emoji-picker, .emoji-picker-backdrop, .toast-tray, .fold-note')) return;
    touch = event.pointerType === 'touch';
    if (!cardAt(event.target)) light(null);
  }, { signal });
  // A tap can focus a previously visited card before click fires. Only
  // keyboard focus should move the light before the first tap is handled.
  host.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) light(cardAt(event.target));
  }, { signal });
  host.addEventListener('pointerover', event => { hovered = cardAt(event.target); }, { signal });
  host.addEventListener('pointerleave', () => { hovered = null; }, { signal });
  const interactive = node => node.closest('a, button, input, textarea, select, [contenteditable], .md-code, .md-pre, .md-table-wrap');
  host.addEventListener('click', event => {
    const card = cardAt(event.target);
    if (!card || event.defaultPrevented) return;
    if (interactive(event.target) || !event.target.closest('.message-words') || selectedText()) return;
    if (touch) {
      if (lit !== card) return light(card);
      toggle(card);
    } else if (event.detail < 2) {
      light(card);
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
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
        event.repeat || event.key.toLowerCase() !== 'x' || host.closest('[data-new-thread]') || reader.open || menus.open ||
        selectedText() || event.target.closest('textarea,input,select,[contenteditable]')) return;
    const card = cardAt(doc.activeElement) ?? hovered ?? lit;
    if (card?.isConnected) {
      event.preventDefault();
      toggle(card);
    }
  }, { signal });
  function busy() {
    return selectedText() || menus.open || reader.open || !!doc.querySelector('#clew[data-new-thread], #reply[data-writing], #reply[data-reply-target], #reply textarea:focus, dialog[open], [role=menu]:not([hidden])');
  }
  signal.addEventListener('abort', () => {
    win.clearTimeout(noteTimer);
    reader.close();
    note.remove();
    reader.remove();
  }, { once: true });
  return {
    busy,
    update(messages, active, cards, inView) {
      items = messages;
      menus.messages(messages, { toggle, openReader, tell });
      target = active;
      if (reading && (!reading.card.isConnected || reading.card.hidden || wordsOf(reading.card)?.firstChild !== reading.first)) {
        body.replaceChildren();
        reader.close();
      }
      for (const card of cards) {
        const item = items.get(card.dataset.id);
        menus.controls(card, item?.withdrawal || item?.removal || item?.withheld ? null : item);
        if (!item || item.removal || item.withheld) {
          card.querySelector('.message-bubble')?.replaceWith(wordsOf(card));
          delete card.dataset.foldLines;
          continue;
        }
        if (!card.querySelector('.message-bubble')) {
          const bubble = doc.createElement('div'), words = wordsOf(card);
          bubble.className = 'message-bubble';
          words.before(bubble);
          bubble.append(words);
        }
        apply(card, item, !seen.has(card) || (inView && !inView.has(item.id)));
        if (!card.hidden) seen.add(card);
      }
    },
  };
}
