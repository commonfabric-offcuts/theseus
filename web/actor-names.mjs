import { AGENT_PALETTE, defaultColor } from './author-colors.mjs';

export const actorId = person => person.actor_id ?? person.id;
export const opaquePersonId = id => /^p-[0-9a-f]{32}$/i.test(id);
export const nameForId = id => opaquePersonId(id) ? 'Person' : id;

export function actorName(person) {
  const id = actorId(person);
  return person.name && !opaquePersonId(person.name) ? person.name : nameForId(id);
}

const choiceKey = value => value.trim().toLowerCase();

function paletteWords(index) {
  const colors = [];
  while (index > 0) {
    index -= 1;
    colors.unshift(AGENT_PALETTE[index % AGENT_PALETTE.length]);
    index = Math.floor(index / AGENT_PALETTE.length);
  }
  return colors.join(' / ');
}

// Keep registered names and handles available. Generated labels have one
// suffix with no middle dot, so two generated labels can only collide within
// the same name group. Allocate that group's labels in stable ID order.
export function actorChoice(person, people, colorOf = defaultColor) {
  const name = actorName(person).trim(), id = actorId(person), folded = choiceKey(name);
  const peers = new Map([[id, person]]);
  let handleCollision = false;
  for (const other of people) {
    const key = other && actorId(other);
    if (!key || key === id) continue;
    if (choiceKey(actorName(other)) === folded && !peers.has(key)) peers.set(key, other);
    if (choiceKey(key) === folded) handleCollision = true;
  }
  if (peers.size === 1 && !handleCollision) return name;

  const reserved = new Set([folded, choiceKey(id)]);
  for (const other of people) {
    const key = other && actorId(other);
    if (!key) continue;
    reserved.add(choiceKey(actorName(other)));
    reserved.add(choiceKey(key));
  }
  const colors = new Map(), colorCounts = new Map(), colorRanks = new Map();
  for (const [key, peer] of peers) {
    if (opaquePersonId(key)) continue;
    const shown = colorOf(key, peer.kind);
    const color = AGENT_PALETTE.includes(shown) ? shown : null;
    colors.set(key, color);
    colorCounts.set(color, (colorCounts.get(color) ?? 0) + 1);
  }
  let paletteRank = 0;
  for (const key of [...peers.keys()].sort()) {
    let suffix;
    if (opaquePersonId(key)) suffix = paletteWords(++paletteRank);
    else {
      const color = colors.get(key), rank = (colorRanks.get(color) ?? 0) + 1;
      colorRanks.set(color, rank);
      suffix = color && colorCounts.get(color) === 1 ? color : [color, rank].filter(Boolean).join(' ');
    }
    const stem = `${actorName(peers.get(key)).trim()} · ${suffix}`;
    let label = stem;
    for (let n = 2; reserved.has(choiceKey(label)); n++) label = `${stem} (${n})`;
    if (key === id) return label;
    reserved.add(choiceKey(label));
  }
  return name;
}

export function paintActorChoice(node, id, label, textNode = node) {
  if (textNode.textContent !== label) textNode.textContent = label;
  if (!opaquePersonId(id)) return;
  const colors = label?.split(' · ').at(-1)?.replace(/ \(\d+\)$/, '').split(' / ');
  const color = colors?.every(value => AGENT_PALETTE.includes(value)) && label.includes(' · ') ? colors[0] : null;
  const before = node.dataset.personChoiceColor;
  if (before && before !== color) node.classList.remove('agent-' + before);
  if (color) {
    node.classList.add('agent-' + color);
    node.dataset.personChoiceColor = color;
  } else if (before) delete node.dataset.personChoiceColor;
}
