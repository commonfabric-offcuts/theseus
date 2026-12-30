import { feedFence } from './feed-fence-copy.mjs';
import { expandChatWords } from './chat-disclosure.mjs';
// A message cut off on the topic page reads on in place (docs/interaction.md).
//
// A card shows at most the first 1,024 bytes of a message (item.preview). When
// the pointer comes to rest on such a card, the keyboard lights it or a finger
// taps it, the whole message is read from its source and the whole card
// becomes a box of the same height that scrolls under the wheel, the trackpad
// or a finger, so the rest reads without opening the Reader and nothing around
// the card moves. At the box's top or bottom edge the same scroll carries on
// with the page, both ways (the browser's own scroll chaining: the box never
// holds it, aim.css). Author, time and reply context scroll with the words;
// the card's border and the dossier's separate title stay in place.
// Where a finger scrolls, the excerpt is never taller than most of the
// window, so the page still scrolls
// beside the card. Opening it still shows it whole.
import { formatWords } from './message-format.mjs';
import { cardWordOptions } from './message-card-content.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { attemptOf, isBusy, isReadCancellation } from './api.mjs';

export const SCROLL_CUE = 'Open to read it whole';

// Which ways a scrolling box has more hidden.
export function edges(box) {
  const above = box.scrollTop > 0, below = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
  box.dataset.more = above && below ? 'both' : above ? 'above' : below ? 'below' : 'none';
}

function clipsVertically(box) {
  return box.scrollHeight > box.clientHeight + 1 &&
    box.ownerDocument.defaultView.getComputedStyle(box).overflowY !== 'visible';
}

const FEED_COVER = '#messages .reply-stack > .dossier-cover, #team-page .agent-day-cover > .dossier-cover';
const COVER_REST_MS = 500;
const END_DELAYS = [2000, 8000, 30000];

function transientRead(error) {
  if (isBusy(error)) return true;
  // No JSON answer reached us. This includes empty proxy responses during
  // restart and a transport deadline whose cause is itself an AbortError.
  // An answered session refusal must still wait for explicit intervention.
  const attempt = attemptOf(error);
  return attempt ? attempt.details === null : error instanceof TypeError && !isReadCancellation(error);
}

function clearEndRead(card, end, { pending = false } = {}) {
  clearTimeout(end.timer);
  clearTimeout(end.hint);
  end.retry = end.hint = end.timer = null;
  end.status?.remove();
  end.status = null;
  if (pending) card.dataset.endRead = 'pending';
  else delete card.dataset.endRead;
}

