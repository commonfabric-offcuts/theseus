import { menuDoor } from './menu-door.mjs';
import { noteAt } from './press-note.mjs';
import { dmReactionNumber, thumbed } from './reactions.mjs';
import { openEmojiPicker, refreshEmojiPicker } from './emoji-picker.mjs';

const initialized = new WeakSet();
const emojiKey = emoji => emoji.replaceAll('\ufe0f', '');

function button(doc, text, className) {
  return Object.assign(doc.createElement('button'), { type: 'button', className, textContent: text });
}

export function mayReact(item, viewer) {
  return Boolean(item && !item.removal && !item.withheld && item.author_id !== viewer);
}

export function emojiGroups(item, viewer, nameOf, pending = []) {
  const groups = new Map();
  if (item?.removal || item?.withheld) return groups;
  const newer = new Set(pending.map(({ emoji }) => emojiKey(emoji)));
  const add = (emoji, id, name) => {
    if (!groups.has(emoji)) groups.set(emoji, { names: [], mine: false });
    const group = groups.get(emoji);
    group.names.push(id === viewer ? 'You' : (name || nameOf(id)));
    group.mine ||= id === viewer;
  };
  for (const { emoji, actor_id: id, actor_name: name } of item?.reactions?.emoji ?? []) {
    if (id !== viewer || !newer.has(emojiKey(emoji))) add(emoji, id, name);
  }
  for (const { emoji, reacted } of pending) {
    if (!reacted) continue;
    const shown = [...groups.keys()].find(value => emojiKey(value) === emojiKey(emoji));
    add(shown ?? emoji, viewer);
  }
  return groups;
}

function installHolds(doc) {
  if (initialized.has(doc)) return;
  initialized.add(doc);
  const stop = menuDoor(doc.body, target => target.closest?.('[data-emoji-names]'), chip => {
    noteAt(chip, chip.dataset.emojiNames, doc, 'reaction-names-popover');
  }, { context: false });
  doc.defaultView.addEventListener('pagehide', stop, { once: true });
}

