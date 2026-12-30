import { isDismissOnlyMessage } from './question-state.mjs';
import { dismissMenuUndos } from './toast-tray.mjs';
import { onLayout, swipeLanding } from './after-paint.mjs';
import { menuColorSwatches } from './color-picker.mjs';
import { keepWindowOverlayScroll } from './window-scroll.mjs';
import { feedFence } from './feed-fence-copy.mjs';
import { inlineStops, focusStop } from './message-controls.mjs';
// The topic page's light and message bar (docs/interaction.md).
//
// The message under the pointer lights, as a passage lights in the Reader,
// and an unfolded card gets buttons over its top corner: ✅ and 🚫 for a
// go-ahead, Ask for update, Show full message, Pin, ⋯, and Close for a dossier opening.
// Chat bubbles share this bar. Desktop Chat adds 👍 first when allowed
// and Fold before More. The touch bar stays below the tapped bubble.
// Right-clicking the message opens its menu at the pointer (docs/links.md).
// Under the pointer a passage
// of the message lights too, as in the Reader (FeedPassages): Return on it
// quotes it in the Reader's reply, and ⌘C copies it; with none lit, Return
// replies with nothing quoted, as Reply does. ↑ and ↓ move the light;
// Tab onto a card lights it too, and Tab again goes through its bar (tab). A click on a lit card opens it in the Reader.
// On a phone, a tap lights a card and shows its bar. A press held on its 👍
// chip names who, which a pointer reads on hover. A tap on the card's body
// opens it, and a tap
// anywhere else lets the light go. A cut-off card reads on in
// place once lit (CardScroll), under the wheel or a finger.
//
// The bar is one element for the page, placed over whichever card is lit, so
// the cards themselves (buttons, folded into quiet lines between others) keep
// their shape. The bar never covers the reply arrow beside a card's time.
import { cardIn } from './fold.mjs';
import { dismissPopoverOnPress } from './dismiss.mjs';
import { archiveDossierKey, fileDossierKey, readerMessageKey, pageItself, writing, readingMovement, plainReturn, returnIntent, visibleFeedSelection, focusedDossier } from './pane-keys.mjs';
import { copyKey, onMac } from './writing-input.mjs';
import { mayReact, paintMessageEmoji } from './emoji-reactions.mjs';
import { paintReactions, paintThumbPending, mayThumb, mayAnswer, currentThumbs, thumbed, ungivenThumb, answerOf, ANSWER_WORDS } from './reactions.mjs';
import { replyPill, paintReplyPill } from './reply-pill.mjs';
import { entries, entryOf, navigationStops, shownSelected, stopAt, onEarlierRow, preparedDossierOf, headClick } from './reply-stacks.mjs';
import { revealSelection } from './reveal.mjs';
import { showGlyph } from './glyphs.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { FeedPassages } from './feed-passages.mjs';
import { drawnRevision, hasTextDisplayRules, selectsSourceLabel } from './message-format.mjs';
import { selectionHTML } from './clipboard-selection.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { noteAt } from './press-note.mjs';
import { reach } from './arrow-reach.mjs';
import { glyph } from './glyphs.mjs';
import {orderShelvedDossierItems, renderMessagePalette} from './message-palette.mjs';
import { ARCHIVE_KEYS, CLOSE_IN_DOCK, bringBackLabel, FILE_TO_WIKI_KEYS, PUT_AWAY } from './stack-menu-items.mjs';
import { listen, shell } from './in-place-navigation.mjs';
import { panes } from './panes.mjs';
import { phoneRailSelection } from './dossier-selection.mjs';

const BAR_MARGIN = 8;
const BAR_COMPACT_WIDTH = 360;
const BAR_OPTIONAL_ACTIONS = ['update', 'keep', 'full', 'pin'];
const WINDOW_BAR_INSET = 12;

// How the page's last press was made, kept for the whole page past its moves
// (in-place-navigation.mjs): the light a move makes afresh knows that a
// finger's tap began the move (item 613: a tap on a topic's count lands on
// its message, and WebKit's mouse move after the landing's scroll then only
// places the pointer, lighting no card that came under the finger). Keep the
// mouse's last position too: WebKit may repeat it after the new topic scrolls,
// and that stationary event must not clear the landing's selection.
const presses = new WeakMap();
function pressOf(doc) {
  let press = presses.get(doc);
  if (press) return press;
  press = { touch: false, pointer: null }; presses.set(doc, press);
  if (typeof EventTarget === 'function' && doc instanceof EventTarget) {
    listen(doc, 'pointerdown', event => {
      press.touch = event.pointerType === 'touch';
      press.pointer = press.touch ? null : { x: event.screenX, y: event.screenY };
    }, true);
    listen(doc, 'pointermove', event => {
      if (event.pointerType !== 'touch') press.pointer = { x: event.screenX, y: event.screenY };
    }, true);
  }
  return press;
}

const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const POP_OUT_TOOL = '[data-card-tool="pop"], .stack-tools > .message-pop-out, .cover-window-tools > .cover-pop-out';

// On touch screens the count can move out from under the finger, leaving
// Update or the adjacent Archive button there. Remember only a newly
// revealed row. A deliberate move beyond one phone tool still works.
const HEAD_TOOL_DELAY = 500, HEAD_TOOL_REACH = 44;

// The author and count share the outer tab. Buttons inside it keep their own press.
function dossierTab(host, at) {
  const tab = at.closest?.('.stack-head:not(.stack-tab-details)');
  if (!tab || !host.contains(at) || at.closest('.only-new')) return null;
  const control = at.closest('a, button, [role=button], .stack-act, input, textarea, select, [contenteditable]');
  return tab.contains(control) ? null : tab;
}

const READING_ACTION_ROW = ':scope > .message-reactions:has(>.message-card-tools)';
const READING_GAP = 8, READING_FADE = 16;

function scrollsUnderControls(card) {
  return card.classList.contains('scroll-in-place') && !Object.hasOwn(card.dataset, 'dossierEnd');
}

function scrollsPastControls(card) {
  return card.hasAttribute('data-tall-dossier-end') &&
    !card.hasAttribute('data-card-reply') && !card.hasAttribute('data-card-edit');
}

function readingActionRow(card) {
  return card.querySelector(scrollsPastControls(card) ? ':scope > .message-reactions' : READING_ACTION_ROW);
}

function keepFooterBelowByline(card, row) {
  const view = card.ownerDocument.defaultView;
  const bottom = card.ownerDocument.documentElement.clientHeight -
    (Number.parseFloat(view.getComputedStyle(row).insetBlockEnd) || 0);
  const words = card.querySelector(':scope > .message-preview');
  const top = (words ?? card).getBoundingClientRect().top;
  // Keep a full touch target of clearance before sticking over the words.
  // Otherwise a tap on the blank row can be snapped to the byline.
  return bottom - Math.max(44, row.offsetHeight) - top >= 44;
}

// Put the fade on the scrolling contents, so the row and its gaps stay clear.
function readingFade(host, card) {
  const cutoffs = new Map();
  const page = scrollsPastControls(card);
  if (!host.contains(card) || (!page && (!scrollsUnderControls(card) ||
      card.scrollTop + card.clientHeight >= card.scrollHeight - 1))) return cutoffs;
  const row = readingActionRow(card);
  if (page && row) {
    const clear = keepFooterBelowByline(card, row);
    card.toggleAttribute('data-footer-near-byline', !clear);
    if (!clear) return cutoffs;
  }
  const controls = row?.getBoundingClientRect();
  if (!controls?.height) return cutoffs;

  const cutoff = controls.top - READING_GAP;
  const edge = page ? controls.top : cutoff - READING_FADE;
  for (const child of card.children) {
    if (child === row) break;
    const box = child.getBoundingClientRect();
    if (box.height && box.bottom > edge) cutoffs.set(child, Math.max(0, cutoff - box.top));
  }
  return cutoffs;
}

// Reply lives in the card footer. Reuse its button when a standalone
// card becomes a thread, and keep the pill ahead of Show all and Pop out.
class CardFooter {
  constructor(line) {
    this.line = line;
    this.slot = line.querySelector(':scope > .message-reply-slot');
    this.buttons = {
      reply: this.slot?.firstElementChild ?? line.querySelector(':scope > .message-card-reply'),
      tools: line.querySelector(':scope > .message-card-tools'),
    };
  }
  replyButton(doc) {
    if (!this.buttons.reply) {
      const reply = this.buttons.reply = doc.createElement('button');
      reply.type = 'button';
      reply.className = 'message-card-reply';
    }
    return this.buttons.reply;
  }
  paintArrow(doc, author, allowed) {
    if (this.slot) { this.slot.remove(); this.buttons.reply = null; }
    if (!allowed) { this.buttons.reply?.remove(); return; }
    const reply = this.replyButton(doc);
    const label = 'Reply to ' + author;
    if (reply.getAttribute('aria-label') !== label) reply.setAttribute('aria-label', label);
    if (!reply.firstElementChild) { showGlyph(this.buttons.reply, 'reply', doc); }
    if (reply !== this.line.lastElementChild) this.line.append(reply);
  }
  paintPill(doc, author) {
    const reply = this.replyButton(doc), { tools } = this.buttons;
    if (!this.slot) {
      const label = doc.createElement('span'), key = doc.createElement('kbd');
      label.className = 'message-reply-label';
      key.textContent = 'R';
      key.setAttribute('aria-hidden', 'true');
      reply.replaceChildren(glyph('reply', doc, 14), label, key);
      reply.setAttribute('data-reply-pill', '');
      reply.setAttribute('aria-keyshortcuts', 'R');
      this.slot = doc.createElement('span');
      this.slot.className = 'message-reply-slot';
      this.slot.append(reply);
    }
    reply.dataset.author = author;
    if (this.slot.parentElement !== this.line || tools && this.slot.nextElementSibling !== tools)
      this.line.insertBefore(this.slot, tools);
  }
}

