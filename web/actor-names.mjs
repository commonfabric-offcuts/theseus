import { AGENT_PALETTE, defaultColor } from './author-colors.mjs';

export const actorId = person => person.actor_id ?? person.id;
export const opaquePersonId = id => /^p-[0-9a-f]{32}$/i.test(id);
export const nameForId = id => opaquePersonId(id) ? 'Person' : id;

export function actorName(person) {
  const id = actorId(person);
  return person.name && !opaquePersonId(person.name) ? person.name : nameForId(id);
}

// Use the same colour as the agent's pill. When matching names share a
// colour, their IDs order the choices without appearing in the label.
export function actorChoice(person, people, colorOf = defaultColor) {
  const name = actorName(person), id = actorId(person), folded = name.toLowerCase();
  const peers = new Map([[id, person]]);
  for (const other of people) {
    const key = other && actorId(other);
    if (!key || peers.has(key)) continue;
    if (actorName(other).toLowerCase() === folded || key.toLowerCase() === folded) peers.set(key, other);
  }
  if (peers.size < 2) return name;
  const order = [...peers.keys()].sort();
  if (!opaquePersonId(id)) {
    const color = colorOf(id, person.kind);
    const group = order.filter(key => !opaquePersonId(key) && colorOf(key, peers.get(key).kind) === color);
    const suffix = color && group.length === 1 ? color : [color, group.indexOf(id) + 1].filter(Boolean).join(' ');
    return `${name} · ${suffix}`;
  }
  let index = order.filter(opaquePersonId).indexOf(id) + 1;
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
