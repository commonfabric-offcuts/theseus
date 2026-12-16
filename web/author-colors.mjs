// Each agent's own color: a tint behind its cards and a deeper one behind its
// name, the same agent always the same color (docs/reading-colors.md, "Agent
// colors"). The colors themselves live in aim.css, one class per name here.
// Fable's green is the color its cards already had (the live --soft); indigo
// is no one's by default, and anyone can be given it.
export const AGENT_PALETTE = ['green', 'blue', 'indigo', 'violet', 'rose', 'peach', 'cyan', 'olive'];
const KNOWN = { 'aim-lead': 'blue', 'aim-ux': 'violet', fable: 'green', 'aim-core': 'peach', 'aim-spec': 'rose', warp: 'cyan' };

// Any other agent is olive, which no team agent has and which is the farthest
// of the free colors from the team's, so no other agent is taken for one of
// the team.
export function agentColor(id) {
  if (typeof id !== 'string' || !id) throw Error('An agent color needs the agent id.');
  return Object.hasOwn(KNOWN, id) ? KNOWN[id] : 'olive';
}

export function defaultColor(id, kind = 'agent') {
  return kind === 'agent' ? agentColor(id) : null;
}

// Attribution controls the palette. The byline can still name the writer.
export function messageColor(item, reader, color = defaultColor) {
  const author = item.author_id ?? item.author;
  return author && author !== reader && item.outside !== true ? color(author, item.author_kind ?? 'human') : null;
}

export function cardClass(item, actor, color = defaultColor) {
  const whisper = item.whisper ? ' whisper' : '';
  if (item.author_id === actor) return 'message-card own-message' + whisper;
  const tone = messageColor(item, actor, color);
  return (tone ? `message-card ${item.author_kind === 'agent' ? 'agent-card' : 'person-card'} agent-${tone}` : 'message-card') + whisper;
}

// Recolor an existing card without erasing the stack, selection or reading
// classes owned by other painters. A refresh can happen while it is in use.
const COLOR_CLASSES = ['message-card', 'own-message', 'agent-card', 'person-card', 'whisper', ...AGENT_PALETTE.map(name => 'agent-' + name)];
export function paintCardColor(card, item, actor, color = defaultColor) {
  const next = cardClass(item, actor, color).split(' ');
  for (const name of COLOR_CLASSES) if (!next.includes(name)) card.classList.remove(name);
  for (const name of next) card.classList.add(name);
}

// The Reader uses the message's hover surface.
export function paneClass(source, actor, color = defaultColor) {
  if (source?.source_ref?.kind !== 'message') return 'reading-pane';
  if ((source.author_id ?? source.author) === actor) return 'reading-pane message-pane own-message-pane';
  const tone = messageColor(source, actor, color);
  return tone ? `reading-pane message-pane ${source.author_kind === 'agent' ? 'agent-pane' : 'person-pane'} agent-${tone}`
    : 'reading-pane message-pane';
}
