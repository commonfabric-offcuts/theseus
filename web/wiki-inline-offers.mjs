export async function readPlacedProposals(read, wikiId, placement, options = {}) {
  const result = await read('knowledge_proposed', { wiki_id: wikiId, placement, ...options });
  if (result.wiki_id !== wikiId || result.partial || result.placement?.page_id !== placement.page_id ||
      result.placement.section !== placement.section) {
    throw Error('Couldn’t read proposals for this section.');
  }
  return result;
}

export async function refreshWikiInlineOffers(frame, list, placement, read, current) {
  const previous = list.querySelector(':scope > .wiki-inline-offers');
  if (!frame.proposals || !frame.proposedCount) {
    if (previous && await frame.canPaintWikiList(list, current)) previous.remove();
    return;
  }
  const wikiId = frame.wiki.id;
  let answer;
  try {
    answer = await readPlacedProposals(read, wikiId, placement);
  } catch {
    // Keep the previous visible result while the next Wiki refresh retries the read.
    return;
  }
  if (!await frame.canPaintWikiList(list, current)) return;
  const facts = answer.groups.flatMap(group => group.facts);
  if (!facts.length && !answer.next_cursor) {
    previous?.remove();
    return;
  }
  const snapshot = JSON.stringify([facts.map(({ fact_id, words }) => [fact_id, words]), answer.next_cursor]);
  if (previous?.dataset.snapshot === snapshot) return;
  const host = frame.node('div', 'wiki-inline-offers');
  host.dataset.snapshot = snapshot;
  const focusId = previous?.contains(frame.doc.activeElement) && frame.doc.activeElement.dataset.proposalId;
  const append = items => {
    for (const fact of items) {
      const line = frame.node('p', 'wiki-prose-paragraph');
      const button = frame.button('', () => frame.openProposed({
        focus: { placement, factId: fact.fact_id },
      }), 'wiki-inline-offer');
      button.dataset.proposalId = fact.fact_id;
      button.append(frame.node('span', 'wiki-inline-offer-words', fact.words), ' ',
        frame.node('span', 'wiki-inline-offer-label', 'proposed'));
      line.append(button);
      host.append(line);
    }
  };
  const pageIsCurrent = () => frame.active() && host.isConnected &&
    frame.pageId === placement.page_id && frame.section === placement.section;
  const more = cursor => {
    if (!cursor) return;
    const button = frame.button('More inline proposals', async () => {
      button.disabled = true;
      try {
        const result = await readPlacedProposals((name, args) =>
          frame.view(name, args, frame.pageAbort.signal, pageIsCurrent), wikiId, placement, { cursor });
        if (!pageIsCurrent()) return;
        button.remove();
        append(result.groups.flatMap(group => group.facts));
        more(result.next_cursor);
      } catch {
        if (pageIsCurrent()) button.disabled = false;
      }
    }, 'knowledge-link');
    host.append(button);
  };
  append(facts);
  more(answer.next_cursor);
  if (previous) previous.replaceWith(host);
  else list.insertBefore(host, list.querySelector(':scope > .wiki-validation-key'));
  if (focusId) host.querySelector(`[data-proposal-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
}
