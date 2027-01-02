import { pieceFailed } from './recovery.mjs';
import { hasMessageActions } from './menu-targets.mjs';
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

export function mountSingleFolds(host, signal, bootstrap, topicId, menus, room, revealed) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const single = choices(win, bootstrap, topicId);
  const note = doc.createElement('div');
  note.className = 'fold-note';
  note.setAttribute('role', 'status');
  doc.getElementById('clew').append(note);
  let items, target, targetToggled, reading, lit, hovered, click, noteTimer, notePosition, touch;
  const selectedText = () => !doc.getSelection()?.isCollapsed;
  const cardAt = node => node?.closest?.('.message-card');
  const wordsOf = card => card.querySelector('.message-words');
  const old = new WeakMap(), seen = new WeakSet();
  function placePinNotice() {
    const writer = doc.querySelector('#reply .reply-box')?.getBoundingClientRect();
    const top = win.visualViewport?.offsetTop ?? 0;
    const bottom = top + (win.visualViewport?.height ?? win.innerHeight);
    const nearWriter = writer?.height > 0 && writer.bottom > top && writer.top < bottom;
    note.toggleAttribute('data-above-reply', nearWriter);
    if (nearWriter) {
      note.style.setProperty('--pin-notice-bottom', Math.min(win.innerHeight - 56, win.innerHeight - writer.top + 8) + 'px');
    } else note.style.removeProperty('--pin-notice-bottom');
  }
  const tell = (message, { aboveReply = false } = {}) => {
    win.clearTimeout(noteTimer);
    notePosition?.abort();
    note.toggleAttribute('data-above-reply', aboveReply);
    note.textContent = message;
    if (aboveReply) {
      notePosition = new AbortController();
      const options = { signal: notePosition.signal, passive: true };
      win.addEventListener('scroll', placePinNotice, options);
      win.addEventListener('resize', placePinNotice, options);
      win.visualViewport?.addEventListener('scroll', placePinNotice, options);
      win.visualViewport?.addEventListener('resize', placePinNotice, options);
      placePinNotice();
    }
    noteTimer = win.setTimeout(() => {
      notePosition?.abort();
      note.textContent = '';
    }, 2600);
  };
  function light(card, tapped = false) {
    lit?.classList.remove('lit');
    lit = card;
    lit?.classList.add('lit');
    menus.light(card, tapped);
  }
  let width, frame, layout = 0;
  // Keep the kind of fold when the reader opens it. On reload the
  // replacement card has no previous measurement to tell us its kind.
  const isOpen = choice => choice === false || choice === 'open-intro';
  function opened(fold) {
    return { ...fold, lines: null, label: 'Fold' };
  }
  function display(card, fold) {
    if (old.get(card) === fold) return;
    old.set(card, fold);
    const bubble = card.querySelector('.message-bubble');
    let row = bubble.querySelector('.message-fold');
    if (fold?.lines) card.dataset.foldLines = fold.lines;
    else delete card.dataset.foldLines;
    card.querySelector('.message-actions')?.setAttribute('aria-label',
      fold?.lines ? 'Message menu, folded' : 'Message menu');
    bubble.classList.toggle('with-fold', !!fold);
    if (!fold) return row?.remove();
    if (!row) {
      // The caption is outside the mapped passages and contains no text
      // nodes, so selecting across a card cannot copy the disclosure.
      row = doc.createElement('button');
      row.type = 'button';
      row.className = 'message-fold';
      bubble.append(row);
    }
    row.dataset.label = fold.label;
    row.setAttribute('aria-label', fold.lines ? 'Open folded message, ' + fold.label : 'Fold');
    row.setAttribute('aria-expanded', String(!fold.lines));
  }
  function markIntro(words) {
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
    return !!words.querySelector('.after-intro');
  }
  function prepare(card, words, intro, open = false, automatic = false) {
    // Exclude attachments, actions and preview controls from the line height.
    const ids = new Set();
    for (const node of words.querySelectorAll('.message-picture[data-picture]')) ids.add(node.dataset.picture);
    const pictures = ids.size;
    const files = words.querySelectorAll('.message-file').length;
    const preview = !!words.querySelector('.message-more');
    words.classList.add('measuring-fold');
    return { card, words, intro, pictures, files, preview, open, automatic };
  }
  function measure({ words, intro, pictures, files, preview, automatic }) {
    // The same full height decides the clamp and the count. The 21px
    // padding is fixed. Measurement CSS removes the gaps between lines.
    const height = words.scrollHeight;
    const count = Math.round((height - 21) / 24);
    if (!height || (count <= 1 && !pictures && !files && !preview)) return;
    let shown = count > 2 || pictures || files || preview ? 2 : 1;
    if (intro) {
      const start = words.querySelector(':scope > :not(.md-quote, .reply-basis-mark)');
      const gap = words.querySelector('.paragraph-break, .intro-gap');
      if (start && gap && gap.getBoundingClientRect().top - start.getBoundingClientRect().top < 32) shown = 1;
    }
    const more = Math.max(0, count - shown);
    // A disclosure takes more room than one line. Keep a short message
    // open unless the reader asked to fold it or it has more to reveal.
    if (automatic && more <= 1 && !pictures && !files && !preview) return;
    const parts = [];
    if (preview) parts.push('More text');
    else if (more) parts.push(more + (more === 1 ? ' more line' : ' more lines'));
    if (pictures) parts.push(pictures + (pictures === 1 ? ' picture' : ' pictures'));
    if (files) parts.push(files + (files === 1 ? ' file' : ' files'));
    if (!parts.length) return;
    return { intro: !!intro, lines: intro ? 'intro' : shown, label: parts.join(', '), first: words.firstChild, layout };
  }
  function finish(pending) {
    // Batch every geometry read before changing a single clamp.
    const folds = pending.map(measure);
    pending.forEach(({ card, words, open }, i) => {
      words.classList.remove('measuring-fold');
      display(card, open && folds[i] ? opened(folds[i]) : folds[i]);
    });
  }
  function apply(card, item, allowFold, pending) {
    const replying = item.id === target;
    if (item.acts?.starred || (!replying && item.id === revealed)) return display(card);
    // Open once for a new reply without overwriting the tab's saved choice.
    // After a manual toggle, refreshes must respect it even on a new card.
    const manual = single.get(item.id);
    const open = isOpen(manual) || (replying && (!targetToggled || manual === undefined));
    const automatic = !replying && manual === undefined && !item.acts?.folded;
    if (automatic && (doc.documentElement.hasAttribute('data-expanded') ||
        protectedMessage(item, bootstrap.actor) || item.author_id === bootstrap.actor)) return display(card);
    // Leave newly read or unpinned words in place until off screen.
    if (card.hidden || (!replying && !open && !allowFold && !card.dataset.foldLines)) return;
    const words = wordsOf(card), previous = old.get(card);
    const intro = automatic || manual === 'intro' || manual === 'open-intro';
    if (previous && previous.layout === layout && previous.first === words.firstChild &&
        open === !previous.lines && intro === previous.intro) return;
    const firstParagraph = intro && markIntro(words);
    if (automatic && !firstParagraph) return display(card);
    delete card.dataset.foldLines;
    pending.push(prepare(card, words, firstParagraph, open, automatic));
  }
  // A size change can rewrap the words. Leave newly read messages
  // alone and keep the focused disclosure mounted during measurement.
  const resize = new win.ResizeObserver(([entry]) => {
    const next = entry.contentRect.width, previous = width;
    if (!next || next === width) return;
    width = next;
    if (!previous || signal.aborted) return;
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => {
      layout++;
      // An opened one-line message loses its Fold button at a wider
      // width. Its saved choice still matters when it wraps again.
      const cards = Array.from(host.querySelectorAll('.message-card:not([hidden])'))
        .filter(card => card.dataset.id === target || old.get(card) || isOpen(single.get(card.dataset.id)));
      // reading-place already watches card sizes. Starting a new paint
      // here would replace its saved line with a transient resize position.
      const pending = [];
      for (const card of cards) {
        const item = items.get(card.dataset.id);
        if (item && !item.removal && !item.withheld) apply(card, item, false, pending);
      }
      finish(pending);
    });
  });
  resize.observe(host);
  function pin(card, fold, top = wordsOf(card).getBoundingClientRect().top) {
    // A Fold button at the bottom of a very long message can put all
    // remaining text above the viewport. Bring it back within reach.
    room.place.paint(() => display(card, fold), false, null,
      { id: card.dataset.id, top: fold?.lines && top < -45 ? 60 : top });
  }
  function toggle(card) {
    const item = items.get(card.dataset.id);
    if (!item || !card.isConnected || card.hidden || item.removal || item.withheld) return;
    if (item.acts?.starred) return tell('A starred message stays open');
    if (item.id === revealed) revealed = null;
    const words = wordsOf(card), folding = !card.dataset.foldLines;
    const top = words.getBoundingClientRect().top;
    const previous = old.get(card);
    let fold;
    if (folding) {
      fold = measure(prepare(card, words, previous?.intro));
      words.classList.remove('measuring-fold');
      if (!fold) return display(card);
    } else {
      fold = opened(previous);
      // The button will move to the bottom, possibly many screens away.
      // Let Tab walk the newly visible content from its beginning.
      if (doc.activeElement === card.querySelector('.message-fold')) {
        if (!card.hasAttribute('tabindex')) card.tabIndex = -1;
        card.focus({ preventScroll: true });
      }
    }
    if (item.id === target) targetToggled = true;
    single.set(item.id, fold.intro ? (folding ? 'intro' : 'open-intro') : folding);
    pin(card, fold, top);
  }
  // The menu and double-click share this path. Escape must also work
  // while the first import is in flight. Each open owns its own dialog.
  room.openReader = openReader;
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
      if (reading === visit && !signal.aborted) pieceFailed('Reader', signal, { id: item.id });
      dialog.close();
      stop();
    }
  }
  doc.addEventListener('pointerdown', event => {
    // Dismissing the bar on press would move Retry before the click lands.
    if (event.target.closest('.clew-menu, .menu-recovery, .emoji-picker, .emoji-picker-backdrop, .toast-tray, .fold-note, #connection-note')) return;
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
  const interactive = node => node.closest('a, button, input, textarea, select, [contenteditable], .message-picture, .message-file, .message-answered-in, .md-code, .md-pre, .md-table-wrap');
  host.addEventListener('click', event => {
    const card = cardAt(event.target);
    if (!card || event.defaultPrevented) return;
    if (event.target.closest('.message-fold')) {
      light(card);
      toggle(card);
      return;
    }
    if (interactive(event.target) || !event.target.closest('.message-words') || selectedText()) return;
    if (!touch && event.detail >= 2) return;
    light(card, touch && hasMessageActions(items.get(card.dataset.id)));
    // Only a folded message changes on a text press. Preserve its exact
    // state if the click turns into a double-click to open Reader.
    click = null;
    if (card.dataset.foldLines) {
      if (!touch) click = { card, manual: single.get(card.dataset.id), fold: old.get(card) };
      toggle(card);
    }
  }, { signal });
  host.addEventListener('dblclick', event => {
    const card = cardAt(event.target);
    if (!card || touch || interactive(event.target)) return;
    if (click?.card === card) {
      single.set(card.dataset.id, click.manual);
      pin(card, click.fold);
    }
    click = null;
    openReader(card);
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
    notePosition?.abort();
    win.clearTimeout(noteTimer);
    reading?.stop(false);
    win.cancelAnimationFrame(frame);
    resize.disconnect();
    note.remove();
  }, { once: true });
  return {
    busy,
    finish,
    update(messages, active, cards, inView, batch) {
      items = messages;
      menus.messages(messages, { toggle, openReader, tell });
      if (active !== target) targetToggled = false;
      target = active;
      if (reading && (!reading.card.isConnected || reading.card.hidden)) {
        reading.stop(false);
      } else if (reading && wordsOf(reading.card)?.firstChild !== reading.first) {
        const live = items.get(reading.card.dataset.id);
        if (room.refreshReader?.(live)) {
          reading.first = wordsOf(reading.card)?.firstChild;
          room.navigate?.();
        } else reading.stop(false);
      } else room.navigate?.();
      const pending = batch ?? [];
      for (const card of cards) {
        const item = items.get(card.dataset.id);
        menus.controls(card, item?.withdrawal || item?.removal || item?.withheld ? null : item);
        if (!item || item.removal || item.withheld) {
          card.querySelector('.message-bubble')?.replaceWith(wordsOf(card));
          old.delete(card);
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
        apply(card, item, !seen.has(card) || (inView && !inView.has(item.id)), pending);
        if (!card.hidden) seen.add(card);
      }
      if (!batch) finish(pending);
    },
  };
}
