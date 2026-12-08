import { AGENT_PALETTE } from './author-colors.mjs';

export const actorId = person => person.actor_id ?? person.id;
export const opaquePersonId = id => /^p-[0-9a-f]{32}$/i.test(id);
export const nameForId = id => opaquePersonId(id) ? 'Person' : id;

export function actorName(person) {
  const id = actorId(person);
  return person.name && !opaquePersonId(person.name) ? person.name : nameForId(id);
}

// Give people who share a name distinct color labels, also readable aloud.
// The ID orders the group but is never part of a person's label.
export function actorChoice(person, people) {
  const name = actorName(person), id = actorId(person);
  const peers = [...new Set(people.filter(other => other && actorName(other).toLowerCase() === name.toLowerCase()).map(actorId))];
  if (!peers.some(other => other !== id)) return name;
  if (!opaquePersonId(id)) return `${name} (${id})`;
  let index = peers.filter(opaquePersonId).sort().indexOf(id) + 1;
  const colors = [];
  while (index > 0) {
    index -= 1;
    colors.unshift(AGENT_PALETTE[index % AGENT_PALETTE.length]);
    index = Math.floor(index / AGENT_PALETTE.length);
  }
  return `${name} · ${colors.join(' / ')}`;
}

export function paintActorChoice(node, id, label) {
  const colors = opaquePersonId(id) ? label?.split(' · ').at(-1)?.split(' / ') : null;
  const color = colors?.every(value => AGENT_PALETTE.includes(value)) && label.includes(' · ') ? colors[0] : null;
  const before = node.dataset.personChoiceColor;
  if (before !== color) {
    if (before) node.classList.remove('agent-' + before);
    if (color) {
      node.classList.add('agent-' + color);
      node.dataset.personChoiceColor = color;
    } else delete node.dataset.personChoiceColor;
  }
  if (node.textContent !== label) node.textContent = label;
}
