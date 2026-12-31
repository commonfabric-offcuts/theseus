import { protectedMessage } from './fold-state.mjs';
import { copyKey, onMac } from '../../web/writing-input.mjs';
import { copyableWords } from './words.mjs';
import { copyText } from './copy-text.mjs';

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

export function mountSingleFolds(host, signal, bootstrap, topicId, menus, room, revealed) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const mac = onMac(win.navigator);
  const single = choices(win, bootstrap, topicId);
  const note = doc.createElement('div');
  note.className = 'fold-note';
  note.setAttribute('role', 'status');
  doc.getElementById('clew').append(note);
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
    if (item.acts?.starred || item.id === target || item.id === revealed || item.removal || item.withheld) {
      setLines(card, 0);
      return;
    }
    if (manual === false || (!manual && !item.acts?.folded && doc.documentElement.hasAttribute('data-expanded'))) {
      return setLines(card, 0);
    }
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
    if (item.id === revealed) revealed = null;
    const words = wordsOf(card), folding = !card.dataset.foldLines;
    if (folding && words.scrollHeight <= 45) return;
    const height = words.scrollHeight;
    single.set(item.id, folding);
    setLines(card, folding ? height > 69 ? 2 : 1 : 0);
    if (folding && words.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start', behavior: 'instant' });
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
  doc.addEventListener('pointerdown', event => {
    // Dismissing the bar on press would move Retry before the click lands.
    if (event.target.closest('.clew-menu, .emoji-picker, .emoji-picker-backdrop, .toast-tray, .fold-note, #connection-note')) return;
    touch = event.pointerType === 'touch';
    if (!cardAt(event.target)) light(null);
  }, { signal });
  // A tap can focus a previously visited card before click fires. Only
  // keyboard focus should move the light before the first tap is handled.
  doc.addEventListener('focusin', event => {
    const target = event.target;
    if (!target.matches(':focus-visible')) return;
    if (host.contains(target)) light(cardAt(target));
    if (!target.matches('.message-words .inline-code-copy')) return;
    const group = target.parentElement;
    // Adjacent controls share a gutter. Mark the exact words this one copies.
    const code = group.classList.contains('linked-code-controls')
      ? group.previousElementSibling?.querySelectorAll('.inline-code-linked')[[...group.children].indexOf(target)]
      : target.previousElementSibling;
    if (!code?.matches('code.md-code')) return;
    code.dataset.copyFocus = '';
    target.addEventListener('blur', () => { delete code.dataset.copyFocus; }, { once: true, signal });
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
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
        !copyKey(event, mac) || selectedText() ||
        event.target.closest?.('textarea, input, select, [contenteditable], [role="textbox"]')) return;
    if (event.target === doc.activeElement && event.target.matches?.('button:is(.inline-code-copy, .fence-copy)')) {
      event.preventDefault();
      event.target.click();
      return;
    }
    if (!lit?.isConnected || lit.closest('[hidden], [inert], [data-new-thread]') ||
        menus.open || doc.querySelector('dialog[open]')) return;
    const item = items?.get(lit.dataset.id);
    if (!item || item.removal || item.withheld || item.withdrawal || item.acts?.trashed || item.stack_position?.trashed) return;
    const text = copyableWords(wordsOf(lit), item);
    event.preventDefault();
    if (text === undefined) return tell('Open the full message before copying.');
    if (typeof text === 'string' && text.trim()) void copyText(text, words => { if (!signal.aborted) tell(words); });
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
        event.repeat || event.key.toLowerCase() !== 'x' || host.closest('[data-new-thread], [inert]') || reading?.dialog.open || menus.open ||
        selectedText() || event.target.closest('textarea,input,select,[contenteditable]')) return;
    const card = cardAt(doc.activeElement) ?? hovered ?? lit;
    if (card?.isConnected) {
      event.preventDefault();
      toggle(card);
    }
  }, { signal });
  function busy() {
    return host.inert || selectedText() || menus.open || reading?.dialog.open || !!doc.querySelector('#clew[data-new-thread], #reply[data-writing], #reply[data-reply-target], #reply textarea:focus, dialog[open], [role=menu]:not([hidden])');
  }
  signal.addEventListener('abort', () => {
    win.clearTimeout(noteTimer);
    reading?.stop(false);
    note.remove();
  }, { once: true });
  return {
    busy,
    update(messages, active, cards, inView) {
      items = messages;
      menus.messages(messages, { toggle, openReader, tell });
      target = active;
      if (reading && (!reading.card.isConnected || reading.card.hidden)) {
        reading.stop(false);
      } else if (reading && wordsOf(reading.card)?.firstChild !== reading.first) {
        const live = items.get(reading.card.dataset.id);
        if (room.keepingEdit?.(live)) {
          reading.first = wordsOf(reading.card)?.firstChild;
          room.navigate?.();
        } else reading.stop(false);
      } else room.navigate?.();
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
        if (item.id === revealed && !seen.has(card)) light(card);
        apply(card, item, !seen.has(card) || (inView && !inView.has(item.id)));
        if (!card.hidden) seen.add(card);
      }
    },
  };
}