export class CardScroll {
  // press: the page's PressHold, which a redraw of the words waits on.
  constructor({ read, press = null, displayRules = () => [], changes = null, changed = () => {}, hold = paint => paint(), editableCode = () => false }) { this.read = read; this.press = press; this.displayRules = displayRules; this.changes = changes; this.changed = changed; this.hold = hold; this.editableCode = editableCode; this.loading = new WeakMap(); this.wholes = new Map(); this.revisions = new Map(); this.strikes = new Map(); this.bases = new Map(); this.epochs = new Map(); this.ends = new Map(); }
  // Cover words are already drawn. One set of feed listeners offers native
  // scrolling to the cover someone stops on, focuses, or taps.
  watchCovers(doc) {
    const win = doc.defaultView;
    const coverOf = target => target?.closest?.(FEED_COVER) ?? null;
    let box = null, pointerCover = null, pointer, lastMove, timer, moves;
    const activate = cover => {
      if (box === cover) return;
      box?.classList.remove('scroll-in-place');
      // A focused disclosure can make a short cover tall without moving
      // focus. Let the browser decide whether the selected cover overflows.
      moves?.disconnect();
      box = cover;
      if (!box) return;
      box.classList.add('scroll-in-place');
      // The same sheet can leave its folder for a window and come back.
      // Observe only the selected sheet's slot, up to its feed.
      moves ??= new win.MutationObserver(() => {
        if (box?.isConnected && coverOf(box) === box) return;
        if (pointerCover === box) pointerCover = null;
        activate(null);
      });
      for (let parent = box.parentElement; parent; parent = parent.parentElement) {
        moves.observe(parent, { childList: true });
        if (parent.matches('#messages, #team-page')) break;
      }
    };
    const cancelRest = () => win.clearTimeout(timer);
    const rest = () => {
      if (!pointerCover || pointerCover === box) return;
      cancelRest();
      timer = win.setTimeout(() => {
        const underPointer = coverOf(doc.elementFromPoint(pointer.x, pointer.y));
        if (pointerCover === underPointer) activate(underPointer);
      }, COVER_REST_MS);
    };
    // A scroll can move a new cover under a pointer that hasn't moved.
    // Keep it out of the scroll chain until the gesture has gone quiet.
    const point = event => {
      if (event.pointerType === 'touch' || event.buttons) return;
      const next = coverOf(event.target);
      if (box !== next) activate(null);
      if (!next) cancelRest();
      pointerCover = next;
      pointer = { x: event.clientX, y: event.clientY };
      // Resume a partially read cover on deliberate movement. Pointerover
      // alone can also come from the page moving under a stationary pointer.
      if (event.type === 'pointermove' && next !== box && next?.scrollTop > 0) {
        cancelRest();
        activate(next);
      } else rest();
    };
    doc.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      // WebKit can report new screen coordinates at the same viewport point after a scroll.
      const still = lastMove?.x === event.clientX && lastMove?.y === event.clientY;
      lastMove = { x: event.clientX, y: event.clientY };
      if (!still) point(event);
    }, { passive: true });
    doc.addEventListener('pointerover', event => {
      // Scrolling under a stationary pointer cannot take the box that a
      // keyboard or touch action selected. Actual pointer movement can.
      if ((!box || pointerCover) && coverOf(event.target)) point(event);
    }, { passive: true });
    doc.addEventListener('pointerout', event => {
      if (!pointerCover || coverOf(event.target) !== pointerCover) return;
      const next = coverOf(event.relatedTarget);
      if (next === pointerCover) return;
      pointerCover = null;
      cancelRest();
      if (box !== next) activate(null);
    }, { passive: true });
    win.addEventListener('wheel', rest, { passive: true });
    doc.addEventListener('scroll', rest, { passive: true, capture: true });
    doc.addEventListener('focusin', event => {
      const cover = coverOf(event.target);
      if ((!cover && !pointerCover && !box) || !event.target?.matches?.(':focus-visible')) return;
      pointerCover = null;
      cancelRest();
      activate(cover);
    });
    doc.addEventListener('focusout', event => {
      if (box && box === coverOf(event.target) && !box.contains(event.relatedTarget)) activate(null);
    });
    doc.addEventListener('pointerup', event => {
      // A swipe ends in pointercancel, so its first contact leaves the page
      // scrollable. Only a completed tap takes the light.
      if (event.pointerType !== 'touch') return;
      pointerCover = null;
      cancelRest();
      const at = event.composedPath().find(node => node.nodeType === 1 && node.isConnected);
      // The selected cover owns its title controls through the tap's click.
      const tools = at?.closest?.('.stack-tools');
      if (box && tools && tools.parentElement === box.parentElement) return;
      activate(coverOf(at));
    }, { passive: true });
    win.addEventListener('pagehide', () => {
      pointerCover = null;
      cancelRest();
      activate(null);
    });
  }

  // The whole of a cut-off message, read from its source once (a read that
  // fails is asked again next time); known(id) has it once it has come.
  // readClass: 'background' for what lighting a card reads ahead, which the
  // server's shared lane may refuse while it is busy; 'foreground' for a read
  // the person's own act waits on, such as ⌘C and Show full.
  async whole(id, readClass = 'background') {
    if (this.wholes.has(id)) return this.wholes.get(id);
    const epoch = this.epochs.get(id);
    const source = await this.read(id, readClass);
    if (source?.source_ref?.id !== id || typeof source.body !== 'string') throw Error('The message could not be read whole.');
    if (this.epochs.get(id) !== epoch) throw Error('The message changed while it was being read. Try again.');
    // And what of them the reader had read and the author's edit took away, struck through (item 614).
    this.wholes.set(id, source.body); this.revisions.set(id, revisionOf(source)); this.strikes.set(id, source.struck ?? null); this.bases.set(id, source.reply_basis);
    return source.body;
  }
  known(id) { return this.wholes.get(id); }

  // The first and newest shown cards use the existing whole-source read.
  // Keep the capped layout underneath so a reply arriving below can restore
  // the old newest card's normal size without discarding its loaded source.
  dossierEnds(cards) {
    const previous = this.ends;
    this.ends = new Map();
    for (const [card, end] of previous) {
      const item = cards.get(card);
      if (item?.id === end.item.id && revisionOf(item) === end.revision && item.preview === end.item.preview) {
        end.item = item;
        this.ends.set(card, end);
      } else {
        this.endObserver?.unobserve(card);
        if (end.probe) this.endObserver.unobserve(end.probe);
        clearEndRead(card, end);
        if (!item) delete card.dataset.dossierEnd;
      }
    }
    for (const [card, item] of cards) {
      if (this.ends.has(card)) continue;
      this.ends.set(card, { item, revision: revisionOf(item) });
      if (card.dataset.dossierEnd !== 'true') card.dataset.dossierEnd = 'true';
      if (!item.preview || card.dataset.whole === 'shown') continue;
      card.dataset.endRead = 'pending';
      this.observeDossierEnd(card, true);
    }
  }

  observeDossierEnd(card, opening = false) {
    const view = card.ownerDocument.defaultView;
    if (!this.online && view?.addEventListener) {
      this.online = () => {
        for (const [target, end] of this.ends) if (end.retry) {
          clearEndRead(target, end, { pending: true });
          this.observeDossierEnd(target);
        }
      };
      view.addEventListener('online', this.online);
    }
    // The observer checks visibility again after paint, including after an edit.
    const Observer = view?.IntersectionObserver;
    if (!Observer) { queueMicrotask(() => this.readDossierEnd(card)); return; }
    this.endObserver ??= new Observer(entries => {
      const boxes = new Map(entries.map(entry => [entry.target, entry]));
      for (const entry of entries) {
        const end = this.ends.get(entry.target);
        if (!end) continue;
        const preview = boxes.get(end.probe);
        if (end.probe) {
          this.endObserver.unobserve(end.probe);
          end.probe = null;
        }
        end.visible = entry.isIntersecting;
        if (end.visible) this.readDossierEnd(entry.target, preview?.time === entry.time ? preview : null);
      }
    });
    this.endObserver.unobserve(card);
    this.endObserver.observe(card);
    // Collect the excerpt's own height in the same native intersection
    // sample as the card. The card alone still controls read admission.
    if (opening && !card.dataset.designed) {
      const preview = card.querySelector(':scope > .message-preview');
      if (preview) {
        this.ends.get(card).probe = preview;
        this.endObserver.observe(preview);
      }
    }
  }

  readDossierEnd(card, sample) {
    const end = this.ends.get(card);
    if (!end || end.refused || !card.isConnected || this.loading.has(card)) return;
    if (end.retry && (end.retry.attempts >= END_DELAYS.length || Date.now() < end.retry.nextAt)) return;
    void this.expand(card, end.item, undefined, { automatic: true, sample });
  }

  endStatus(card, end, failed) {
    const doc = card.ownerDocument;
    const status = end.status ??= doc.createElement('span');
    status.className = 'dossier-end-status';
    status.setAttribute('role', 'status');
    card.dataset.endRead = failed ? 'failed' : 'loading';
    status.replaceChildren(failed ? "Couldn't load the rest · " : 'Loading the rest…');
    if (failed) {
      const retry = doc.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Retry';
      retry.addEventListener('click', event => {
        event.stopPropagation();
        if (this.ends.get(card) !== end || !card.isConnected) return;
        void this.expand(card, end.item, undefined, { readClass: 'foreground' });
      });
      status.append(retry);
    }
    if (!status.isConnected) card.insertBefore(status, card.querySelector(':scope > .message-preview-cue'));
  }

  retryEnd(card, end, error) {
    if (!transientRead(error)) {
      clearEndRead(card, end);
      // Cancelling the read itself stops this attempt only. The next
      // intersection or deliberate light can read the card again.
      end.refused = !isReadCancellation(error);
      return;
    }
    const retry = end.retry ??= { attempts: 0 };
    clearTimeout(end.timer);
    if (retry.attempts >= END_DELAYS.length) {
      clearTimeout(end.hint);
      this.endStatus(card, end, true);
      return;
    }
    // A deadline requests a fresh intersection, never a read on a hidden
    // card. Only an actual background attempt spends the retry budget.
    const delay = END_DELAYS[retry.attempts];
    retry.nextAt = Date.now() + delay;
    end.timer = setTimeout(() => {
      if (this.ends.get(card) !== end || !card.isConnected) return;
      // The elapsed timer wins even if the wall clock moved backwards.
      retry.nextAt = 0;
      this.observeDossierEnd(card);
    }, delay);
  }

  // An edited message (docs/message-edit.md): its whole words are read again
  // when next wanted, and its card, drawn afresh from its new words, reads
  // as a card not yet read on.
  forget(id, card = null) {
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
    this.wholes.delete(id); this.revisions.delete(id); this.strikes.delete(id); this.bases.delete(id);
    if (!card) return;
    delete card.dataset.whole; delete card.dataset.full; delete card.dataset.more;
    if (card.style) card.style.maxHeight = '';
    card.classList.remove('scroll-in-place', 'show-full');
  }
  // A menu choice belongs to this card for this page's life. Feed repaints
  // reuse its node; nothing is saved to Core or browser storage.
  clipped(card, item) {
    if (card?.dataset.chatCap) return card.dataset.chatCap === 'closed';
    const preview = card?.querySelector(':scope > .message-preview');
    if (card?.dataset.dossierEnd === 'true') {
      return Boolean(item?.preview && preview?.getBoundingClientRect().height && card.dataset.whole !== 'shown');
    }
    return Boolean(preview?.getBoundingClientRect().height && card.dataset.full !== 'shown' &&
      ((item?.preview && card.dataset.whole !== 'shown') || clipsVertically(card) || clipsVertically(preview)));
  }
  async showFull(card, item, current = () => true) {
    if (!card || !item) return false;
    if (card.dataset.chatCap && !item.preview) {
      if (!card.isConnected || !current()) return false;
      expandChatWords(card);
      return true;
    }
    // An end card can read whole without losing the cap it needs as a middle card.
    if (item.preview && this.ends.has(card) && card.dataset.whole !== 'shown') {
      await this.loading.get(card);
      if (!card.isConnected || !current()) return false;
      if (this.ends.has(card)) {
        const stillEnd = () => current() && this.ends.has(card);
        const expanded = await this.expand(card, item, stillEnd, { readClass: 'foreground' });
        if (!card.isConnected || !current() || this.revisions.get(item.id) !== revisionOf(item)) return false;
        if (this.ends.has(card)) return expanded || card.dataset.whole === 'shown';
      }
      // A reply demoted the card during the read. Honor the explicit action
      // on the middle card, using the source the finished read may have cached.
    }
    // Keep the excerpt and the action available if the source cannot load.
    const body = item.preview ? await this.whole(item.id, 'foreground') : item.body;
    if (!card.isConnected || !current()) return false;
    const preview = card.querySelector(':scope > .message-preview');
    if (!preview) return false;
    // The words the reader had scrolled to inside the box hold their place:
    // the page scrolls by as much as the box's own scroll gives back.
    const top = preview.getBoundingClientRect().top;
    const revision = item.preview ? this.revisions.get(item.id) : revisionOf(item);
    formatWords(preview, body, cardWordOptions({ ...item, preview: false,
      reply_basis: item.preview ? this.bases.get(item.id) : item.reply_basis,
      struck: item.preview ? this.strikes.get(item.id) : item.struck },
    { revision, copyFences: 'feed', editableCode: this.editableCode(item), displayRules: this.displayRules(),
      showChanges: this.changes?.shown(item.id, revision) ?? true }));
    preview.classList.add('scroll-in-place');
    card.dataset.whole = 'shown'; card.dataset.full = 'shown'; this.changed(card, item);
    card.classList.remove('scroll-in-place'); card.classList.add('show-full');
    card.style.maxHeight = 'none'; card.scrollTop = 0;
    delete card.dataset.more;
    const cue = card.querySelector(':scope > .message-preview-cue');
    if (cue) cue.hidden = true;
    const moved = preview.getBoundingClientRect().top - top;
    if (moved) card.ownerDocument.defaultView.scrollBy({ top: moved, behavior: 'instant' });
    return true;
  }
  // A tear-off is a request for the whole source. Let any read started by
  // hover finish first, then borrow a foreground read if it is still needed.
  async inWindow(card, item, current, height) {
    await this.loading.get(card);
    if (current()) return this.expand(card, item, current, { readClass: 'foreground', height });
    return false;
  }

  // card: the message's card; item: its topic_messages item.
  async expand(card, item, current = () => true, options) {
    if (!item?.preview || card.dataset.whole === 'shown') return false;
    const endpoint = this.ends.get(card);
    if (endpoint?.refused && options?.readClass !== 'foreground') return false;
    if (endpoint?.retry && !options?.automatic && options?.readClass !== 'foreground') {
      // A toolbar repaint also asks to expand. Only a new light or focus
      // can turn that passive request into a foreground retry.
      if (!options?.intent) return false;
      options = { ...options, readClass: 'foreground' };
    }
    if (endpoint && (endpoint.item.id !== item.id || endpoint.revision !== revisionOf(item))) return false;
    if (endpoint) {
      const valid = current;
      current = () => valid() && this.ends.get(card) === endpoint;
    }
    const pending = this.loading.get(card);
    if (pending) {
      // A focus and its hover can both arrive during the same background
      // retry. Remember one request for this read, never a passive repaint.
      if (endpoint && (options?.intent || options?.readClass === 'foreground')) endpoint.requested = true;
      return pending;
    }
    if (endpoint) endpoint.requested = false;
    const epoch = this.epochs.get(item.id);
    const reading = this.expandCard(card, item, current, options);
    this.loading.set(card, reading);
    try { return await reading; }
    finally {
      this.loading.delete(card);
      const end = this.ends.get(card);
      // An intersection reported during the obsolete read could not take the slot.
      // Re-observe only the current endpoint, so a fold or scroll still wins.
      if (end?.item.preview && card.isConnected && card.dataset.whole !== 'shown' &&
          (end !== endpoint || this.epochs.get(item.id) !== epoch)) {
        this.observeDossierEnd(card);
      }
    }
  }

  async expandCard(card, item, current, { readClass = 'background', height: feedHeight, automatic = false, sample } = {}) {
    const preview = card.querySelector(':scope > .message-preview');
    const shown = () => card.dataset.designed && !Object.hasOwn(card.dataset, 'designedPlain')
      ? card.querySelector(':scope > .designed-card') ?? preview : preview;
    if (!preview) return false;
    const measured = automatic && sample?.target === shown() && sample.boundingClientRect?.height &&
      !preview.closest?.('[hidden]');
    if (!measured && !shown()?.getBoundingClientRect().height) return false;
    const epoch = this.epochs.get(item.id);
    const readingEnd = this.ends.get(card);
    if (readingEnd && !readingEnd.refused) {
      card.dataset.endRead ??= 'pending';
      if (automatic && readingEnd.retry) readingEnd.retry.attempts++;
      if (card.dataset.endRead === 'failed') this.endStatus(card, readingEnd, false);
      readingEnd.hint ??= setTimeout(() => {
        if (this.ends.get(card) === readingEnd && card.isConnected) this.endStatus(card, readingEnd, false);
      }, 2000);
    }
    let body;
    try {
      try { body = await this.whole(item.id, readClass); }
      catch (error) {
        if (readClass === 'foreground' || !card.isConnected || !current() || this.epochs.get(item.id) !== epoch ||
            !shown()?.getBoundingClientRect().height || card.dataset.full === 'shown') throw error;
        if (automatic) {
          // An already focused card alone never promotes an automatic read.
          // Fulfil a new request before displaying a failure or arming a timer.
          if (!readingEnd?.requested || readingEnd.visible === false || !transientRead(error)) throw error;
        } else {
          const active = card.ownerDocument?.activeElement;
          if (!isBusy(error) || active !== card && !card.contains(active)) throw error;
        }
        body = await this.whole(item.id, 'foreground');
      }
    } catch (error) {
      const end = this.ends.get(card);
      if (card.isConnected && current() && end?.item.id === item.id &&
          end.revision === revisionOf(item) && this.epochs.get(item.id) === epoch && !end.refused) {
        this.retryEnd(card, end, error);
      }
      return false;
    }
    try {
      // The whole words replace the excerpt's elements. Lighting the card reads
      // them, so they can come while a press on the card is held, and the
      // browser sends no click for a press whose element went from under it:
      // the Reader the click opens would never open. They wait for the press
      // and its click to be over.
      if (this.press) await this.press.over();
      if (!card.isConnected || !current() || this.epochs.get(item.id) !== epoch ||
          !shown()?.getBoundingClientRect().height || card.dataset.full === 'shown') return false;
      // The words are available even when a focused Copy button delays paint.
      // Keep the excerpt cue hidden until paint. Measuring it here would
      // inflate the saved phone height when a reply makes this a middle card.
      if (readingEnd) clearEndRead(card, readingEnd, { pending: true });
      // Lighting a preview fetches the full text. Keep the same Copy button
      // under keyboard focus until the reader leaves it.
      const active = preview.ownerDocument?.activeElement;
      if (active?.matches?.('.fence-copy, .inline-code-copy') && preview.contains(feedFence(active) ?? active)) {
        active.addEventListener('blur', () => {
          if (current()) void this.expand(card, item, current, { readClass });
        }, { once: true });
        return false;
      }
      // Measure only while the message is shown, never a closed stack's zero-
      // height root. Keep the whole card's size, including its header and cue.
      // A reply may have docked while the whole source was loading. Its
      // field is outside the source's scrolling room, including on close.
      const end = card.dataset.dossierEnd === 'true';
      const view = card.ownerDocument.defaultView;
      const keptHeight = feedHeight || parseFloat(card.style.getPropertyValue?.('--reply-card-height'));
      let height = keptHeight || card.getBoundingClientRect().height;
      const composer = end && !keptHeight && card.querySelector(':scope > .card-reply-composer:not([hidden])');
      if (composer) {
        const style = view.getComputedStyle(composer);
        height -= composer.getBoundingClientRect().height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
      }
      let cap = `${Math.ceil(height)}px`;
      if (end && !feedHeight && view?.matchMedia?.('(pointer: coarse)').matches) {
        // The endpoint's excerpt can grow past the phone cap. Keep the same
        // limit as other cards underneath it, for when a reply takes its place.
        const frame = Math.max(0, Math.ceil(height - shown().getBoundingClientRect().height));
        cap = `min(${cap}, calc(${frame}px + var(--card-excerpt-height, ${cap})))`;
      }
      const paint = () => {
        card.style.maxHeight = cap;
        formatWords(preview, body, cardWordOptions({ ...item, preview: false,
          reply_basis: this.bases.get(item.id), struck: this.strikes.get(item.id) },
        { revision: this.revisions.get(item.id), copyFences: 'feed', editableCode: this.editableCode(item),
          displayRules: this.displayRules(), showChanges: this.changes?.shown(item.id, revisionOf(item)) ?? true }));
        preview.classList.add('scroll-in-place');
        card.classList.add('scroll-in-place');
        edges(card);
        card.addEventListener('scroll', () => edges(card), { passive: true });
        const cue = card.querySelector(':scope > .message-preview-cue');
        if (cue) cue.textContent = SCROLL_CUE;
        card.dataset.whole = 'shown';
        if (readingEnd) delete card.dataset.endRead;
        this.changed(card, item);
      };
      if (end) this.hold(paint);
      else paint();
      return true;
    } catch { return false; }
  }
}
