import { drawPassages } from '../../web/message-format.mjs';

// A keyed text surface for the foundation. Message rows and their
// presentation live here, independently of the session and the reply box.
export function mountCards(host) {
  const cards = new Map(), drawn = new WeakMap();
  return (views, target) => {
    const items = [...views.messages.values()].sort((a, b) => a.seq - b.seq);
    for (const [id, node] of cards) if (!views.messages.has(id)) {
      node.remove();
      cards.delete(id);
    }
    let before = host.firstElementChild;
    for (const item of items) {
      let card = cards.get(item.id);
      if (!card) {
        card = document.createElement('article');
        card.className = 'message-card';
        card.dataset.id = item.id;
        card.append(document.createElement('strong'), document.createElement('div'));
        cards.set(item.id, card);
      }
      if (card.firstElementChild.textContent !== item.author_id) card.firstElementChild.textContent = item.author_id;
      const words = card.lastElementChild;
      const last = drawn.get(card);
      const style = JSON.stringify([item.revision, item.author_kind, item.withheld, item.removal, item.reply_basis]);
      if (!last || last.body !== item.body || last.style !== style) {
        drawPassages(words, item.body, document, { replyBasis: item.reply_basis, agentReply: item.author_kind === 'agent' });
        drawn.set(card, { body: item.body, style });
      }
      if (card !== before) host.insertBefore(card, before);
      before = card.nextElementSibling;
    }
    if (target) cards.get(target)?.scrollIntoView({ block: 'center' });
  };
}