export class MessageMenu {
  // host: #messages. messages(): current feed including dossier heads. viewer, kind:
  // who reads. reply(id, card): the Reader on it, the cursor in the reply.
  // inlineReply(id, card): the card's Reply in that source card.
  // foldMessage(item): fold the open Chat reply for this viewer.
  // thumb(item, on) and answer(item, yes|no): the person's acts.
  // expand(card, item): reads a cut-off card on in place. more(item, button):
  // the message's ⋯ menu, opened from the bar's ⋯ (openMessageMenu).
  // editChoice(item, card): the shared menu's current Edit descriptor, or none.
  // updateChoice(item, card): the shared message update action and its state.
  // pinChoices(item, card): current Pin or Unpin actions from the topic.
  // copy(item, words): puts the message's words on the clipboard, or the
  // words given, a passage of them (⌘C, copies). quote(id, card, chosen): the
  // Reader on it with chosen ({start, end, text} of its words) quoted.
  // clipped(card, item): whether the card cuts its message off; showFull(card, item): shows it whole there, as ⋯'s
  // Show full message does. The card's bottom row also offers a desktop pop-out.
  // navigate(): materialize waiting arrivals at a confirmed feed-key destination.
  // feedTop(): the top edge available below pinned topic controls.
  constructor({ host, cardLayer = null, feedTop = () => 0, messages, viewer, kind, reply, inlineReply = reply, quote = (id, card) => reply(id, card), thumb, answer, more, foldMessage, editChoice = () => null, updateChoice = () => null, pinChoices, expand = () => {}, copy = () => {},
    clipped = () => false, showFull = async () => {}, keepChoice, acted = () => {}, navigate = () => {}, pending = () => null, canPopOut, popOut, paintWindowReaction, nameOf, emoji = null, write = () => { panes.things?.leave?.(); return shell.write(null); }, mac = onMac(), doc = document }) {
    Object.assign(this, { host, cardLayer, feedTop, messages, viewer, kind, reply, inlineReply, quote, thumb, answer, more, foldMessage, editChoice, updateChoice, pinChoices, expand, copy, clipped, showFull, keepChoice, acted, navigate, pending, canPopOut, popOut, paintWindowReaction, nameOf, emoji, write, mac, doc });
    this.lit = null; this.touch = pressOf(doc).touch; this.before = null;
    this.bar = this.buildBar();
    keepWindowOverlayScroll(this.bar, true);
    this.passages = new FeedPassages({ host, cardLayer, doc, lights: () => this.returns(), entryOf: target => this.entryOf(target) });
    // Scrolling or a repaint can put another card under a stationary pointer
    // and fire pointerover. Only actual pointer movement takes the light from
    // the keyboard; otherwise repeated arrows can bounce between stacks.
    let pointer = pressOf(doc).pointer, reverseTab = null, touchPopPress = false;
    let chatAuthorPress = null, tabPress = null, toolPress = null;
    const revealedTools = new WeakMap();
    const cardToolInput = (touch, pressed) => {
      // One mode change covers the loaded cards and their floating copies.
      if (touch) {
        const pop = doc.activeElement?.closest?.(POP_OUT_TOOL);
        const target = pop?.closest('.message-card')
          ?? pop?.parentElement?.querySelector('[data-tool=reply], .message-window-more:enabled')
          ?? pop?.closest('.dossier-cover')?.querySelector('.cover-ask-field:enabled');
        target?.focus({ preventScroll: true });
      }
      const changed = this.touchTools !== touch;
      doc.documentElement.toggleAttribute('data-touch-card-tools', touch);
      // A genuine move or key can keep the same bubble lit. Refresh it
      // too. On a press elsewhere, growing the old bubble's touch track
      // would move the target before click. Let the new selection paint.
      if (changed && this.lit && cardIn(this.lit).dataset.chatBubble) {
        this.pressedBubble = null;
        if (!pressed || cardIn(this.lit).contains(pressed)) this.paintBar();
      }
    };
    doc.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      // WebKit also emits pointermove after a scroll with unchanged screen
      // coordinates. That event must not take selection from the keyboard.
      // After a finger's press the pointer has no place yet, and the first
      // mouse move only gives it one: WebKit may send a mouse's move after a
      // scroll that follows a tap, and that move must not take a light the
      // tap gave (docs/reply-stacks.md, "The bar").
      const still = pointer ? pointer.x === event.screenX && pointer.y === event.screenY : this.touch;
      pointer = { x: event.screenX, y: event.screenY };
      // While the bar's ⋯ menu is open the light stays on its message.
      if (still || this.menuOpen() || swipeLanding(doc.defaultView)) return;
      cardToolInput(false);
      if (focusedDossier(this.host, doc.activeElement)) return;
      const header = this.cardLayer?.contains(event.target) && event.target.closest?.('.message-window-header');
      // A raised bar can be separated from its message by a window header
      // or a reply excerpt and its margin. Keep the light across that gap.
      const path = this.echoPath;
      const crossing = path && !this.bar.hidden && path.echo.nextElementSibling === this.lit &&
        (path.echo.contains(event.target) || event.target === path.echo.parentElement &&
          event.clientY >= path.top && event.clientY <= path.bottom &&
          event.clientX >= path.left && event.clientX <= path.right);
      if (crossing || header && this.lit?.closest('.message-window') === header.closest('.message-window')) {
        this.passages.follow(null);
        return;
      }
      const entry = this.entryOf(event.target);
      // Reaching for Retry or Show all must not start a read that
      // replaces the control before the click lands.
      if (entry && cardIn(entry).dataset.endRead && event.target.closest?.('.dossier-end-status, [data-card-tool]')) {
        if (entry !== this.lit) this.light(entry, false);
        return;
      }
      if (entry && entry !== this.lit) this.light(entry);
      else if (!entry && !this.ownsControls(event.target)) this.light(null);
      // The keys follow the pointer too (item 387): what it moved onto takes the keyboard's place, as a click gives it (claim).
      if (this.host.contains(event.target)) this.hover(event);
      else if (this.cardLayer?.contains(event.target)) this.hover(event);
      // Then the passage under it lights, where Return would quote it (FeedPassages).
      if (header) return;
      if (entry && entry === this.lit) this.passages.point(event, entry);
    });
    // What was lit when the press began: the press itself focuses the card,
    // which lights it, before its click arrives.
    doc.addEventListener('pointerdown', event => {
      const pill = event.target.closest?.('[data-reply-pill]');
      this.pillPress = pill && { pill, edit: pill.hasAttribute('data-edit-pill') };
      reverseTab = null; this.touch = event.pointerType === 'touch'; this.before = this.lit;
      chatAuthorPress = this.touch && event.target.closest?.('.stack-who')
        ? event.target.closest('.reply-stack[data-view=chat][data-fold=open]') : null;
      const hit = this.touch && this.tallEnds.size ? doc.elementFromPoint(event.clientX, event.clientY) : null;
      this.blankStickyFooter = hit && !hit.closest('button,a,[data-react]') ?
        hit.closest('[data-tall-dossier-end]:not([data-footer-near-byline]) > .message-reactions') : null;
      // Another finger must neither arm nor displace the primary tap.
      if (event.isPrimary !== false) {
        toolPress = null;
        if (this.touch && host.contains(event.target)) {
          const head = event.target.closest?.('.stack-head')?.closest('.reply-stack');
          const tools = event.target.closest?.('.stack-tools')?.parentElement;
          const prior = tools && revealedTools.get(tools);
          if (head && doc.defaultView.getComputedStyle(head).getPropertyValue?.('--stack-tools-held').trim() === '0') {
            toolPress = { head, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
          } else if (prior && event.timeStamp - prior.at < HEAD_TOOL_DELAY &&
              Math.hypot(event.clientX - prior.x, event.clientY - prior.y) <= HEAD_TOOL_REACH) {
            toolPress = { tools, pointerId: event.pointerId };
          }
        }
        const tab = this.touch && !event.target.closest?.('.stack-name') && dossierTab(host, event.target);
        const stack = tab && tab.closest('.reply-stack');
        // Chat keeps its own selection across a change of focus.
        tabPress = stack && stack.dataset.fold === 'open' && stack.dataset.view !== 'chat'
          ? { tab, selected: doc.activeElement === tab, pointerId: event.pointerId } : null;
      }
      touchPopPress = this.touch && Boolean(event.target.closest?.(POP_OUT_TOOL));
      if (touchPopPress) event.preventDefault();
      cardToolInput(this.touch, event.target);
      pressOf(doc).keyboard = false;
      // A click can leave the very same header focused, even :focus-visible.
      // Keep the keys' destination and change only how the folder is painted.
      host.toggleAttribute('data-dossier-pointer', true);
      // Every tap starts afresh, including the second tap in the rail drawer.
      pointer = this.touch ? null : { x: event.screenX, y: event.screenY };
    }, true);
    doc.addEventListener('pointercancel', event => {
      chatAuthorPress = null;
      if (event.pointerId === tabPress?.pointerId) tabPress = null;
      if (event.pointerId === toolPress?.pointerId) toolPress = null;
    }, true);
    const releaseReplyPill = () => {
      const press = this.pillPress;
      if (!press) return;
      // The release can flush an arrival before the browser dispatches click.
      // Leave the pressed Edit in the row until its click has been heard.
      doc.defaultView.requestAnimationFrame(() => {
        if (this.pillPress === press) this.pillPress = null;
        const card = press.repaint;
        if (!card?.isConnected) return;
        const item = this.item(card.dataset.id);
        if (item) this.paintReplyActions(card, item);
      });
    };
    for (const event of ['pointerup', 'pointercancel', 'contextmenu']) {
      doc.addEventListener(event, releaseReplyPill, true);
    }
    doc.defaultView.addEventListener('blur', releaseReplyPill);
    // The compatibility mouse press would focus the opening card (and
    // move the tab) before click. Let claim focus the tab on the click.
    host.addEventListener('mousedown', event => {
      if (tabPress?.tab.contains(event.target) && !writing(doc.activeElement) &&
          doc.getSelection?.()?.isCollapsed !== false) event.preventDefault();
    }, true);
    // Hiding the pressed tool can retarget the touch click to its card.
    doc.addEventListener('click', event => {
      if (!touchPopPress || event.detail === 0) return;
      touchPopPress = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    // A press on the card's reaction line acts without opening the card.
    // A phone tap on the message body goes straight to its reply (907).
    // Ask choices, body links, and agent names act on their first tap.
    // A tap on blank space can still light the card.
    const cardClick = event => {
      const pressed = chatAuthorPress;
      chatAuthorPress = null;
      if (event.defaultPrevented || event.target.closest?.('#reader, .message-edit-in-card, .message-emoji, .dossier-end-status')) return;
      const entry = this.entryOf(event.target);
      if (!entry) return;
      const blank = this.blankStickyFooter;
      this.blankStickyFooter = null;
      // Touch target adjustment can snap a blank footer tap to an author
      // button a few pixels away. Keep the action on the footer's card.
      if (event.detail && blank && blank.parentElement === cardIn(entry) && !blank.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        this.light(entry);
        return;
      }
      // Switching to touch tools can move the byline before the native
      // click. A press that slipped onto its header only selects the
      // dossier. A deliberate second tap on the author still folds it.
      if (pressed && event.detail > 0 && pressed.dataset.view === 'chat' && pressed.dataset.fold === 'open' &&
          event.target.closest?.('.stack-head')?.closest('.reply-stack') === pressed &&
          !event.target.closest('.stack-who')) {
        this.light(entry);
        event.preventDefault(); event.stopPropagation();
        return;
      }
      // WebKit reports a touch as a mouse click with a different ID. An
      // actual mouse down already cleared tabPress. Keyboard clicks and
      // clicks from a different finger cannot complete the saved touch.
      const compatibility = event.pointerId == null || event.pointerType === 'mouse';
      const press = event.detail && (compatibility || event.pointerId === tabPress?.pointerId) ? tabPress : null;
      if (press) tabPress = null;
      if (press?.tab.contains(event.target)) {
        // WebKit can redirect a metadata tap to a nearby control. Consume
        // that click even if the dossier folded while the finger was down.
        event.preventDefault(); event.stopImmediatePropagation();
        const stack = press.tab.closest('.reply-stack');
        if (stack?.dataset.fold !== 'open' || stack.dataset.view === 'chat') return;
        this.claim(press.tab);
        if (press.selected) headClick(host, entry, { target: press.tab });
        return;
      }
      if (event.target.closest?.('.message-changes-toggle, .message-edit-history-button, .designed-card-toggle')) return;
      // A tap on a message is an action for its visit-only arrival mark.
      // Stack controls act on their own target; expanding preserves replies.
      if (this.touch && !event.target.closest?.('.stack-head, .fold-line, .stack-earlier')) this.acted(entry.dataset.id);
      const control = event.target.closest?.('[data-react], [data-card-tool], .message-card-reply');
      if (control && cardIn(entry).contains(control)) {
        event.preventDefault(); event.stopPropagation();
        // Touch releases can flush a repaint before the native click.
        const edit = event.detail && this.pillPress?.pill === control
          ? this.pillPress.edit : control.hasAttribute('data-edit-pill');
        this.light(entry, false);
        if (control.getAttribute('aria-disabled') !== 'true')
          this.act(control.dataset.cardTool ?? control.dataset.react ?? (edit ? 'edit-pill' : 'reply'), entry);
        return;
      }
      const card = cardIn(entry), pill = replyPill(card);
      // The transparent hit area around the text belongs to the bubble.
      // A press on padding can show the bar, but only words open Reader.
      if (card.dataset.chatBubble === 'own' && event.target === card && event.detail > 0 &&
          event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
        const box = card.querySelector(':scope > .chat-surface')?.getBoundingClientRect();
        if (box && event.clientX >= box.left && event.clientX <= box.right &&
            event.clientY >= box.top && event.clientY <= box.bottom) {
          this.pressOwnBubble(entry, false);
          return;
        }
      }
      // Bubble buttons already own their action, including the excerpt link.
      if (card.classList.contains('dm-bubble') && event.target.closest?.('button')) return;
      // The Edit strip is still active. Reply requires the button itself.
      if (!card.dataset.chatBubble && pill?.hasAttribute('data-edit-pill') && (!this.touch || this.before === entry) && !card.hasAttribute('data-card-reply') &&
          event.target.matches?.('.message-reactions') &&
          event.target.closest('.message-card') === card) {
        event.preventDefault(); event.stopPropagation();
        this.light(entry); this.act('edit', entry);
        return;
      }
      // An earlier message's row shows whole at the first tap (reply-stacks.mjs, item 476); its tab, and the card
      // drawn whole under Only new, light first as any card's does.
      if (onEarlierRow(entry, event.target)) return;
      if (event.target.closest?.('[data-card-image-control], .stack-name, .stack-pen')) return;
      // A message folded to its row unfolds at the first tap (reply-stacks.mjs).
      // A focused row can have lost its light to the pointer. Restore it on
      // touch so the bar appears when the row opens, even without a focusin.
      if (this.touch && entry !== this.lit && cardIn(entry).dataset.folded === 'true' && this.barless(entry)) this.light(entry);
      // Keyboard activation belongs to the focused card or control after a tap elsewhere.
      if (event.detail === 0) return;
      if (this.touch && entry !== this.before && !event.target.closest?.('a, .message-preview, .card-reply-composer, .fold-line, .image-thumb, .note-corner, .cover-refresh-glyph, .waiting-silence, .stack-new-action, .stack-star')
          && !event.target.closest?.('.message-preview-cue, [data-designed-words], .inline-code-click, .inline-code-editable')
          && !event.target.closest?.('button.ask-choice-chip, button.ask-choice-close, button.ask-choice-reopen')
          && !event.target.closest?.('button.wiki-done')
          && !event.target.closest?.('[data-open-agent]')
          && cardIn(entry).dataset.folded !== 'true') {
        this.light(entry);
        // The reply arrow answers its own first tap with its words (card-reading.mjs).
        if (event.target.closest?.('.replied-mark')) return;
        event.preventDefault(); event.stopPropagation();
      }
    };
    // A click or tap in a message or a dossier also moves the keys' place there
    // (item 386): it runs before the control pressed acts, so whatever that
    // control focuses itself (a menu, the Reader, a field) still takes the focus.
    // Focusing the Chat tab clears its light. Carry this tap's selection
    // across focus, even when cardClick stops propagation on the same host.
    const chatSelection = new WeakMap();
    host.addEventListener('click', event => {
      // Use the original press even when WebKit redirects a Chat count
      // click to the section or reports a mouse click with a new ID.
      if (toolPress && event.detail && (event.pointerId == null || event.pointerType === 'mouse' ||
          event.pointerId === toolPress.pointerId)) {
        const { head, tools, x, y } = toolPress;
        toolPress = null;
        if (head?.contains(event.target)) revealedTools.set(head, { x, y, at: event.timeStamp });
        if (tools && event.target.closest?.('.stack-tools')?.parentElement === tools) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
      }
      cardClick(event);
      if (this.touch && event.detail > 0 && this.lit &&
          event.target.closest?.('.stack-head')?.closest('.reply-stack[data-view=chat][data-fold=open]') &&
          this.entryOf(event.target) === this.lit) chatSelection.set(event, this.lit);
    }, true);
    host.addEventListener('click', event => this.claim(event.target), true);
    host.addEventListener('click', event => {
      const selected = chatSelection.get(event);
      if (selected && !this.lit) this.light(selected);
    }, true);
    cardLayer?.addEventListener('click', cardClick, true);
    cardLayer?.addEventListener('click', event => this.claim(event.target), true);
    // A tap anywhere but a message, its bar, its menu or a pop-up lets the light go. A
    // finger lifted after a scroll ends in pointercancel, so scrolling keeps it.
    // Where the tap landed is read from the path the release was sent along: a
    // repaint held through the press runs as the finger lifts (press-hold.mjs),
    // before this hears it, and can replace the element it landed on, which no
    // longer says which message it was in. Its nearest part still drawn does.
    doc.addEventListener('pointerup', event => {
      if (event.pointerType !== 'touch' || !this.lit) return;
      const at = event.composedPath().find(node => node.nodeType === 1 && node.isConnected) ?? null;
      if (!this.entryOf(at) && !this.ownsControls(at) && !at?.closest?.('dialog')) this.light(null);
    });
    doc.addEventListener('focusin', event => {
      // The corner buttons are siblings of the message, but focusing one
      // still selects its own notice (including focus restored after a save).
      const corner = event.target.closest?.('.notice-actions');
      const entry = this.entryOf(event.target) ?? corner?.parentElement?.querySelector(':scope > [data-id]');
      const reverse = reverseTab;
      reverseTab = null;
      if (focusedDossier(host, event.target)) this.light(null);
      else if (entry && entry !== this.lit) this.light(entry, !event.target.closest?.('.dossier-end-status, [data-card-tool]'));
      else if (entry && event.target === cardIn(entry) && event.target.dataset.endRead) this.paintBar(true);
      // Safari may focus the page itself when a clicked stack unfolds. That
      // is not a move to another control and must keep the selected message.
      else if (!entry && !pageItself(event.target, doc) && !this.ownsControls(event.target)) this.light(null);
      // On backward entry the browser lands on this card's last native stop.
      // A Copy button after it in the message lives outside native tab order.
      if (reverse && !reverse.defaultPrevented && entry && this.entryOf(reverse.target) !== entry) {
        const card = cardIn(entry);
        if (entry.parentElement?.dataset?.noticeCard !== undefined) {
          // Backward entry lands on ⋯ in Chromium and can skip buttons
          // entirely in WebKit. Lighting the card reveals its final controls.
          const last = inlineStops(card).at(-1) ?? this.moreFor(entry);
          if (last && last !== event.target) focusStop(last);
        } else if (card.contains(event.target)) {
          const last = inlineStops(card).at(-1);
          if (feedFence(last)) focusStop(last);
        }
      }
    });
    doc.addEventListener('keyup', event => { if (event.key === 'Tab') reverseTab = null; });
    // Pointer selection need not move DOM focus. Pane movement restores the
    // focused pane's light; Return follows the outline already drawn.
    doc.addEventListener('keydown', event => {
      if (!event.isComposing && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab', 'Enter', ' '].includes(event.key)) {
        host.removeAttribute('data-dossier-pointer');
        cardToolInput(false);
      }
      // Resolve Return before stale DOM focus can restore another pane’s light.
      if (plainReturn(event)) { this.returnKey(event); return; }
      if (!event.isComposing && !['Enter', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) pressOf(doc).keyboard = true;
      if (event.isComposing || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab', 'Enter', ' '].includes(event.key)) return;
      reverseTab = event.key === 'Tab' && event.shiftKey && !event.ctrlKey && !event.metaKey ? event : null;
      const at = doc.activeElement, entry = this.entryOf(at);
      if (focusedDossier(host, at)) this.light(null);
      else if (entry && !this.lit) this.light(entry);
      else if (!entry && !pageItself(at, doc) && !this.ownsControls(at)) this.light(null);
    }, true);
    doc.addEventListener('keydown', event => this.key(event));
    doc.addEventListener('copy', event => this.copySelection(event));
    this.tallEnds = new Set();
    const refreshTallFades = () => {
      for (const card of this.tallEnds) {
        if (host.contains(card)) this.refreshReadingFade(card);
        else this.tallEnds.delete(card);
      }
    };
    doc.defaultView.addEventListener('scroll', () => {
      this.place();
      refreshTallFades();
    }, { passive: true });
    cardLayer?.addEventListener('scroll', () => this.place(), { passive: true, capture: true });
    const fading = new WeakMap(), fadeCards = new Set();
    let fadeFrame = null;
    this.refreshReadingFade = card => {
      if (!fading.has(card) && !scrollsUnderControls(card) && !scrollsPastControls(card)) return;
      fadeCards.add(card);
      fadeFrame ??= doc.defaultView.requestAnimationFrame(() => {
        fadeFrame = null;
        const fades = [...fadeCards].map(card => [card, readingFade(host, card)]);
        fadeCards.clear();
        for (const [card, cutoffs] of fades) {
          const previous = fading.get(card);
          for (const child of previous?.keys() ?? []) if (!cutoffs.has(child)) {
            delete child.dataset.readingFade;
            child.style.removeProperty('--reading-edge');
          }
          for (const [child, edge] of cutoffs) if (previous?.get(child) !== edge) {
            child.dataset.readingFade = '';
            child.style.setProperty('--reading-edge', edge + 'px');
          }
          if (cutoffs.size) fading.set(card, cutoffs);
          else fading.delete(card);
        }
      });
    };
    host.addEventListener('scroll', event => {
      if (event.target.matches?.('.message-card')) this.refreshReadingFade(event.target);
    }, { passive: true, capture: true });
    host.addEventListener('focusin', event => {
      const focused = event.target, press = pressOf(doc);
      // A pointer press needs the target to stay under it until release.
      if (!press.keyboard || !focused.closest?.('[data-reading-fade]')) return;
      const card = focused.closest('.message-card');
      if (!card || (!scrollsUnderControls(card) && !scrollsPastControls(card))) return;
      doc.defaultView.requestAnimationFrame(() => {
        if (!press.keyboard || doc.activeElement !== focused || !host.contains(card)) return;
        const page = scrollsPastControls(card);
        if (!page && !scrollsUnderControls(card)) return;
        const row = readingActionRow(card)?.getBoundingClientRect();
        if (!row?.height) return;
        // Native focus scrolling knows the card's edge, not the mask. Leave
        // space for the focus outline as well as the fully painted words.
        const visibleBottom = row.top - READING_GAP - READING_FADE - 4;
        const hidden = focused.getBoundingClientRect().bottom - visibleBottom;
        if (hidden <= 0) return;
        if (page) doc.defaultView.scrollBy({ top: Math.ceil(hidden), behavior: 'instant' });
        else card.scrollTop += Math.ceil(hidden);
      });
    }, true);
    const toolEntries = new Set();
    let toolFrame = null, resizeTools = false;
    const paintTools = () => {
      const landing = swipeLanding(doc.defaultView);
      if (landing) { landing.then(() => onLayout(doc.defaultView, paintTools)); return; }
      toolFrame = null;
      const changed = resizeTools ? this.cardEntries() : [...toolEntries];
      toolEntries.clear();
      resizeTools = false;
      const tools = [];
      // Layout can run after removals or new arrivals. Read the feed afresh.
      let messages, clippingChanged = false;
      for (const entry of changed) {
        if (!entry.isConnected || entry.dataset.windowReference) continue;
        const item = (messages ??= this.messages()).get(entry.dataset.id);
        if (!item) continue;
        const card = cardIn(entry);
        const state = this.cardToolState(card, item, true);
        if (entry === this.lit && state.full !== this.barActions?.full) clippingChanged = true;
        tools.push([card, state]);
      }
      return () => {
        for (const [card, state] of tools) this.paintCardTools(card, state);
        if (clippingChanged) this.paintBar();
        else this.place();
      };
    };
    const refreshTools = entry => {
      if (entry) toolEntries.add(entry);
      else resizeTools = true;
      toolFrame ??= onLayout(doc.defaultView, paintTools);
    };
    this.refreshTools = refreshTools;
    doc.defaultView.addEventListener('resize', () => refreshTools());
    doc.defaultView.visualViewport?.addEventListener('scroll', refreshTallFades, { passive: true });
    doc.defaultView.visualViewport?.addEventListener('resize', () => {
      refreshTools();
      refreshTallFades();
    });
    doc.fonts?.addEventListener('loadingdone', () => refreshTools());
    doc.addEventListener('load', event => {
      const entry = this.entryOf(event.target);
      if (entry) refreshTools(entry);
    }, true);
    // Content above the lit card can grow or shrink without a scroll (the
    // side rail filling in above the topic on a phone, a card arriving): the
    // page's size changes, and the bar follows its card. Its ⋯ changes width
    // too ("Link copied"), and the bar keeps to its corner.
    this.sizes = new doc.defaultView.ResizeObserver(() => this.place());
    // A reply stack's head that comes to show only its row loses its bar, and
    // gets it back once its full message shows again, as a message a dossier
    // folds and unfolds does (barless). A lit message
    // its stack folds away loses its light, and its bar with it (place).
    const redrawTools = ['data-dossier-end', 'data-end-read', 'data-whole', 'data-full', 'data-floating-entry', 'data-folded', 'hidden'];
    const refresh = new doc.defaultView.MutationObserver(changes => {
      for (const change of changes) {
        if (!redrawTools.includes(change.attributeName) ||
            !change.target.matches('.message-card, .message-fold, [data-floating-entry]')) continue;
        const entry = this.entryOf(change.target);
        if (entry) refreshTools(entry);
      }
      if (this.lit) this.paintBar();
    });
    for (const surface of [host, cardLayer].filter(Boolean)) {
      refresh.observe(surface, { subtree: true, attributes: true, attributeFilter: ['data-head-open', 'data-single', 'data-earlier', 'data-notice-card', ...redrawTools] });
    }
  }
  buildBar() {
    const doc = this.doc, bar = doc.createElement('div');
    bar.className = 'message-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'This message'); bar.hidden = true;
    const make = (name, label, title) => {
      const button = doc.createElement('button');
      button.type = 'button'; button.dataset.act = name; button.textContent = label;
      button.setAttribute('aria-label', title);
      // The bar never takes the focus from the page on a press, so Return still
      // replies. On mousedown, not pointerdown: WebKit drops a tap's click when
      // its pointerdown is cancelled, and a tap's mousedown comes after the touch.
      button.addEventListener('mousedown', event => event.preventDefault());
      // A press on the bar puts the keys on its message, as a press in the message does (claim).
      button.onclick = () => { if (this.lit) this.claim(cardIn(this.lit)); this.act(name); };
      return button;
    };
    this.buttons = {
      thumb: make('thumb', '👍', 'Thumbs up'),
      reply: make('reply', '', 'Reply'),
      emoji: make('emoji', '+☺', 'Add emoji reaction'),
      yes: make('yes', '✅', 'Go ahead'),
      no: make('no', '🚫', "Don't"),
      update: make('update', '', 'Ask for update'),
      full: make('full', '', 'Show full message'),
      pin: make('pin', '', 'Pin to top'),
      fold: make('fold', '⌃', 'Fold message'),
      more: make('more', '⋯', 'More for this message'),
      keep: make('keep', '', CLOSE_IN_DOCK),
    };
    this.buttons.more.setAttribute('aria-haspopup', 'menu'); this.buttons.more.setAttribute('aria-expanded', 'false');
    this.buttons.thumb.hidden = this.buttons.fold.hidden = true;
    this.buttons.reply.hidden = this.buttons.emoji.hidden = true;
    this.buttons.emoji.setAttribute('aria-haspopup', 'dialog');
    showGlyph(this.buttons.reply, 'reply', doc);
    showGlyph(this.buttons.keep, 'close', doc);
    showGlyph(this.buttons.full, 'full', doc);
    showGlyph(this.buttons.pin, 'pin', doc);
    bar.append(...Object.values(this.buttons));
    doc.body.append(bar);
    return bar;
  }
  // The list entry a target is in: a card, or a fold holding its card, on its
  // own or in a reply stack (reply-stacks.mjs).
  entryOf(target) {
    if (target?.closest?.('#reader')) return null;
    const at = feedFence(target?.closest?.('.feed-fence-copy')) ?? target;
    if (this.cardLayer?.contains(at)) return at?.closest?.('[data-floating-entry]') ?? null;
    const entry = entryOf(this.host, at);
    return entry?.dataset.windowReference ? null : entry;
  }
  returnHost(at) {
    return this.cardLayer?.contains(at) || this.cardLayer?.contains(this.lit) ? this.cardLayer : this.host;
  }
  // A dossier's title bar glyphs are its controls too (reply-stacks.mjs): pressing or focusing one keeps the light.
  ownsControls(target) {
    // A Chat excerpt sits between cards. Removing the preceding touch bar
    // on pointerup or focusin shifts the excerpt away from the pending
    // native click. Let the link hand focus to its original first.
    if (this.touch && !pressOf(this.doc).keyboard && target?.closest?.('.reply-echo[data-chat-side]')) return true;
    return this.bar.contains(target) || Boolean(target?.closest?.('.message-menu-list, .stack-tools, .notice-actions, .emoji-picker'));
  }
  // The entries on show, in the page's order; a stack's folded replies are not.
  entries() {
    return navigationStops(this.host);
  }
  menuOpen() {
    return open?.anchor === this.buttons.pin || this.moreFor(this.lit)?.getAttribute('aria-expanded') === 'true';
  }
  // The lit entry's menu and "Link copied" anchor live on its byline or bar.
  moreFor(entry) {
    if (!entry || entry !== this.lit) return null;
    const byline = this.bylineTools(entry)?.querySelector('[data-tool=menu]');
    if (byline?.getAttribute('aria-expanded') === 'true') return byline;
    return !this.bar.hidden && this.bar.style.visibility !== 'hidden' ? this.buttons.more : byline ?? null;
  }
  bylineTools(entry) {
    const section = entry?.parentElement;
    if (section?.dataset?.noticeCard !== undefined) return section.querySelector(':scope > .notice-actions');
    return section?.dataset?.unframed === 'true' ? section.querySelector(':scope > .stack-tools') : null;
  }
  dossierControlTarget(event, code) {
    if (event.code !== code || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
        event.defaultPrevented || event.isComposing || event.repeat || open) return null;
    const at = this.doc.activeElement;
    if (writing(at) || writing(event.target) || at?.isContentEditable ||
        this.doc.querySelector('dialog[open]:not([data-card-reply])') || this.host.closest('[inert]')) return null;
    if (!pageItself(at, this.doc) && !this.host.contains(at) && !this.ownsControls(at)) return null;
    const dossier = at?.closest('.stack-frame-head, .stack-toggle, .stack-tools, .dossier-cover')?.closest('.reply-stack');
    const entry = dossier && !dossier.closest('[inert]') && dossier.getClientRects().length
      ? dossier.querySelector(':scope > [data-id]')
      : visibleFeedSelection(this.doc, this.host, shownSelected)?.entry;
    if (!entry) return null;
    const foldLine = entry.matches('.message-fold') ? entry.querySelector('.fold-line') : null;
    const trigger = this.moreFor(entry);
    const card = cardIn(entry);
    const head = entry.closest('.reply-stack')?.querySelector('.stack-head');
    const anchor = trigger ?? [foldLine, head, card.querySelector(':scope > .message-author')]
      .find(candidate => candidate?.getClientRects().length);
    if (!anchor?.isConnected || !anchor.getClientRects().length) return null;
    const focusTarget = pageItself(at, this.doc) ? trigger ?? (anchor === foldLine ? foldLine : card) : at;
    return { id: entry.dataset.id, anchor, trigger, focusTarget };
  }
  // Moves the keyboard's place, coarsely, to what a click or tap fell in: the
  // dossier's chevron, or the message (a head's row is its head, which stands
  // for the dossier once it shows as one row), focused as the keys focus it
  // (key), without scrolling, so the next
  // arrow, Return or shortcut acts from there. Writing keeps the focus, with
  // a composer's own controls and panels, a menu and a dialog, as the page's
  // keys leave them alone (pane-keys.mjs, writing): whether the press fell
  // there or the focus is there (a press on the bar takes no focus). One that
  // ends a drag selecting words leaves it, so the words stay selected.
  claim(target, selectDossier = true) {
    const at = target?.nodeType === 1 ? target : target?.parentElement, focused = this.doc.activeElement;
    if (!at || at.closest('.message-changes-toggle, .message-edit-history-button, .message-edit-in-card, .dossier-end-status, .waiting-silence, .stack-star, button.ask-choice-close, button.ask-choice-reopen, .message-emoji, .message-card-reply, [data-card-tool]') ||
        writing(at) || writing(focused) || focused?.isContentEditable || this.doc.getSelection?.()?.isCollapsed === false) return;
    const title = selectDossier ? dossierTab(this.host, at) : null;
    const header = title ?? at.closest('.stack-toggle');
    const entry = header ? null : this.entryOf(at);
    const stop = header ?? (entry && (cardIn(entry).hidden ? entry.querySelector('.fold-line') : cardIn(entry)));
    if (stop && stop === focused) {
      // Moving back over a keyboard-selected bubble also ends keyboard input.
      if (!selectDossier && stop.dataset?.chatBubble) this.host.toggleAttribute('data-dossier-pointer', true);
      return;
    }
    if (!stop || !stop.getClientRects().length) return;
    // A hover can move focus while the browser still considers it keyboard focus.
    if (!selectDossier) this.host.toggleAttribute('data-dossier-pointer', true);
    if (title) stop.tabIndex = -1;
    stop.focus({ preventScroll: true });
    if (header) this.light(null);
  }
  // The pointer moved onto a message or a dossier's header: the keys act there
  // next, as after a click (claim), without scrolling. Only a pointer that
  // really moved, with no button held (a drag selecting words), comes here.
  // Writing keeps the focus (claim), and so do an open menu, the Reader or any
  // other dialog, so typing and their keys never go elsewhere.
  hover(event) {
    if (event.buttons || open || this.host.closest('[inert]') || this.doc.querySelector('dialog[open]:not([data-card-reply])')) return;
    this.claim(event.target, false);
  }
  // this.touch records the last physical press for click routing and
  // WebKit's first-move guard. The active tool mode can change without one.
  get touchTools() {
    return this.doc.documentElement?.getAttribute?.('data-touch-card-tools') != null;
  }
  // Hover and focus can light a card before its first click. Only a
  // completed press on its own words counts toward opening the Reader.
  pressOwnBubble(entry, words = true) {
    if (words && this.pressedBubble === entry && this.lit === entry) {
      this.light(null);
      return true;
    }
    this.pressedBubble = entry;
    this.light(entry);
    return false;
  }
  light(entry, intent = true) {
    if (preparedDossierOf(entry)) entry = null;
    if (entry !== this.pressedBubble) this.pressedBubble = null;
    // With no lit card there is nothing to place. In particular a late wakes
    // notice can resize the page during WebKit's first rail layout in Agents.
    if (entry && !this.lit) {
      this.sizes.observe(this.doc.body);
      this.sizes.observe(this.host);
      this.sizes.observe(this.buttons.more);
    } else if (!entry && this.lit) this.sizes.disconnect();
    if (this.lit && this.lit !== entry) {
      this.lit.classList.remove('lit'); cardIn(this.lit).classList.remove('lit');
      // "Link copied" was said of the message the light leaves.
      unsay(this.buttons.more);
      this.pinDrop?.cancel();
      if (open?.anchor === this.buttons.pin) open.close(false);
    }
    this.lit = entry;
    this.echoPath = null;
    this.passages.follow(entry);
    if (!entry) { this.bar.hidden = true; return; }
    this.host.dataset.lastMessage = entry.dataset.id;
    entry.classList.add('lit'); cardIn(entry).classList.add('lit');
    this.paintBar(intent);
  }
  expandPreview(card, item, intent) {
    if (intent && card.dataset.endRead && item.preview && !card.hidden) this.expand(card, item, true);
    else if (item.preview && !card.hidden) this.expand(card, item);
  }
  paintBar(intent = false) {
    if (preparedDossierOf(this.lit)) { this.light(null); return; }
    const item = this.lit && this.item(this.lit.dataset.id);
    const barless = !item || this.barless();
    const notice = this.lit?.parentElement?.dataset?.noticeCard !== undefined;
    if (barless || notice) {
      // A notice still has inline tools and a preview, even though its
      // corner group replaces the floating bar.
      if (!barless) {
        const card = cardIn(this.lit);
        this.expandPreview(card, item, intent);
        this.paintCardTools(card, this.cardToolState(card, item));
      }
      if (this.lit && this.doc.activeElement === this.buttons.full) this.claim(this.lit);
      this.bar.hidden = true;
      // A fold from another client can remove the button its menu opened on.
      if (open?.anchor === this.buttons.more || open?.anchor === this.buttons.pin) {
        const focused = open.root.contains(this.doc.activeElement);
        open.close(false);
        if (focused && this.lit) this.claim(this.lit);
      }
      return;
    }
    // Also runs when a selected stack opens: its header alone has no message
    // viewport to measure until the original card becomes visible.
    const card = cardIn(this.lit);
    if (card.dataset.cardEdit !== undefined) {
      this.pressedBubble = null;
      if (card.closest?.('[data-center-dossier]')) paintReplyPill(card, false);
      // The touch toolbar lights the whole card. The open editor already has focus.
      if (open?.anchor === this.buttons.pin) open.close(false);
      if (this.touch) this.light(null);
      else this.bar.hidden = true;
      return;
    }
    this.expandPreview(card, item, intent);
    const tools = this.cardToolState(card, item);
    this.paintCardTools(card, tools);
    if (card.closest?.('[data-center-dossier]')) this.paintReplyActions(card, item);
    const { yes, no, update, full, pin } = this.buttons;
    const bubble = Boolean(card.dataset.chatBubble);
    if (this.buttons.reply) {
      const { thumb, fold } = this.buttons;
      const desktop = bubble && !this.touchTools;
      if (desktop) this.paintThumbAction(thumb, item);
      else thumb.hidden = true;
      fold.hidden = !desktop || !this.foldMessage;
      const reply = bubble && !isDismissOnlyMessage(item, this.viewer) && Boolean(card.querySelector('.message-card-reply'));
      const emoji = bubble && Boolean(card.querySelector('.emoji-add'));
      if (this.buttons.reply.hidden === reply || this.buttons.emoji.hidden === emoji) this.barFit = null;
      this.buttons.reply.hidden = !reply;
      this.buttons.emoji.hidden = !emoji;
    }
    const pins = this.pinChoices?.(item, card) ?? [];
    const canPin = pins.length > 0, picker = pins.length > 1;
    const pinned = pins.some(choice => choice.glyph === 'unpin');
    // A confirmed change may arrive from the Pins strip while the pointer
    // stays still. Never leave an old set of choices on a reused button.
    const pinState = pins.map(choice => choice.key + choice.glyph).join();
    if (open?.anchor === pin && this.pinState !== pinState) open.close(true);
    if ((!canPin && this.doc.activeElement === pin) || (!tools.full && this.doc.activeElement === full))
      this.buttons.more.focus({ preventScroll: true });
    this.pinState = pinState;
    pin.setAttribute('aria-pressed', String(pinned));
    pin.setAttribute('aria-label', pinned ? 'Unpin' : 'Pin to top');
    if (picker) {
      pin.setAttribute('aria-haspopup', 'menu');
      if (open?.anchor !== pin) pin.setAttribute('aria-expanded', 'false');
    } else {
      pin.removeAttribute('aria-haspopup');
      pin.removeAttribute('aria-expanded');
    }
    const choice = this.updateChoice?.(item, card);
    const keepChoice = this.keepChoice && this.host.contains(card) && this.keepChoice(item);
    const keep = Boolean(keepChoice?.head);
    if (keep) {
      this.buttons.keep.setAttribute('aria-label', keepChoice.putAway ? PUT_AWAY : CLOSE_IN_DOCK);
      this.buttons.keep.removeAttribute('title');
    }
    const canUpdate = Boolean(choice);
    if (this.barActions?.update !== canUpdate || this.barActions.full !== tools.full ||
        this.barActions.keep !== keep || this.barActions.pin !== canPin) {
      this.barActions = { update: canUpdate, full: tools.full, keep, pin: canPin };
      this.barFit = null;
    }
    full.hidden = !tools.full || Boolean(this.barFit?.overflow.includes('full'));
    pin.hidden = !canPin || Boolean(this.barFit?.overflow.includes('pin'));
    update.hidden = !canUpdate || Boolean(this.barFit?.overflow.includes('update'));
    this.buttons.keep.hidden = !keep || Boolean(this.barFit?.overflow.includes('keep'));
    if (choice) {
      const state = choice.state();
      const inside = card.closest('.message-window');
      const windowState = inside && choice.windowState?.(state);
      if (this.updateUntil !== windowState?.until) {
        const view = this.doc.defaultView;
        if (this.updateTimer !== undefined) view.clearTimeout(this.updateTimer);
        this.updateUntil = windowState?.until;
        if (this.updateUntil) this.updateTimer = view.setTimeout(() => this.paintBar(), this.updateUntil - Date.now() + 1);
      }
      if (windowState?.waiting) {
        if (!update.firstElementChild?.classList.contains('item-waiting') || update.getAttribute('aria-label') !== windowState.label) {
          const dots = waitingDots(this.doc, windowState.label);
          dots.setAttribute('aria-hidden', 'true');
          update.replaceChildren(dots);
        }
      } else showGlyph(update, choice.glyph, this.doc);
      update.setAttribute('aria-label', windowState?.label ?? choice.label);
      update.setAttribute('aria-disabled', String(state.pending || state.busy || Boolean(windowState?.until)));
    }
    const answerable = mayAnswer(item, this.viewer, this.kind), mine = answerOf(item, this.viewer);
    yes.hidden = no.hidden = !answerable;
    yes.setAttribute('aria-pressed', String(mine === 'yes')); no.setAttribute('aria-pressed', String(mine === 'no'));
    this.bar.hidden = false;
    this.place();
  }
  // The bar belongs to unfolded cards in a dossier. The selected row keeps
  // its light and keyboard actions. Only new shows messages outside the folder.
  barless(entry = this.lit) {
    const card = entry && cardIn(entry), section = card?.closest('.reply-stack');
    if (card?.classList.contains('dm-bubble')) return true;
    if (card?.closest('.message-window') && card.dataset.folded === 'true') return true;
    if (!section || card.closest('.only-new')) return false;
    if (section.dataset.single === 'false' && (card.hidden || card.dataset.folded === 'true' || card.dataset.earlier === 'true')) return true;
    return card.classList.contains('stack-head-card') && section.dataset.headOpen === 'false';
  }
  // A floating window owns its toolbar while its lit card is visible. The
  // toolbar follows that card, or sits above the window for the first card.
  // In the feed the toolbar follows the card's top end corner. Where that
  // would cover the reply arrow beside its time or a folded row's 👍, the
  // bar sits above that line, or else below it.
  // In a reply stack it stays below the tab's bottom edge while the tab is in
  // the window, so it never crosses where the tab meets the stack; once the tab
  // has gone above the window it scrolls away with the card as any bar does.
  // Where the tab leaves no room above the reply arrow, it sits under the card
  // rather than over its words and answers. A lit message no longer on show
  // (gone from the page, or folded away in its stack) has no box to sit
  // over: its light goes, so no bar is left over the stack's fold line.
  place() {
    this.echoPath = null;
    if (preparedDossierOf(this.lit)) { this.light(null); return; }
    if (this.lit && !this.lit.getClientRects().length) { this.light(null); return; }
    if (this.bar.hidden || !this.lit) return;
    const body = this.lit.closest('.message-window-body');
    const clip = body?.getBoundingClientRect();
    const card = cardIn(this.lit), bubble = card.dataset.chatBubble;
    const box = (bubble ? card.querySelector(':scope > .chat-surface') ?? card : this.lit).getBoundingClientRect();
    if (clip && (box.bottom <= clip.top || box.top >= clip.bottom)) { this.light(null); return; }
    this.bar.toggleAttribute('data-window-controls', Boolean(body));
    const feedTop = body ? 0 : this.feedTop();
    this.bar.style.visibility = feedTop && box.bottom <= feedTop ? 'hidden' : '';
    if (this.bar.style.visibility) return;
    const view = this.doc.documentElement.clientWidth;
    const window = body?.closest('.message-window');
    const panel = window?.getBoundingClientRect();
    const limit = Math.min(view - 2 * BAR_MARGIN, panel ? panel.width - 2 * WINDOW_BAR_INSET : bubble ? view : box.width);
    const width = this.fitBar(view, limit), height = this.bar.offsetHeight;
    // The link's words are generated content. Protect its whole button,
    // including the link on the next reply if we move below this one.
    const echo = this.lit.previousElementSibling;
    const hasEcho = echo?.classList.contains('reply-echo');
    const clearEcho = (left, top, floor) => {
      if (!hasEcho) return top;
      const rect = echo.getBoundingClientRect();
      const hits = (r, y) => r?.width && r.right > left && r.left < left + width &&
        r.bottom > y && r.top < y + height;
      const byline = y => Array.from(card.querySelectorAll(':scope > .message-author > *, :scope > .message-header-fold-glyph'))
        .some(child => hits(child.getBoundingClientRect(), y));
      if (!rect.width || !hits(rect, top) && !byline(top)) return top;
      // A full-width card can have Pop out or reactions up to its edge.
      // A Chat row spans the feed, but the opposite bubble can leave room.
      const above = rect.top - height;
      const prev = echo.previousElementSibling;
      const busy = prev?.dataset.chatBubble
        ? Array.from(prev.children).some(child => hits(child.getBoundingClientRect(), above))
        : hits(prev?.getBoundingClientRect(), above);
      if (above >= floor && !busy) {
        // WebKit reports integer pointer coordinates at fractional edges.
        this.echoPath = { echo, top: Math.floor(rect.top) - 1, bottom: Math.ceil(box.top),
          left: Math.min(box.left, left), right: Math.max(box.right, left + width) };
        return above;
      }
      // In Cards the byline may have a free corner above the first line.
      const corner = Math.max(floor, box.top);
      const preview = !bubble && card.querySelector(':scope > .message-preview');
      if (preview && corner + height <= preview.getBoundingClientRect().top && !byline(corner)) return corner;
      return Math.max(floor, rect.bottom, box.bottom - 4);
    };
    const placeReplyBar = (left, top) => {
      const style = (bubble ? card : this.lit).style;
      const space = bubble ? '--chat-bar-space' : '--reply-bar-space';
      if (top >= box.bottom - 4 && (hasEcho || this.lit.nextElementSibling?.classList.contains('reply-echo'))) {
        style.setProperty(space, (height + 8) + 'px');
      } else style?.removeProperty?.(space);
      this.bar.style.left = left + 'px';
      this.bar.style.top = top + 'px';
    };
    if (bubble && !panel) {
      const own = bubble === 'own';
      if (this.touchTools || (own && this.pressedBubble === this.lit)) {
        // Grow only the track below the tapped words. Clamping the bar to
        // the bottom of the screen would put it back over a long message.
        card.style.setProperty('--chat-bar-space', (height + 8) + 'px');
        const left = own ? box.right - width : box.left;
        this.bar.style.left = Math.max(BAR_MARGIN, Math.min(left, view - width - BAR_MARGIN)) + 'px';
        this.bar.style.top = (box.bottom + 4) + 'px';
        return;
      }
      // Keep four pixels of overlap in the bubble padding for the pointer.
      // If the pinned header blocks the top edge, meet the bottom edge
      // instead. Clamping inside the bubble would put buttons over words.
      const left = Math.max(BAR_MARGIN, Math.min(box.right - width, view - width - BAR_MARGIN));
      const above = box.top - height + 4;
      // A tall reply can span the viewport. Keep its tools in reach.
      const below = Math.min(box.bottom - 4, this.doc.documentElement.clientHeight - height - 4);
      placeReplyBar(left, above >= feedTop + 4 ? clearEcho(left, above, feedTop + 4) : below);
      return;
    }
    if (panel) {
      const above = panel.top - height >= 4 && body.querySelector('.message-card, .dossier-cover') === card;
      let top = panel.top - height;
      if (!above) {
        const row = window.querySelector('.message-window-header:not([hidden])');
        const header = row?.closest('.cover-header') ?? row;
        const floor = Math.max(clip.top, header?.getBoundingClientRect().bottom ?? clip.top) + 4;
        top = Math.max(floor, Math.min(box.top - height / 2, clip.bottom - height));
      }
      const right = panel.right - (above ? 0 : WINDOW_BAR_INSET);
      const left = Math.max(BAR_MARGIN, Math.min(right, view - BAR_MARGIN) - width);
      this.bar.style.left = `${left}px`;
      this.bar.style.top = `${top}px`;
      return;
    }
    // A bar taking more than half its card (on a phone, four buttons a finger wide) sits flush with the card's end,
    // so it reaches over as little of the card as it can: clear of the star after who wrote it (item 473).
    const inset = width > box.width / 2 ? 0 : 12;
    const left = Math.max(BAR_MARGIN, Math.min(box.right - width - inset, view - width - BAR_MARGIN));
    const tab = this.lit.closest('.reply-stack')?.querySelector(':scope > [data-id] .stack-head, :scope > .stack-rename')?.getBoundingClientRect();
    const dockTop = feedTop + 4;
    const floor = Math.max(4, tab?.height ? tab.bottom + 2 : 4);
    let top = Math.min(Math.max(dockTop, box.top - height / 2), box.bottom - height);
    if (floor > 4) top = Math.max(floor, top);
    if (feedTop) top = Math.max(dockTop, top);
    if (clip) top = Math.max(clip.top, top);
    const topEdge = Math.max(dockTop, floor, clip?.top ?? 4);
    const avoid = (kept, allowBelow = true) => {
      const mark = kept?.getBoundingClientRect();
      if (mark?.width && mark.right > left && mark.left < left + width && mark.bottom > top && mark.top < top + height) {
        const above = mark.top - height - 2;
        if (above >= topEdge) top = above;
        else if (allowBelow) {
          // A tall excerpt may end less than one toolbar from the screen edge.
          const below = floor > 4 ? box.bottom + 2 : mark.bottom + 2;
          top = Math.max(topEdge, Math.min(below, this.doc.documentElement.clientHeight - height - 4));
        }
      }
    };
    for (const kept of [card.querySelector(':scope > .message-author .replied-mark'), card.querySelector(':scope > .message-folded > .folded-thumb')]) {
      avoid(kept);
    }
    avoid(this.bylineTools(this.lit));
    // A wide toolbar can reach the header's center on a phone. Keep that
    // cue clear when the toolbar can still fit above it in the viewport.
    avoid(card.querySelector(':scope > .message-header-fold-glyph'), false);
    placeReplyBar(left, clearEcho(left, top, topEdge));
  }
  // Only remeasure when the available width or the painted controls changed.
  fitBar(view, limit = view - 2 * BAR_MARGIN) {
    const measure = () => this.bar.getBoundingClientRect()?.width ?? this.bar.offsetWidth;
    let width = measure();
    if (!this.barActions || this.barFit && this.barFit.view === view && this.barFit.limit === limit &&
        this.barFit.width === width) return width;
    const active = this.doc.activeElement;
    const offered = BAR_OPTIONAL_ACTIONS.filter(name => this.barActions[name]);
    const overflow = [];
    for (const name of offered) this.buttons[name].hidden = false;
    width = measure();
    for (const name of offered) {
      if ((view >= BAR_COMPACT_WIDTH || name === 'full' || name === 'pin') && width <= limit) break;
      this.buttons[name].hidden = true;
      overflow.push(name);
      width = measure();
    }
    this.barFit = { view, limit, width, overflow };
    if (overflow.includes('pin') && open?.anchor === this.buttons.pin) {
      open.close(false);
      this.buttons.more.focus({ preventScroll: true });
    }
    if (overflow.some(name => this.buttons[name] === active))
      this.buttons.more.focus({ preventScroll: true });
    return width;
  }
  item(id) { return this.messages().get(id); }
  cardEntries() {
    return [...entries(this.host), ...(this.cardLayer?.querySelectorAll('[data-floating-entry]:not(.fold-ghost)') ?? [])];
  }
  // A repaint: each loaded card's reaction line, and the bar as it now stands.
  paint(affected = this.cardEntries(), { openingFeed = false } = {}) {
    const cards = [];
    // Build the combined map once, only if a card needs it in this pass.
    let messages;
    for (const entry of affected) {
      if (entry.dataset.windowReference) continue;
      const item = (messages ??= this.messages()).get(entry.dataset.id);
      if (!item) continue;
      const card = cardIn(entry);
      this.paintCardReactions(card, item);
      cards.push([card, item]);
    }
    // Opening cards have no previous geometry. Read their clips from
    // native layout, still in time for the first paint.
    if (openingFeed && !this.lit) { this.refreshTools(); return; }
    // Read clipping for every card before writes to the tool rows change layout.
    const tools = cards.map(([card, item]) => [card, this.cardToolState(card, item)]);
    for (const [card, state] of tools) this.paintCardTools(card, state);
    if (this.lit && !this.lit.isConnected) this.light(null);
    else if (this.lit) this.paintBar();
  }
  paintCardReactions(card, item) {
    paintReactions(card, item, this.viewer, this.kind, this.doc, this.pending?.(item.id) ?? null, { nameOf: this.nameOf });
    const unframed = card.closest('.reply-stack[data-unframed=true]');
    const byline = unframed?.querySelector(':scope > .stack-tools');
    if (byline) {
      let thumb = byline.querySelector('[data-tool=thumb]');
      if (mayThumb(item, this.viewer)) {
        if (!thumb) {
          thumb = this.doc.createElement('button');
          thumb.type = 'button';
          thumb.className = 'stack-tool';
          thumb.dataset.tool = 'thumb';
          thumb.onclick = () => this.act('thumb', this.entryOf(card));
          byline.prepend(thumb);
        }
        this.paintThumbAction(thumb, item);
      } else thumb?.remove();
    }
    if (this.emoji) paintMessageEmoji(card, item, this.viewer, this.emoji);
    if (card.classList.contains('dm-bubble')) return;
    const feedPill = this.host.contains(card) && !unframed && !item.withheld && !item.removal && !item.withdrawal;
    let line = card.querySelector(':scope > .message-reactions');
    if (!line && feedPill) {
      line = this.doc.createElement('span');
      line.className = 'message-reactions';
      card.insertBefore(line, card.querySelector(':scope > .note-corner'));
    }
    if (!line) return;
    const footer = new CardFooter(line);
    const author = this.nameOf?.(item.author_id) ?? item.author_id;
    if (isDismissOnlyMessage(item, this.viewer)) return footer.paintArrow(this.doc, author, false);
    if (!feedPill) return footer.paintArrow(this.doc, author, mayReact(item, this.viewer));
    footer.paintPill(this.doc, author);
    this.paintReplyActions(card, item);
  }
  paintReplyActions(card, item) {
    const dossier = card.closest('[data-center-dossier]');
    const final = dossier && (dossier.dataset.fullLatest || dossier.dataset.dossier);
    const editable = Boolean(dossier && this.editChoice?.(item, card));
    const action = editable && item.id === final ? 'beside' : editable;
    const press = this.pillPress;
    if (action !== 'beside' && press?.pill.dataset.cardTool === 'edit' && card.contains(press.pill)) {
      press.repaint = card;
      return;
    }
    paintReplyPill(card, action);
  }
  paintThumbAction(button, item) {
    button.hidden = !mayThumb(item, this.viewer);
    const count = currentThumbs(item).length, ownThumb = thumbed(item, this.viewer);
    const label = count ? `👍 ${count}` : '👍';
    if (button.textContent !== label) {
      if (button.dataset.tool === 'thumb') {
        const mark = ungivenThumb(this.doc);
        if (count) mark.append(' ' + count);
        button.replaceChildren(mark);
      } else button.textContent = label;
    }
    button.setAttribute('aria-pressed', String(ownThumb));
    const pending = this.pending?.(item.id) ?? null;
    button.disabled = pending !== null;
    const action = ownThumb ? 'Remove thumbs up' : 'Thumbs up';
    button.setAttribute('aria-label', count ? `${action}, ${count} total` : action);
    paintThumbPending(button, pending);
    button.removeAttribute('title');
  }
  cardToolState(card, item, measureHeight = false) {
    if (card.classList.contains('dm-bubble')) return { full:false, pop:false };
    const waiting = card.dataset.endRead && card.dataset.endRead !== 'failed';
    const full = !waiting && !card.hidden && !item.withheld && !item.removal && !item.withdrawal && this.clipped(card, item);
    const dossier = card.dataset.dossierEnd && card.closest?.('.reply-stack');
    const final = dossier && (dossier.dataset.fullLatest || dossier.dataset.dossier);
    let tallEnd = false;
    if (final && final === item.id && this.host.contains(card)) {
      if (measureHeight) {
        const view = this.doc.defaultView;
        tallEnd = card.getBoundingClientRect().height > (view.visualViewport?.height ?? view.innerHeight);
      } else {
        // The bar can paint immediately after a jump changes the card.
        // Keep the last measurement until the batched layout read.
        tallEnd = card.hasAttribute('data-tall-dossier-end');
        const entry = this.entryOf(card);
        if (entry) this.refreshTools(entry);
      }
    }
    return { full, pop: this.canPopOut?.(item) === true, tallEnd };
  }
  paintCardTools(card, { full, pop, tallEnd = false }) {
    card.toggleAttribute('data-tall-dossier-end', tallEnd);
    if (tallEnd) this.tallEnds?.add(card);
    else {
      this.tallEnds?.delete(card);
      card.removeAttribute('data-footer-near-byline');
    }
    this.refreshReadingFade?.(card);
    let line = card.querySelector(':scope > .message-reactions');
    let tools = line?.querySelector(':scope > .message-card-tools');
    const active = this.doc.activeElement;
    if (!full && !pop) {
      if (tools?.contains(active)) card.focus({ preventScroll: true });
      tools?.remove();
      if (line?.children.length === 0) line.remove();
      return;
    }
    if (!line) {
      line = this.doc.createElement('span');
      line.className = 'message-reactions';
      card.insertBefore(line, card.querySelector(':scope > .note-corner'));
    }
    if (!tools) {
      const button = (act, label) => {
        const control = this.doc.createElement('button');
        control.type = 'button';
        control.dataset.cardTool = act;
        control.setAttribute('aria-label', label);
        return control;
      };
      const show = button('full', 'Show all');
      show.append(glyph('full', this.doc, 14), 'Show all');
      const open = button('pop', 'Pop out message');
      open.className = 'message-pop-out';
      open.textContent = '⧉';
      tools = this.doc.createElement('span');
      tools.className = 'message-card-tools';
      tools.append(show, open);
      const reply = line.querySelector(':scope > .message-card-reply');
      line.insertBefore(tools, reply);
    }
    const [show, open] = tools.children;
    if (show.hidden === full) show.hidden = !full;
    if (open.hidden === pop) open.hidden = !pop;
    if ((active === show && !full) || (active === open && !pop)) card.focus({ preventScroll: true });
  }
  // A local reaction changes this message's card and the corresponding bar.
  paintMessage(id, entry) {
    const item = this.item(id);
    if (item && entry?.dataset.id === id) {
      const card = cardIn(entry);
      this.paintCardReactions(card, item);
      this.paintCardTools(card, this.cardToolState(card, item));
    }
    this.paintWindowReaction?.(id);
    if (this.lit?.dataset.id === id) this.paintBar();
  }
  act(name, entry = this.lit) {
    if (preparedDossierOf(entry)) return;
    const item = entry && this.item(entry.dataset.id);
    if (!item) {
      // During a post-send refresh only the connected center's own opening
      // can already have a docked editor. Never edit from a cached descriptor.
      const id = entry?.dataset.id;
      if ((name === 'reply' || name === 'edit-pill') && id && entry.isConnected &&
          entry.closest('[data-center-dossier]')?.dataset.dossier === id)
        return this.inlineReply(id, cardIn(entry));
      return;
    }
    const card = cardIn(entry);
    if ((name === 'reply' || name === 'edit-pill') && isDismissOnlyMessage(item, this.viewer)) return;
    if (name === 'keep') {
      const keep = this.host.contains(card) && this.keepChoice?.(item);
      if (keep?.head) return keep.act();
      return;
    }
    if (name === 'pin') {
      const choices = this.pinChoices?.(item, card);
      if (!choices?.length || this.barless(entry)) { this.paintBar(); return; }
      this.acted(item.id);
      // Animate the choice, never a repaint of the shared bar or the
      // opening of a picker that may also offer Unpin.
      const choose = choice => {
        this.pinDrop?.cancel();
        if (choice.glyph === 'pin' && this.lit === entry &&
            !this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          this.pinDrop = this.buttons.pin.querySelector('svg')?.animate?.([
            { transform: 'translateY(0)' }, { transform: 'translateY(3px)', offset: 0.4 },
            { transform: 'translateY(-1px)', offset: 0.75 }, { transform: 'translateY(0)' },
          ], { duration: 200, easing: 'ease-out' });
        }
        return choice.act();
      };
      if (choices.length === 1) return choose(choices[0]);
      const items = choices.map(choice => ({ ...choice, act: () => choose(choice) }));
      return openMessageMenu({ anchor: this.buttons.pin, label: 'Pin to top', items,
        sheet: true, fit: true, doc: this.doc, win: this.doc.defaultView });
    }
    if (name === 'edit' || name === 'edit-pill') {
      const choice = this.editChoice?.(item, card);
      if (!choice && name === 'edit') { this.paintBar(); return; }
      this.acted(item.id);
      return choice ? choice.act() : this.inlineReply(item.id, card);
    }
    if (name === 'update') {
      const choice = this.updateChoice?.(item, card);
      if (!choice || this.barless(entry)) return;
      const state = choice.state();
      const windowState = card.closest('.message-window') && choice.windowState?.(state);
      if (state.pending || state.busy || windowState?.until) return;
      this.acted(item.id);
      const sent = choice.act();
      this.paintBar();
      return sent.finally(() => { if (this.lit === entry) this.paintBar(); });
    }
    this.acted(item.id);
    // A finger can press Fold on a bar that the mouse just revealed.
    if (name === 'fold' && card.dataset.chatBubble && !this.buttons.fold.hidden) return this.foldMessage?.(item);
    if (name === 'reply') return this.inlineReply(item.id, card);
    if (name === 'emoji') return card.querySelector('.emoji-add')?.openPicker?.(this.buttons.emoji);
    if (name === 'pop' && !this.doc.documentElement?.hasAttribute('data-touch-card-tools') && this.canPopOut?.(item)) {
      this.popOut?.(item.id);
      this.light(null);
      return;
    }
    if (name === 'more') return this.more(item, this.buttons.more);
    if (name === 'full') return Promise.resolve(this.showFull(card, item)).then(() => {
      this.paintCardTools(card, this.cardToolState(card, item));
      if (this.lit === entry) this.paintBar();
    });
    if ((name === 'thumb' || name === 'thumb-again') && mayThumb(item, this.viewer)) {
      const on = name === 'thumb-again' || !thumbed(item, this.viewer);
      const visible = drawnRevision(card.querySelector(':scope > .message-preview'));
      // An offered update or a held selection can keep the previous words on screen.
      if (on && visible !== undefined && visible !== revisionOf(item)) return;
      return this.thumb(item, on);
    }
    if ((name === 'yes' || name === 'no') && mayAnswer(item, this.viewer, this.kind) && name in ANSWER_WORDS) {
      // An edit can reach the cache before the card can redraw its words.
      const revision = drawnRevision(card.querySelector(':scope > .message-preview'));
      if (revision !== undefined) return this.answer({ ...item, revision }, name);
    }
  }
  // Return consumes only the visible promise, before native activation or a
  // dossier handler. With no outline use the existing current-page pencil.
  returnKey(event) {
    if (open || event.target.matches?.('[data-agent-day-reply], .card-star[aria-disabled=true], .stack-star[aria-disabled=true]') ||
        event.target.closest?.('.message-emoji, .emoji-picker, .message-card-reply, [data-card-tool], .notice-actions')) return false;
    // Engines can turn :focus-visible on as Enter begins. A pointer-opened
    // drawer's stale focus had no ring before that key; it cannot acquire
    // ownership from the very Return being resolved. Tab/arrows still do.
    const intent = returnIntent(event, this.doc, this.returnHost(event.target), shownSelected, pressOf(this.doc).keyboard !== false);
    if (!intent) return false;
    event.preventDefault(); event.stopPropagation();
    const entry = intent.entry, item = entry && this.item(entry.dataset.id);
    if (!entry) this.write();
    // Its title-bar Reply owns a compact dossier's target (907: newest loaded
    // message). Activate that existing owner rather than infer a new target.
    else if (intent.dossier) intent.dossier.querySelector('.stack-tools [data-tool="reply"]')?.click();
    else if (item && !isDismissOnlyMessage(item, this.viewer)) {
      this.acted(item.id);
      const card = cardIn(entry), chosen = this.passages.chosen(entry);
      if (chosen) this.quote(item.id, card, chosen);
      else {
        const edit = this.editChoice?.(item, card);
        if (edit) edit.act();
        else this.inlineReply(item.id, card);
      }
    }
    return true;
  }
  // ↑ ↓ move the light. Plain Return is resolved on capture above; other
  // reading keys retain their current navigation and arrival ownership.
  key(event) {
    if (this.copies(event)) return;
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || (event.altKey && event.key !== 'Tab')) return;
    if (event.key === 'Tab') return this.tab(event);
    const at = this.doc.activeElement;
    if (writing(at) || at?.closest?.('input, textarea, select, [contenteditable]') ||
        event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    // Nor under a drawer or sheet open over the page, which makes the page inert.
    if (this.doc.querySelector('dialog[open]:not([data-card-reply])') || this.host.closest('[inert]')) return;
    if (event.key?.toLowerCase() === 'r' && !event.shiftKey && !event.repeat && this.host.contains(at)) {
      const entry = this.entryOf(at), card = entry && cardIn(entry);
      if (card?.contains(at) && !this.barless(entry) && replyPill(card)) {
        event.preventDefault(); event.stopPropagation();
        this.light(entry); this.act('reply', entry);
        return;
      }
    }
    // These keys scroll the feed through the browser's own default action.
    // A control's Space/Home/End belongs to that control, not to navigation.
    if (['PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
      const entry = this.host.contains(at) && this.entryOf(at);
      if (event.isTrusted && !event.shiftKey && this.doc.getSelection?.()?.isCollapsed !== false &&
          (pageItself(at, this.doc) || entry && (at === cardIn(entry) || at.classList?.contains('fold-line')))) {
        // Space on a native button activates it; its successful open owns the
        // release. A scroll key at the end of every scrolling box goes nowhere.
        if (event.key === ' ' && at?.matches?.('button, input, select, summary')) return;
        const up = event.key === 'PageUp' || event.key === 'Home', view = this.doc.defaultView;
        for (let box = at; box; box = box.parentElement) {
          if (box === this.doc.scrollingElement || box === this.doc.body || box === this.doc.documentElement) continue;
          const style = view.getComputedStyle(box);
          if (!/^(auto|scroll|overlay)$/.test(style.overflowY) || box.clientHeight <= 0) continue;
          if (up ? box.scrollTop > 0 : box.scrollTop < box.scrollHeight - box.clientHeight) { this.navigate(); return; }
        }
        const page = this.doc.scrollingElement;
        if (page && page.clientHeight > 0 && (up ? page.scrollTop > 0 : page.scrollTop < page.scrollHeight - page.clientHeight)) this.navigate();
      }
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    if (at?.matches?.(EDITABLE) || at?.closest?.('.rail')) return;
    // On the bar ↑ and ↓ go on from its message. Captured Return resolves
    // visible control ownership separately.
    const onBar = this.bar.contains(at) && this.lit?.isConnected;
    const inList = at && this.host.contains(at), onPage = pageItself(at, this.doc) || inList || onBar;
    const entry = inList && this.entryOf(at);
    if (!onPage) return;
    // Keep the selection guard from before focus can collapse it.
    const reading = !event.shiftKey && this.doc.getSelection?.()?.isCollapsed !== false;
    const entries = this.entries();
    if (!entries.length) return;
    // Start from the focused dossier's chevron or its opening message.
    const dossier = focusedDossier(this.host, at);
    const handle = dossier?.querySelector(':scope > .stack-toggle') ?? dossier?.querySelector(':scope > [data-id]');
    const selected = dossier ? stopAt(this.host, handle, entries)
      : this.lit ?? entries.find(entry => entry.dataset.id === this.host.dataset.lastMessage);
    const index = entries.indexOf(selected);
    const inView = entries.find(entry => entry.getBoundingClientRect().bottom > 0);
    // Focus on the list's own control between the stops (More messages, a
    // stack's line) is where the keys are: ↑ the stop drawn just above it, ↓
    // the one just below.
    const between = inList && at !== this.host && !entry && !at.closest('.stack-toggle');
    const fromGap = dossier ? !selected : between;
    const after = stop => Boolean(at.compareDocumentPosition(stop) & at.DOCUMENT_POSITION_FOLLOWING);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = fromGap ? (step > 0 ? entries.find(after) : entries.findLast(stop => !after(stop)))
      : index < 0 ? inView ?? entries[0] : entries[index + step];
    if (!next) {
      // Past the last message (or above the first, with no buttons over the
      // feed), the keys go on to what lies that way in the page's column: More
      // messages, the People row, the Notebook and the reply (arrow-reach.mjs).
      const from = fromGap || !selected ? at : cardIn(selected).hidden ? selected.querySelector('.fold-line') : cardIn(selected);
      const within = this.host.closest('#main') ?? null;
      // reach can approach a control by scrolling, or try to focus it. Confirm
      // the actual movement too: a refused focus is not a reading destination.
      const moved = readingMovement(this.doc, within, at);
      if (from && reach(from, step > 0 ? 'down' : 'up', { within, doc: this.doc })) {
        event.preventDefault();
        if (reading && moved()) this.navigate();
      }
      return;
    }
    event.preventDefault();
    // A dossier's header shows no message toolbar (focusin also clears the
    // light when focus lands on the chevron).
    this.light(next.matches('.stack-toggle') ? null : next);
    const target = cardIn(next).hidden ? next.querySelector('.fold-line') : cardIn(next);
    target?.focus({ preventScroll: true });
    if (reading && target && target !== at && this.doc.activeElement === target) this.navigate();
    revealSelection(shownSelected(next));
    this.place();
  }
  // Native selected Copy only for this feature's drawing. Reuse exactly what
  // Return quotes at the selected endpoints, even when no passage is lit.
  copySelection(event) {
    if (event.defaultPrevented || this.doc.querySelector('dialog[open]:not([data-card-reply])') || this.host.closest('[inert]') ||
        writing(this.doc.activeElement) || this.doc.activeElement?.isContentEditable) return;
    const selection = this.doc.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0), start = range.startContainer;
    const entry = this.entryOf(start.nodeType === 1 ? start : start.parentElement);
    const words = entry && cardIn(entry)?.querySelector(':scope > .message-preview');
    if (!words) return;
    const named = selectsSourceLabel(words, range);
    if (!named && !hasTextDisplayRules(words)) return;
    const selected = this.passages.selected(entry, { copy: true });
    if (!selected) return;
    if (!copySelectedText(event, selected.text)) noteAt(words, SELECTION_COPY_REFUSED, this.doc);
    else if (named && selected.text) {
      try { event.clipboardData.setData('text/html', selectionHTML(range, words, this.doc, selected.text)); }
      catch { /* Keep the plain source when rich copy is unavailable. */ }
    }
  }
  // ⌘C (Ctrl-C off a Mac) with no words selected copies the lit message's
  // words as written, as the Reader's ⇧⌘C copies the message it shows: the
  // message the pointer or the keys lit last, which Return would answer, or
  // the passage of it lit under the pointer, which Return would quote. Words
  // selected anywhere leave the key to native Copy (copySelection handles this
  // feature's drawing at that event). Writing, a pop-up or no lit message also
  // leave the key alone. Whether it took the key.
  copies(event) {
    if (event.defaultPrevented || event.isComposing || !copyKey(event, this.mac) || !this.lit?.isConnected) return false;
    if (preparedDossierOf(this.lit)) return false;
    if (this.doc.querySelector('dialog[open]:not([data-card-reply])') || this.host.closest('[inert]') || writing(this.doc.activeElement)) return false;
    if (this.doc.getSelection?.()?.isCollapsed === false) return false;
    const item = this.item(this.lit.dataset.id);
    if (!item) return false;
    event.preventDefault();
    // Copy a lit passage in preference to the whole message.
    const words = this.passages.copied(this.lit);
    if (words === null) this.copy(item);
    else if (words) this.copy(item, words);
    return true;
  }
  // Passage lighting follows the same visible promise as captured Return.
  returns(at = this.doc.activeElement) {
    if (open) return false;
    const intent = returnIntent({ key: 'Enter', target: at }, this.doc, this.returnHost(at), shownSelected, pressOf(this.doc).keyboard !== false);
    return Boolean(intent?.entry && intent.entry === this.lit);
  }
  // The bar sits at the end of the page, so the keys reach it from its card:
  // Tab from the lit card goes to the bar's first button, as the card's own ⋯
  // once followed it; Tab from the bar's last goes on from the card, by the
  // browser's own order, and Shift-Tab from its first comes back to the card.
  // Tab from the lit message goes through the 👍 on its folded row
  // (StackFeed.paintFoldedThumb) and the star in its header
  // (StackFeed.paintStar), the bar through ⋯, and the message's inline
  // controls, including the reaction row. Shift-Tab comes back the same way.
  tab(event) {
    if (!this.lit?.isConnected || preparedDossierOf(this.lit)) return;
    const byline = this.bylineTools(this.lit);
    if (!byline && this.bar.style.visibility === 'hidden') return;
    const card = cardIn(this.lit), at = this.doc.activeElement;
    const star = card.querySelector(':scope > .message-author > .card-star, :scope > .message-author > .message-header-tail > .card-star');
    const folded = card.querySelector(':scope > .message-folded > .folded-thumb');
    const order = [folded, star, ...(this.bar.hidden ? [] : Object.values(this.buttons))];
    if (byline) order.splice(2, 0, ...byline.querySelectorAll('button'));
    // Pending thumbs and notice actions cannot take focus while disabled.
    order.splice(0, order.length, ...order.filter(each => each && !each.hidden && !each.disabled && each.getClientRects().length));
    const notice = byline?.classList.contains('notice-actions');
    if (!order.length) return;
    const inline = inlineStops(card);
    const index = order.indexOf(at), position = inline.indexOf(at);
    if (notice && !event.shiftKey && (inline.length ? position === inline.length - 1 : index === order.length - 1)) {
      // The corner group comes after the card in the DOM. Resume native
      // Tab there so it passes the already visited buttons exactly once.
      order.at(-1).focus({ preventScroll: true });
      return;
    }
    if (event.shiftKey && position === 0) { event.preventDefault(); focusStop(order.at(-1)); }
    else if (position >= 0 && inline[position + (event.shiftKey ? -1 : 1)]) {
      event.preventDefault(); focusStop(inline[position + (event.shiftKey ? -1 : 1)]);
    } else if (!event.shiftKey && feedFence(at)) {
      // Resume native Tab order from this message rather than the overlay.
      const last = card.querySelectorAll('a[href],button,[tabindex]');
      const stop = [...last].filter(el => el.tabIndex >= 0 && el.getClientRects().length).at(-1);
      (stop ?? card).focus({ preventScroll: true });
    } else if (!event.shiftKey && at === card) { event.preventDefault(); order[0].focus({ preventScroll: true }); }
    else if (!event.shiftKey && index === order.length - 1 && inline.length) { event.preventDefault(); focusStop(inline[0]); }
    else if (!event.shiftKey && index === order.length - 1) card.focus({ preventScroll: true });
    else if (!event.shiftKey && index >= 0) { event.preventDefault(); order[index + 1].focus({ preventScroll: true }); }
    else if (event.shiftKey && index === 0) { event.preventDefault(); card.focus({ preventScroll: true }); }
    else if (event.shiftKey && index > 0) { event.preventDefault(); order[index - 1].focus({ preventScroll: true }); }
  }
}

// A message's ⋯ menu (docs/links.md, "A message's menu"): a small list of
// what can be done to one message, opened from the ⋯ on its bar or the
// Reader's, or by a right-click on it. Each item is one tap or click and closes the menu. Up and Down move
// between the items, Escape closes it and gives the focus back to what opened
// it, and a press outside it or a scroll that moves a desktop anchor closes it.
// One is open at a time.
let open = null;

export function messageMenuContains(host, target) {
  return Boolean(open?.root.contains(target) && host.contains(open.anchor));
}

export function refreshOpenBringBackLabel(press) {
  open?.refreshBringBackLabel(press);
}

export function dismissMenuIn(host) {
  if (!open?.root.isConnected || open.rail !== host && !host.contains(open.anchor)) return false;
  open.close(true);
  return true;
}

const element = (doc, tag, props = {}) => Object.assign(doc.createElement(tag), props);

// Only an actual opening clears Undo. Toggling a menu closed, rejecting
// an empty menu or repositioning an existing sheet must not clear it.
export function mountMessageMenu(doc, anchor, root) {
  const host = anchor.closest?.('dialog[open]') ?? doc.body;
  host.append(root);
  dismissMenuUndos(doc, host);
}

// Place a surface at the message's menu anchor or point. Use the bottom sheet
// on a narrow window when the caller offers one.
export function placeMessageOverlay(root, box, { anchor = null, at = null, sheet = false, fit = false, win = globalThis } = {}) {
  const atWindow = Boolean(anchor?.closest('#message-windows, [data-window-controls]'));
  root.toggleAttribute('data-window-controls', atWindow);
  if (atWindow) keepWindowOverlayScroll(root, true);
  if (sheet && win.matchMedia?.('(max-width: 760px)').matches) {
    root.classList.add('menu-sheet');
    return;
  }
  const width = root.offsetWidth || 0, height = root.offsetHeight || 0;
  const W = win.innerWidth ?? Infinity, H = win.innerHeight ?? Infinity;
  const x = at ? at.x : box.right - width, below = at ? at.y : box.bottom + 4, above = (at ? at.y : box.top - 4) - height;
  const top = below + height + 8 <= H || above < 8 ? below : above;
  const y = fit ? Math.min(top, H - height - 8) : top;
  Object.assign(root.style, { position: 'fixed', top: `${Math.round(Math.max(8, y))}px`, left: `${Math.round(Math.max(8, Math.min(x, W - width - 8)))}px` });
}

// anchor: a ⋯ button, or the card a right-click landed on; at: where the
// pointer was for a right-click, else the menu sits under the anchor. items:
// [{ label, glyph, act, keys }] in order; glyph, the name of the glyph shown
// before its words (glyphs.mjs, items 602 and 601), which every item names;
// act may answer a promise; keys, the keys that do the same, shown at the
// item's end.
// sheet: on a phone (a narrow window) the menu opens as a sheet from the
// bottom of the window, its items full width, rather than under its button.
export function openMessageMenu({ anchor, at = null, items, label = 'Message', card = false, reader = false, showRename = false, heading = null, sheet = false, fit = false, selectRow = true, requirePress = false, restoreOnOutside = false, focusKey = null, scrollContainer = null, status = null, wrapStatus = false, onBack = null, markExpanded = true, doc = globalThis.document, win = globalThis }) {
  if (open?.anchor === anchor && !at) { open.close(true); return null; }
  if(label==='This message')items=items.map(item=>item.label==='Withdraw question'?{...item,glyph:'waits'}:item);
  const railSelection = sheet && phoneRailSelection(anchor);
  const select = selectRow && railSelection && railSelection.phoneItem(anchor);
  if (select) items = [...items, select];
  const shelvedDossier = label === 'Kept dossier' || label === 'Archived dossier';
  if (shelvedDossier) items = orderShelvedDossierItems(items);
  const countedBringBack = items.find(item => item.bringBackCountCurrent);
  let bringBackWords, bringBackDeferred = false;
  // Every item's glyph is drawn before anything changes on the page: an item that names none, or one nobody draws, opens nothing.
  const glyphs = items.map(item => item.swatches ? null : glyph(item.glyph, doc));
  open?.close(false);
  if (!items.length) return null;
  const root = element(doc, 'div', { className: 'message-menu-list' });
  root.setAttribute('role', 'menu'); root.setAttribute('aria-label', label);
  if (heading) root.append(element(doc, 'div', { className: 'menu-heading', textContent: heading, title: heading }));
  let blockedPress = null;
  let pressedInMenu = !railSelection && !requirePress;
  if (!pressedInMenu) root.addEventListener('pointerdown', () => { pressedInMenu = true; }, true);
  const blockedKeys = new Set();
  const canPress = (button, event) => !button.disabled && button.getAttribute('aria-disabled') !== 'true' &&
    !(event.detail > 0 && (!pressedInMenu || blockedPress === button));
  const bindAction = (button, item) => {
    button.onclick = event => {
      event.stopPropagation();
      if (!canPress(button, event)) return;
      menu.close(true);
      return item.act();
    };
  };
  const makeButton = (item, index) => {
    const button = element(doc, 'button', { type: 'button', textContent: item.label });
    if (item === countedBringBack) {
      button.textContent = '';
      bringBackWords = doc.createTextNode(item.label);
      button.append(bringBackWords);
    }
    if (item.key) button.dataset.menuKey = item.key;
    if (shelvedDossier && item.glyph === 'trash') button.classList.add('palette-danger');
    if (item.dossierView) button.dataset.dossierView = item.dossierView;
    button.disabled = Boolean(item.disabled);
    if (item.awaiting) button.setAttribute('aria-disabled', 'true');
    if (item.tooltip) button.setAttribute('aria-description', item.tooltip);
    button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.submenu) button.setAttribute('aria-haspopup', 'menu');
    if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
    if (item.description || item.description === '') {
      const words = element(doc, 'span', { className: 'menu-description' });
      words.append(element(doc, 'span', { className: 'menu-description-line', textContent: item.label }));
      if (item.description) words.append(element(doc, 'small', { className: 'menu-description-line', textContent: item.description }));
      button.replaceChildren(words);
    }
    // The glyph follows the words in the document and is drawn before them (aim.css), so the row reads as its words.
    button.append(glyphs[index]);
    if (item.keys || item.submenu) {
      const keys = element(doc, 'span', { className: 'menu-keys', textContent: item.submenu ? '▸' : item.keys });
      if (item.submenu) keys.setAttribute('aria-hidden', 'true');
      button.append(keys);
    }
    bindAction(button, item);
    return button;
  };
  const dossier = label === 'This dossier';
  const palette = dossier || label === 'This message' ? renderMessagePalette({ doc, root, items, makeButton, dossier, card, reader,
    glyphFor: item => glyphs[items.indexOf(item)], showRename: showRename || Boolean(anchor.closest?.('.reply-stack[data-unframed=true]')) }) : null;
  const swatches = new Map();
  const buttons = palette?.buttons ?? items.map((item, index) => {
    if (!item.swatches) return makeButton(item, index);
    const row = menuColorSwatches(item.swatches, doc, canPress);
    swatches.set(row.root, row);
    return row.root;
  });
  const focusTarget = button => swatches.has(button) ? swatches.get(button).focusTarget() : button;
  if (!palette) items.forEach((item, index) => {
    if (item.separator && index > 0) {
      const line = element(doc, 'div', { className: 'menu-divider' });
      line.setAttribute('role', 'separator');
      root.append(line);
    }
    root.append(buttons[index]);
  });
  const foot = status === null ? null : element(doc, 'div', { className: 'menu-check', textContent: status });
  if (foot) {
    if (wrapStatus) foot.classList.add('menu-check-wrap');
    foot.setAttribute('role', 'status');
    root.append(foot);
  }
  // A provisional choice can be muted even in a menu without a status line.
  const checking = foot || items.some(item => item.awaiting);
  if (checking) {
    root.addEventListener('pointerdown', event => {
      const button = event.target.closest?.('button');
      blockedPress = button?.getAttribute('aria-disabled') === 'true' ? button : null;
    });
    root.addEventListener('keyup', event => {
      if (!blockedKeys.delete(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
    });
  }
  const requested = focusKey === null ? null : palette?buttons.find(button=>button.dataset.menuKey===focusKey):buttons[items.findIndex(item => item.key === focusKey)];
  const first = requested && !requested.disabled ? focusTarget(requested) : palette?.first ?? buttons
    .filter(button => !button.disabled && button.getAttribute('aria-disabled') !== 'true')
    .map(focusTarget).find(Boolean);
  const keys = event => {
    event.stopPropagation();
    if (reader) {
      const action = readerMessageKey(event, { menu: true });
      if (action) {
        event.preventDefault();
        const choice = buttons.find(button => button.dataset.menuKey === action);
        if (choice && !event.repeat) choice.click();
        return;
      }
    }
    if ((dossier && archiveDossierKey(event)) || ((dossier || card) && fileDossierKey(event))) {
      const key = archiveDossierKey(event) ? ARCHIVE_KEYS : FILE_TO_WIKI_KEYS;
      const choice = buttons.find(button => button.dataset.menuKeys === key);
      if (choice) {
        event.preventDefault();
        if (!event.repeat) choice.click();
      }
      return;
    }
    if (checking && (event.key === ' ' || event.key === 'Enter')) {
      // Native button activation can span confirmation. Keep the key held
      // while muted from activating on repeat or on release.
      const button = event.target?.closest?.('button');
      if (button?.getAttribute('aria-disabled') === 'true') blockedKeys.add(event.key);
      else if (!event.repeat) blockedKeys.delete(event.key);
      if (blockedKeys.has(event.key)) event.preventDefault();
      return;
    }
    if (event.key === 'Tab') { event.preventDefault(); menu.close(true); return; }
    if (event.key === 'ArrowLeft' && onBack) {
      event.preventDefault();
      menu.close(true);
      onBack();
      return;
    }
    if (event.key === 'ArrowRight' && event.target?.getAttribute?.('aria-haspopup') === 'menu') {
      event.preventDefault();
      if (!event.repeat) event.target.click();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity, ...(palette?{ArrowRight:1,ArrowLeft:-1}:{}) }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const enabled = buttons.filter(button => !button.disabled).map(focusTarget).filter(Boolean);
    if (!enabled.length) return;
    const now = enabled.indexOf(doc.activeElement);
    const next = step === -Infinity ? 0 : step === Infinity ? enabled.length - 1 : ((now < 0 ? 0 : now) + step + enabled.length) % enabled.length;
    enabled[next].focus({ preventScroll: true });
    if (fit && root.scrollHeight > root.clientHeight) enabled[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const dismissal = dismissPopoverOnPress(doc, root,
    target => root.contains(target) || (!restoreOnOutside && at === null && anchor.contains(target)),
    restore => menu.close(restore || restoreOnOutside));
  const scrolled = event => {
    if (root.classList.contains('menu-sheet') || root.contains(event.target)) return;
    if (at && scrollContainer) {
      if (event.target === scrollContainer) menu.close(root.contains(doc.activeElement));
      return;
    }
    const now = anchor.isConnected === false ? null : anchor.getBoundingClientRect();
    if (now && Math.abs(now.top - box.top) < 1 && Math.abs(now.left - box.left) < 1) return;
    menu.close(root.contains(doc.activeElement));
  };
  root.addEventListener('keydown', keys);
  root.addEventListener('click', event => event.stopPropagation());
  doc.addEventListener('scroll', scrolled, true);
  let noticeWatch;
  function refreshBringBackLabel(press) {
    if (open !== menu || !bringBackWords || bringBackDeferred || countedBringBack.bringBackCountCurrent()) return;
    const button = buttons.find(button => button.dataset.menuKey === 'aside');
    const label = bringBackLabel();
    if (!button || button.dataset.menuLabel === label) return;
    // Keep the existing button and its action through a press and click.
    if (press.within(button)) {
      bringBackDeferred = true;
      void press.over().then(() => { bringBackDeferred = false; refreshBringBackLabel(press); });
      return;
    }
    bringBackWords.textContent = label;
    button.dataset.menuLabel = label;
    button.setAttribute('aria-label', label);
  }
  const menu = { anchor, root, rail: anchor.closest?.('#things'), phoneSelectButton: select && buttons.find(button => button.dataset.menuKey === select.key), refreshBringBackLabel, settle(confirmed, words = '') {
    if (open !== menu || !foot) return;
    if (confirmed) {
      const byKey = new Map(confirmed.map(item => [item.key, item]));
      if (select) byKey.set(select.key, select);
      let changed = false;
      items.forEach((item, index) => {
        if (item.swatches) return;
        const next = byKey.get(item.key), button = buttons[index];
        // Keep both the button and its meaning beneath the pointer. A change
        // from Archive to Bring back needs a fresh menu, even in the same row.
        if (!next || item.label !== next.label || item.glyph !== next.glyph) {
          button.setAttribute('aria-disabled', 'true');
          if (next) changed = true;
          return;
        }
        button.removeAttribute('aria-disabled');
        bindAction(button, next);
      });
      if (changed && !words) words = 'Topic changed. Reopen this menu.';
    }
    foot.textContent = words;
  }, close(restore) {
    noticeWatch?.disconnect();
    dismissal();
    for (const row of swatches.values()) row.close();
    doc.removeEventListener('scroll', scrolled, true);
    root.remove();
    if (markExpanded) anchor.setAttribute?.('aria-expanded', 'false');
    if (open === menu) open = null;
    if (restore && anchor.isConnected !== false) anchor.focus({ preventScroll: true });
  } };
  open = menu;
  // Live replies can promote a notice while its menu is open, even on a
  // phone where scrolling does not dismiss the sheet. Watch only this menu.
  const notice = anchor.closest?.('.notice-actions')?.closest('[data-notice-card]');
  const list = notice?.parentElement;
  if (list) {
    noticeWatch = new win.MutationObserver(() => {
      if (anchor.isConnected && notice.dataset.noticeCard !== undefined && notice.contains(anchor)) return;
      const focused = root.contains(doc.activeElement);
      menu.close(false);
      if (focused && list.isConnected) {
        const card = cardIn(notice.querySelector(':scope > [data-id]'));
        const target = card?.getClientRects().length ? card : navigationStops(list)[0];
        target?.focus({ preventScroll: true });
      }
    });
    noticeWatch.observe(list, { subtree: true, childList: true, attributeFilter: ['data-notice-card'] });
  }
  if (markExpanded) anchor.setAttribute?.('aria-expanded', 'true');
  // Inside the Reader's dialog it belongs to the dialog's layer; elsewhere, to the page.
  mountMessageMenu(doc, anchor, root);
  const box = anchor.getBoundingClientRect();
  placeMessageOverlay(root, box, { anchor, at, sheet, fit, win });
  first?.focus({ preventScroll: true });
  return menu;
}

// Says on the ⋯ button what was just done ("Link copied") until the next press
// or key anywhere, when it shows ⋯ again. A press changes it back once it has
// landed (its click), not as it starts: the words are wider than ⋯, so a
// press on the button itself would otherwise end beside it and open nothing.
export function sayOn(button, words, doc = globalThis.document, { dismissOnResize = false } = {}) {
  const before = button.dataset.said ?? button.textContent;
  button.dataset.said = before; button.textContent = words; button.classList.add('said');
  const win = dismissOnResize ? doc.defaultView : null;
  const back = () => {
    doc.removeEventListener('click', back, true); doc.removeEventListener('keydown', back, true);
    win?.removeEventListener('resize', back);
    if (button.textContent === words) { button.textContent = before; button.classList.remove('said'); }
    delete button.dataset.said;
  };
  doc.addEventListener('click', back, true); doc.addEventListener('keydown', back, true);
  win?.addEventListener('resize', back);
}

// Takes back what sayOn said, at once: the ⋯ it was said on now stands for
// another message.
export function unsay(button) {
  if (button.dataset.said === undefined) return;
  button.textContent = button.dataset.said; button.classList.remove('said');
  delete button.dataset.said;
}

// What a copy the clipboard refused says, wherever a message's words are copied.
export const COPY_REFUSED = 'Could not copy. Select the text and use Copy.';
export const SELECTION_COPY_REFUSED = 'Could not copy this selection. Turn Break out paragraphs off and use Copy again.';
// Writes an existing quote projection during native Copy. Cancel even on a
// refusal so the browser cannot substitute the newly drawn paragraph breaks.
export function copySelectedText(event, text) {
  event.preventDefault();
  if (!text) return true;
  try {
    if (!event.clipboardData) return false;
    event.clipboardData.setData('text/plain', text);
    return true;
  } catch { return false; }
}
// Puts text on the clipboard. Settles true when it is there.
export async function copyText(text, nav = globalThis.navigator) {
  try { await nav.clipboard.writeText(text); return true; } catch { return false; }
}

const linkCopies = new WeakMap();

export async function copyLinkWithNotice(link, { copy = copyText, line, notice, current = () => true, selectionHint = true }) {
  const refusal = 'The link could not be copied here' +
    (selectionHint ? '. Select it to copy it: ' : ': ') + link;
  const previous = line?.firstChild;
  const attempt = {};
  if (line) linkCopies.set(line, attempt);
  const copied = await copy(link);
  if (!current() || line && linkCopies.get(line) !== attempt) return false;
  if (!copied) notice(refusal);
  // The same text node must still belong to the line after the clipboard answers.
  else if (previous?.nodeType === 3 && previous.textContent === refusal && line.firstChild === previous) notice('');
  return copied;
}
