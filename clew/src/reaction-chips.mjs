import { emojiGroups, mayReact } from '../../web/emoji-reactions.mjs';
import { currentThumbs, thumbed } from '../../web/reactions.mjs';

export const label = (button, text) => {
  button.title = text;
  button.setAttribute('aria-label', text);
};

export function reactionChips(doc, viewer, pending = new Map()) {
  const on = item => pending.get(item.id)?.emoji === '👍' ? pending.get(item.id).reacted : thumbed(item, viewer);
  const groups = item => {
    const change = pending.get(item.id);
    return emojiGroups(item, viewer, id => id, change && change.emoji !== '👍' ? [change] : []);
  };
  function chips(card, item) {
    let line = card.querySelector('.message-reactions');
    const part = pending.get(item?.id);
    if (!item || !(item.reactions?.emoji?.length || item.reactions?.thumbs?.length || part)) return line?.remove();
    const rows = groups(item), names = [];
    for (const row of currentThumbs(item)) {
      if (row.actor_id !== viewer) names.push(row.actor_name ?? row.actor_id);
    }
    if (on(item)) names.push('You');
    if (names.length) rows.set('👍', { names, mine: on(item) });
    if (!rows.size) return line?.remove();
    if (!line) {
      line = doc.createElement('div');
      line.className = 'message-reactions';
      card.insertBefore(line, card.querySelector('.message-handoff'));
    }
    const old = new Map(Array.from(line.children, node => [node.dataset.emoji, node]));
    for (const [emoji, group] of rows) {
      const node = old.get(emoji) ?? doc.createElement('button');
      node.type = 'button';
      node.dataset.emoji = emoji;
      node.textContent = emoji + (group.names.length > 1 ? ' ' + group.names.length : '');
      node.setAttribute('aria-pressed', String(group.mine));
      node.setAttribute('aria-disabled', String(!mayReact(item, viewer) || !!part));
      label(node, emoji + ' ' + group.names.join(', '));
      if (!node.parentNode) line.append(node);
      old.delete(emoji);
    }
    for (const node of old.values()) node.remove();
  }
  return { chips, groups, on };
}
