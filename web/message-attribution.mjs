import { appendOutside } from './outside-agent.mjs';

// The stored author still owns the message and its reply path. Only its byline
// and visual identity can show who wrote it.
export const messageWriter = item => item.writer_id ?? item.author_id ?? item.author;
export const creditedActor = event => event.writer_id ?? event.by;

export function delegationLabel(item, nameOf) {
  if (!item.writer_id) return null;
  const principal = item.author_id ?? item.author;
  return principal === 'tony' ? 'Tony' : nameOf(principal);
}

export function delegatePill(doc, principal) {
  const pill = doc.createElement('span');
  pill.className = 'delegated-for';
  pill.textContent = `for ${principal}`;
  return pill;
}

export function paintByline(node, item, nameOf) {
  const writer = messageWriter(item);
  node.textContent = nameOf(writer);
  const principal = delegationLabel(item, nameOf);
  if (principal) node.append(' ', delegatePill(node.ownerDocument, principal));
  appendOutside(node, item);
}
