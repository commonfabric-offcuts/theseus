import { menuDoor } from './menu-door.mjs';
import { noteAt } from './press-note.mjs';

const defaults = ['❤️', '😂', '🎉', '🙌', '👀', '🚀', '🔥', '✅'];
const initialized = new WeakSet();
const openPicker = new WeakMap();

function button(doc, text, className) {
  return Object.assign(doc.createElement('button'), { type: 'button', className, textContent: text });
}

export function mayReact(item, viewer) {
  return Boolean(item && !item.removal && !item.withheld && item.author_id !== viewer);
}

export function emojiGroups(item, viewer, nameOf) {
  const groups = new Map();
  if (item?.removal || item?.withheld) return groups;
  for (const { emoji, actor_id: id, actor_name: name } of item?.reactions?.emoji ?? []) {
    if (!groups.has(emoji)) groups.set(emoji, { names: [], mine: false });
    const group = groups.get(emoji);
    group.names.push(id === viewer ? 'You' : (name || nameOf(id)));
    group.mine ||= id === viewer;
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

export function paintEmojiChips(line, item, viewer, { current, nameOf, react, suggest, notice }) {
  const doc = line.ownerDocument;
  const groups = emojiGroups(item, viewer, nameOf), allowed = mayReact(item, viewer);
  const focus = line.contains(doc.activeElement) ? doc.activeElement : null;
  const prior = line.dataset.messageId === item?.id ? new Map([...line.children].map(chip => [chip.dataset.emoji, chip])) : new Map();
  line.dataset.messageId = item?.id ?? '';
  const parts = [];
  const toggle = (emoji, on) => {
    const source = current(item.id);
    if (mayReact(source, viewer)) return react(source, emoji, on);
    return null;
  };
  for (const [emoji, { names, mine }] of groups) {
    const tag = allowed ? 'BUTTON' : 'SPAN';
    let chip = prior.get(emoji);
    if (chip?.tagName !== tag) chip = allowed ? button(doc, '', 'reaction-count emoji-chip') : doc.createElement('span');
    chip.className = 'reaction-count emoji-chip' + (mine ? ' mine' : '');
    chip.dataset.emoji = emoji;
    const words = `${emoji} ${names.length > 2 ? names.length : names.join(', ')}`;
    if (chip.textContent !== words) chip.textContent = words;
    const description = `${emoji} ${names.join(', ')}`;
    chip.title = description;
    chip.dataset.emojiNames = description;
    chip.setAttribute('aria-label', description);
    if (allowed) {
      chip.setAttribute('aria-pressed', String(mine));
      chip.onclick = event => {
        event.stopPropagation();
        Promise.resolve(toggle(emoji, !mine)).catch(error => notice(error, chip));
      };
    }
    parts.push(chip);
  }
  let add;
  if (allowed) {
    add = prior.get('') ?? button(doc, '+☺', 'reaction-count emoji-add');
    add.dataset.emoji = '';
    add.title = 'Add emoji reaction';
    add.setAttribute('aria-label', add.title);
    add.setAttribute('aria-haspopup', 'dialog');
    add.onclick = event => {
      event.stopPropagation();
      openEmojiPicker(add, suggest, emoji => toggle(emoji, true));
    };
    parts.push(add);
  }
  for (const child of [...line.children]) if (!parts.includes(child)) child.remove();
  for (const [index, part] of parts.entries()) if (line.children[index] !== part) line.insertBefore(part, line.children[index] ?? null);
  line.hidden = parts.length === 0;
  if (focus && !focus.isConnected) add?.focus({ preventScroll: true });
  if (groups.size) installHolds(doc);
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
    foot.append(line);
  }
  paintEmojiChips(line, item, viewer, controls);
}

function openEmojiPicker(anchor, suggest, choose) {
  const doc = anchor.ownerDocument, win = doc.defaultView;
  const previous = openPicker.get(doc);
  previous?.close(previous.anchor === anchor);
  if (previous?.anchor === anchor) return;
  const root = doc.createElement('div');
  root.className = 'emoji-picker';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Add emoji reaction');
  const quick = doc.createElement('div');
  quick.className = 'emoji-choices';
  const form = doc.createElement('form');
  const input = doc.createElement('input');
  input.type = 'text';
  input.placeholder = 'Any emoji…';
  input.setAttribute('aria-label', 'Any emoji');
  input.autocomplete = 'off';
  const submit = button(doc, 'Add', 'emoji-submit');
  submit.type = 'submit';
  form.append(input, submit);
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  root.append(quick, form, status);
  const box = anchor.getBoundingClientRect();
  const place = () => {
    const below = box.bottom + 4, above = box.top - root.offsetHeight - 4;
    root.style.top = Math.max(8, below + root.offsetHeight + 8 <= win.innerHeight ? below : above) + 'px';
    root.style.left = Math.max(8, Math.min(box.left, win.innerWidth - root.offsetWidth - 8)) + 'px';
  };
  const outside = event => {
    if (!root.contains(event.target) && !anchor.contains(event.target)) picker.close(false);
  };
  const scrolled = event => {
    if (root.contains(event.target)) return;
    const next = anchor.getBoundingClientRect();
    if (!anchor.isConnected || Math.abs(box.top - next.top) > 1 || Math.abs(box.left - next.left) > 1) {
      picker.close(root.contains(doc.activeElement));
    }
  };
  const picker = { anchor, close(restore) {
    if (openPicker.get(doc) !== picker) return;
    openPicker.delete(doc);
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('scroll', scrolled, true);
    win.removeEventListener('resize', place);
    root.remove();
    if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
  } };
  let busy = false;
  const send = async value => {
    if (busy) return;
    const emoji = value.trim();
    if (!emoji) { status.textContent = 'Choose one emoji.'; place(); return; }
    busy = true;
    status.textContent = 'Saving…';
    place();
    try {
      const receipt = await choose(emoji);
      if (receipt?.status === 'committed') picker.close(true);
      else status.textContent = 'Reaction could not be confirmed. Try again.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      if (root.isConnected) place();
    }
  };
  const fill = popular => {
    const choices = [...new Set([...popular, ...defaults])].slice(0, 8);
    // A suggestion read arriving during a press or after Tab cannot move its button.
    if (quick.contains(doc.activeElement) || pressed) return;
    quick.replaceChildren(...choices.map(emoji => {
      const choice = button(doc, emoji, 'emoji-choice');
      choice.setAttribute('aria-label', `Add ${emoji}`);
      choice.onclick = () => send(emoji);
      return choice;
    }));
    place();
  };
  let pressed = false;
  quick.onpointerdown = () => { pressed = true; };
  root.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      picker.close(true);
    }
  };
  form.onsubmit = event => { event.preventDefault(); send(input.value); };
  openPicker.set(doc, picker);
  (anchor.closest('dialog[open]') ?? doc.body).append(root);
  doc.addEventListener('pointerdown', outside, true);
  doc.addEventListener('scroll', scrolled, true);
  win.addEventListener('resize', place);
  fill([]);
  input.focus({ preventScroll: true });
  suggest().then(emoji => { if (root.isConnected) fill(emoji); }).catch(() => {});
}