export function paintEmojiChips(line, item, viewer, { current, nameOf, react, suggest, notice, feedback, thumbPending }, direct = false) {
  const doc = line.ownerDocument;
  const pending = item && feedback ? feedback(item) : [];
  const pendingByEmoji = new Map(pending.map(change => [emojiKey(change.emoji), change]));
  const groups = emojiGroups(item, viewer, nameOf, pending), allowed = mayReact(item, viewer);
  const blocked = pending.some(change => change.revision === null) || Boolean(item && typeof thumbPending?.(item.id) === 'boolean');
  const focus = line.contains(doc.activeElement) ? doc.activeElement : null;
  const prior = line.dataset.messageId === item?.id ? new Map([...line.children].map(chip => [chip.dataset.emoji, chip])) : new Map();
  line.dataset.messageId = item?.id ?? '';
  const parts = [];
  const pickerState = source => {
    const changes = source && feedback ? feedback(source) : [];
    const effective = emojiGroups(source, viewer, nameOf, changes);
    const selected = new Set([...effective].filter(([, group]) => group.mine).map(([emoji]) => emojiKey(emoji)));
    const saving = new Set(changes.filter(change => change.revision === null).map(change => emojiKey(change.emoji)));
    const thumb = source && thumbPending?.(source.id);
    if (typeof thumb === 'boolean') saving.add('👍');
    if (source && (thumb ?? thumbed(source, viewer))) selected.add('👍');
    return { selected, saving };
  };
  const toggle = async (emoji, on, at, fromPicker = false) => {
    const source = current(item.id);
    if (!mayReact(source, viewer)) return;
    let receipt;
    try { receipt = await react(source, emoji, on); }
    catch (error) {
      if (!fromPicker) { notice(error, at.isConnected ? at : add); return; }
    }
    const latest = current(item.id);
    if (fromPicker && receipt?.status !== 'committed' && at.isConnected && mayReact(latest, viewer)) {
      const observed = pickerState(latest).selected.has(emojiKey(emoji));
      if (observed !== on) notice(Error(`Couldn't ${on ? 'add' : 'remove'} ${emoji}. Try again`), at);
    }
  };
  for (const [emoji, { names, mine }] of groups) {
    const tag = allowed ? 'BUTTON' : 'SPAN';
    let chip = prior.get(emoji);
    if (chip?.tagName !== tag) chip = allowed ? button(doc, '', 'reaction-count emoji-chip') : doc.createElement('span');
    chip.className = 'reaction-count emoji-chip' + (mine ? ' mine' : '');
    chip.dataset.emoji = emoji;
    if (direct && names.length > 1) {
      if (chip.textContent !== emoji + ' ' + names.length) {
        chip.textContent = emoji;
        chip.append(dmReactionNumber(doc, names.length));
      }
    } else {
      const words = direct ? emoji : `${emoji} ${names.length > 2 ? names.length : names.join(', ')}`;
      if (chip.textContent !== words) chip.textContent = words;
    }
    const description = `${emoji} ${names.join(', ')}`;
    chip.dataset.emojiNames = description;
    if (direct) chip.title = description;
    chip.setAttribute('aria-label', description);
    const changing = pendingByEmoji.get(emojiKey(emoji));
    chip.toggleAttribute('data-emoji-pending', changing?.slow === true);
    if (allowed) {
      chip.setAttribute('aria-pressed', String(mine));
      chip.setAttribute('aria-busy', String(changing?.revision === null));
      chip.setAttribute('aria-disabled', String(blocked));
      chip.onclick = event => {
        event.stopPropagation();
        if (pickerState(current(item.id)).saving.size) return;
        void toggle(emoji, !mine, chip);
      };
    }
    parts.push(chip);
  }
  let add;
  if (allowed) {
    add = prior.get('') ?? button(doc, '+☺', 'reaction-count emoji-add');
    add.dataset.emoji = '';
    add.setAttribute('aria-label', 'Add emoji reaction');
    add.setAttribute('aria-haspopup', 'dialog');
    const visible = new Set([...groups.keys()].map(emojiKey));
    add.toggleAttribute('data-emoji-pending', pending.some(change => change.slow && !visible.has(emojiKey(change.emoji))));
    add.openPicker = anchor => {
      if (!mayReact(current(item.id), viewer)) return;
      openEmojiPicker(anchor, { suggest, state: () => pickerState(current(item.id)),
        choose: (emoji, on) => toggle(emoji, on, anchor, true) });
    };
    add.onclick = event => { event.stopPropagation(); add.openPicker(add); };
    parts.push(add);
  }
  for (const child of [...line.children]) if (!parts.includes(child)) child.remove();
  for (const [index, part] of parts.entries()) if (line.children[index] !== part) line.insertBefore(part, line.children[index] ?? null);
  line.hidden = parts.length === 0;
  if (focus && !focus.isConnected) add?.focus({ preventScroll: true });
  if (groups.size) installHolds(doc);
  refreshEmojiPicker(add);
}

export function paintMessageEmoji(card, item, viewer, controls) {
  const doc = card.ownerDocument;
  let foot = card.querySelector(':scope > .message-reactions');
  let line = foot?.querySelector(':scope > .message-emoji');
  if (!line && !mayReact(item, viewer) && !item?.reactions?.emoji?.length) return;
  if (!foot) {
    foot = doc.createElement('span');
    foot.className = 'message-reactions';
    card.insertBefore(foot, card.querySelector(':scope > .note-corner'));
  }
  if (!line) {
    line = doc.createElement('span');
    line.className = 'message-emoji';
    foot.insertBefore(line, foot.querySelector(':scope > :is(.message-card-tools, .message-card-reply, .message-reply-slot)'));
  }
  paintEmojiChips(line, item, viewer, controls, card.classList.contains('dm-bubble'));
}
