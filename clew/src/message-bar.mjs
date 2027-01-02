import { pieceFailed } from './recovery.mjs';
import { glyph } from '../../web/glyphs.mjs';
import { emojiKey, loadEmojiCatalog } from '../../web/emoji-catalog.mjs';
import { mayReact } from '../../web/emoji-reactions.mjs';
import { openEmojiPicker, refreshEmojiPicker } from '../../web/emoji-picker.mjs';
import { suggestedEmoji } from '../../web/emoji-suggestions.mjs';
import { label, reactionChips } from './reaction-chips.mjs';

const paths = {
  thumb: 'M7 10V20H3V10Z M7 10l4-7q3 0 2 6h6q2 0 1.5 2L19 18q-.5 2-2 2H7',
  react: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M9 10v.1 M15 10v.1 M8.5 14.5q3.5 4 7 0',
  more: 'M5 12h.1 M12 12h.1 M19 12h.1',
};
function icon(doc, name) {
  if (!paths[name]) return glyph(name, doc, 20);
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

// Only the controls move. Feedback and the operation always belong to the
// message on which the reader pressed, even as the next card lights up.
export function messageBar(page, signal, { api, bootstrap }, { current, actions, lookup, busy, reply, more, tell }) {
  const doc = page.ownerDocument, viewer = bootstrap.actor;
  const owner = { instanceId: bootstrap.instance_id, viewer, api, doc, current, session: () => bootstrap.outline_session };
  const pending = new Map(), pinning = new Map();
  let bar, track, heldLine, target, pressed, pins, loading, resize, pinVersion = 0;
  const byline = '.message-name, .message-edited, .asked-you';
  const buttons = {};
  const picker = () => buttons.react?.getAttribute('aria-expanded') === 'true';
  const allowed = card => card?.isConnected && !card.closest('[hidden]') && current() && lookup(card);
  const valid = pick => {
    const item = allowed(pick?.card);
    return item && item.id === pick.id && item.revision === pick.revision && item;
  };
  const { chips, groups, on } = reactionChips(doc, viewer, pending);
  function paint() {
    const item = valid(target);
    if (!item) return hide();
    const reacting = pending.has(item.id), pinned = pinning.get(item.id) ?? pins?.has(item.id);
    buttons.reply.disabled = !!item.whisper;
    buttons.thumb.hidden = buttons.react.hidden = item.author_id === viewer;
    buttons.thumb.disabled = buttons.react.disabled = !mayReact(item, viewer);
    buttons.thumb.setAttribute('aria-pressed', String(on(item)));
    label(buttons.thumb, on(item) ? 'Remove thumbs-up' : 'Thumbs up');
    buttons.thumb.setAttribute('aria-disabled', String(reacting || buttons.thumb.disabled));
    buttons.react.setAttribute('aria-disabled', String(reacting || buttons.react.disabled));
    buttons.pin.hidden = Boolean(item.whisper);
    buttons.pin.setAttribute('aria-disabled', String(pinned === undefined || pinning.has(item.id)));
    buttons.pin.setAttribute('aria-pressed', String(!!pinned));
    label(buttons.pin, pinned ? 'Unpin message' : 'Pin message');
    label(buttons.more, target.card.dataset.foldLines ? 'Message menu, folded' : 'Message menu');
    if (picker()) refreshEmojiPicker(buttons.react);
  }
  async function loadPins(topic_id) {
    if (loading || pins) return;
    loading = true;
    const version = pinVersion;
    try {
      const data = await actions.readPins(topic_id);
      if (!current() || version !== pinVersion || data.topic_id !== topic_id || !Array.isArray(data.pins)) return;
      pins = new Set(data.pins.filter(pin => pin.kind === 'message').map(pin => pin.id));
      if (target) paint();
    } catch { /* A later visit to the button can retry. */ }
    finally { loading = false; }
  }
  doc.defaultView.addEventListener('clew:pins', event => {
    const { pin, pinned } = event.pinChange ?? {};
    if (pin?.kind !== 'message' || event.detail !== page.dataset.topic) return;
    if (pins) {
      if (pinned) pins.add(pin.id);
      else pins.delete(pin.id);
    } else if (loading) {
      ++pinVersion;
      // The prior read was started before the write. The button can retry.
    }
    if (target) paint();
  }, { signal });
  async function react(pick, emoji, reacted) {
    const item = valid(pick);
    if (!item || !mayReact(item, viewer) || pending.has(item.id)) return;
    const change = { emoji, reacted, revision: item.revision };
    pending.set(item.id, change);
    chips(pick.card, item);
    if (target === pick) paint();
    const result = await actions.react(item, emoji, reacted);
    if (!current()) return;
    if (result && emoji !== '👍') suggestedEmoji(owner, { committed: true });
    change.version = result?.reaction_version;
    // A refresh can edit the message or replace its card during the write.
    // Retire feedback for the old revision without touching a later attempt.
    if (pending.get(item.id) !== change) return;
    const latest = lookup(pick.card);
    if (!latest || latest.revision !== pick.revision || !change.version || latest.reactions?.version >= change.version) {
      pending.delete(item.id);
    }
    if (latest?.id === pick.id && pick.card.isConnected) chips(pick.card, latest);
    if (target?.id === pick.id) paint();
  }
  async function pin(item) {
    if (!pins || pinning.has(item.id)) return;
    const value = !pins.has(item.id);
    pinning.set(item.id, value);
    paint();
    const result = await actions.pin(item, value);
    pinning.delete(item.id);
    if (!current()) return;
    if (result) {
      if (value) pins.add(item.id);
      else pins.delete(item.id);
    }
    if (target?.id === item.id) paint();
  }
  function activate(event) {
    const button = event.target.closest('button');
    if (!button || event.defaultPrevented || event.detail && pressed !== target) return;
    const pick = target, item = valid(pick);
    if (!item) return hide();
    if (button === buttons.pin && !pins && !loading) {
      tell('Couldn’t verify pins. Checking again.');
      return loadPins(item.topic_id);
    }
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    if (button === buttons.more) return more(event);
    if (button === buttons.reply) return reply(item.id);
    if (button === buttons.pin) return pin(item);
    if (button === buttons.thumb) return react(pick, '👍', !on(item));
    if (button !== buttons.react) return;
    openEmojiPicker(button, {
      suggest: () => suggestedEmoji(owner),
      state() {
        const row = valid(pick);
        const selected = new Set();
        if (row) {
          for (const [emoji, group] of groups(row)) if (group.mine) selected.add(emojiKey(emoji));
          if (on(row)) selected.add('👍');
        }
        return { selected, saving: !row || pending.has(item.id) ? new Set([item.id]) : new Set() };
      },
      choose: (emoji, value) => { if (pick === target) void react(pick, emoji, value); },
    });
    // The shared picker and this observer use the same catalog request.
    void loadEmojiCatalog().catch(() => {
      if (!picker() || target !== pick) return;
      // Retire the picker and its outside-press shield before exposing Reload.
      openEmojiPicker(buttons.react, {});
      pieceFailed('Reactions', signal, { id: item.id });
    });
  }
  function build() {
    track = doc.createElement('div');
    track.className = 'message-bar-track';
    heldLine = doc.querySelector('#held .held-line');
    resize = new ResizeObserver(entries => {
      const bubble = track.parentElement;
      if (!bubble) return;
      const box = bubble.getBoundingClientRect(), beside = box.width < 340;
      const { meta } = target;
      if (meta && !meta.hidden && meta.classList.contains('sharing-actions') === beside) {
        // Preserve the original height even when a wrapped name is shortened.
        if (beside) meta.style.removeProperty('--byline-height');
        else meta.style.setProperty('--byline-height', meta.getBoundingClientRect().height + 'px');
        meta.classList.toggle('sharing-actions', !beside);
      }
      // Credits and edit marks on your own messages end at the right.
      // Use the opposite corner even when the byline is too full to share.
      const own = target.card.classList.contains('own');
      const labels = Array.from(target.card.querySelectorAll(byline),
        el => el.getBoundingClientRect()).filter(rect => rect.width);
      const named = !beside && labels.length > 0;
      const room = Math.min(...labels.map(rect => own ? rect.left - box.left : box.right - rect.right));
      const needed = bar.offsetWidth + 8;
      track.classList.toggle('beside', beside);
      track.classList.toggle('left', named && own);
      track.classList.toggle('above', named && (!own || room >= needed));
      // Borrow the gutter on the same side as the actions. Only a
      // crowded credit on the reader's own message uses the overlap.
      const offset = named ? Math.max(0, needed - room) : 0;
      track.style.setProperty('--bar-outset', -(own ? Math.min(offset, needed) : offset) + 'px');
      for (const entry of entries) {
        if (entry.target === heldLine) {
          track.style.setProperty('--held-height', entry.borderBoxSize[0].blockSize + 'px');
        }
      }
    });
    bar = doc.createElement('div');
    bar.className = 'message-bar';
    track.append(bar);
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Message actions');
    for (const [name, text] of Object.entries({ reply: 'Reply', thumb: 'Thumbs up', react: 'React', pin: 'Pin message', more: 'Message menu' })) {
      const button = buttons[name] = doc.createElement('button');
      button.type = 'button';
      button.dataset.action = name;
      label(button, text);
      button.append(icon(doc, name));
      bar.append(button);
    }
    buttons.more.className = 'message-actions';
    buttons.more.setAttribute('aria-haspopup', 'menu');
    buttons.react.setAttribute('aria-haspopup', 'dialog');
    bar.addEventListener('pointerdown', () => { pressed = target; });
    bar.addEventListener('click', activate);
  }
  function detach() {
    resize.disconnect();
    target.meta?.classList.remove('sharing-actions');
    target.meta?.style.removeProperty('--byline-height');
    track.remove();
  }
  function hide() {
    if (picker()) openEmojiPicker(buttons.react, {}); // same anchor toggles the shared picker closed
    if (target) {
      detach();
      doc.body.removeAttribute('data-message-bar');
      target = null;
    }
  }
  function show(card) {
    if (busy() || picker()) return;
    const item = allowed(card), bubble = card?.querySelector('.message-bubble');
    if (!item || !bubble) return hide();
    if (!bar) build();
    if (card !== target?.card || !valid(target)) {
      if (target) detach();
      const meta = card.classList.contains('own') ? null : card.querySelector('.message-meta');
      target = { card, id: item.id, revision: item.revision, meta };
      // Observe only the active message and the wrapping title.
      // CSS keeps the bar between them as the reader scrolls.
      bubble.prepend(track);
      resize.observe(bubble);
      for (const label of card.querySelectorAll(byline)) resize.observe(label);
      resize.observe(heldLine, { box: 'border-box' });
      doc.body.setAttribute('data-message-bar', '');
    }
    paint();
    if (!item.whisper) void loadPins(item.topic_id);
  }
  // Layout can move a different card under a stationary pointer. Only a
  // real move changes the target. Touch uses the fold owner's first tap.
  const hover = doc.defaultView.matchMedia('(hover: hover) and (pointer: fine)');
  page.addEventListener('pointermove', event => {
    if (!hover.matches || event.pointerType === 'touch' || event.buttons || bar?.contains(event.target)) return;
    const card = event.target.closest('.message-card');
    if (card !== target?.card) show(card);
  }, { signal });
  page.addEventListener('pointerleave', event => {
    if (hover.matches && event.pointerType !== 'touch' && !busy() && !picker() && !bar?.contains(doc.activeElement)) hide();
  }, { signal });
  page.addEventListener('focusin', event => {
    if (event.target.closest('#reply')) return hide();
    if (event.target.matches('.message-card')) show(event.target);
  }, { signal });
  page.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.shiftKey || event.defaultPrevented || !event.target.matches('.message-card')) return;
    show(event.target);
    if (target?.card !== event.target) return;
    event.preventDefault();
    bar.querySelector('button:enabled').focus();
  }, { signal });
  page.addEventListener('click', event => {
    const chip = event.target.closest('.message-reactions button');
    if (!chip || event.defaultPrevented || chip.getAttribute('aria-disabled') === 'true') return;
    const card = chip.closest('.message-card'), item = allowed(card);
    if (item) void react({ card, id: item.id, revision: item.revision }, chip.dataset.emoji, chip.getAttribute('aria-pressed') !== 'true');
  }, { signal });
  return {
    show, hide, get open() { return picker(); },
    check() { if (target && !valid(target)) hide(); },
    update(card, item) {
      const change = pending.get(card.dataset.id);
      if (change && (item?.revision !== change.revision || change.version && item.reactions?.version >= change.version)) {
        pending.delete(card.dataset.id);
      }
      chips(card, item);
      if (card === target?.card) paint();
    },
  };
}
