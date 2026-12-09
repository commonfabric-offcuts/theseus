import { AGENT_PALETTE } from './author-colors.mjs';

export const actorId = person => person.actor_id ?? person.id;
export const opaquePersonId = id => /^p-[0-9a-f]{32}$/i.test(id);
export const nameForId = id => opaquePersonId(id) ? 'Person' : id;

export function actorName(person) {
  const id = actorId(person);
  return person.name && !opaquePersonId(person.name) ? person.name : nameForId(id);
}

// Distinguish matching names with a readable suffix. Opaque person IDs use
// their existing colors. Other actors use a number from the same sorted roster.
export function actorChoice(person, people) {
  const name = actorName(person), id = actorId(person);
  const peers = [...new Set([id, ...people.filter(other => other && actorName(other).toLowerCase() === name.toLowerCase()).map(actorId)])].sort();
  if (peers.length < 2) return name;
  if (!opaquePersonId(id)) return `${name} · ${peers.indexOf(id) + 1}`;
  let index = peers.filter(opaquePersonId).indexOf(id) + 1;
  const colors = [];
  while (index > 0) {
    index -= 1;
    colors.unshift(AGENT_PALETTE[index % AGENT_PALETTE.length]);
    index = Math.floor(index / AGENT_PALETTE.length);
  }
  return `${name} · ${colors.join(' / ')}`;
}

export function paintActorChoice(node, id, label) {
  if (node.textContent !== label) node.textContent = label;
  if (!opaquePersonId(id)) return;
  const colors = label?.split(' · ').at(-1)?.split(' / ');
  const color = colors?.every(value => AGENT_PALETTE.includes(value)) && label.includes(' · ') ? colors[0] : null;
  const before = node.dataset.personChoiceColor;
  if (before && before !== color) node.classList.remove('agent-' + before);
  if (color) {
    node.classList.add('agent-' + color);
    node.dataset.personChoiceColor = color;
  } else if (before) delete node.dataset.personChoiceColor;
}
