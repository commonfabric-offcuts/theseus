import { actorName } from './actor-names.mjs';
// Historical labels always accompany an exact actor identity returned by Core.
export function retiredName(person) {
  return `${actorName(person)} (retired)`;
}

export function rememberActorStatus(names, id, person) {
  if (person?.actor_id !== id) return;
  const current = names.get(id);
  if (!current || (person.revision ?? 0) >= (current.revision ?? 0)) names.set(id, person);
}

export function rememberActorHistory(names, item) {
  for (const [id, history] of [[item.author_id ?? item.author, 'author_history'],
                               [item.reply_to_author, 'reply_to_author_history']]) {
    if (!id || !Object.hasOwn(item, history)) continue;
    rememberActorStatus(names, id, item[history]);
  }
}
