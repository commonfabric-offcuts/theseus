import { factLabel, wikiFactControl, wikiFactParts } from './wiki-fact-words.mjs';
import { wikiTextPress } from './wiki-section-facts.mjs';

const offerSnapshot = (facts, cursor) => JSON.stringify([facts.map(({ fact_id, words }) => [fact_id, words]), cursor]);

export async function readPlacedProposals(read, wikiId, placement, options = {}) {
  const result = await read('knowledge_proposed', { wiki_id: wikiId, placement, ...options });
  if (result.wiki_id !== wikiId || result.partial || result.placement?.page_id !== placement.page_id ||
      result.placement.section !== placement.section) {
    throw Error('Couldn’t read proposals for this section.');
  }
  return result;
}

export function placeWikiInlineOffers(frame, list, host = list.querySelector('.wiki-inline-offers')) {
  if (!host) return;
  const prose = !frame.fieldMode && list.querySelector(':scope > .wiki-section-reading > .wiki-section-prose');
  let last = prose?.lastElementChild;
  while (last?.matches('.wiki-prose-thread')) last = last.previousElementSibling;
  const paragraph = last?.matches('.wiki-prose-paragraph:not([data-own-lines])') && last;
  const parent = paragraph || list;
  if (host === parent.lastElementChild) return;
  const focused = frame.doc.activeElement;
  parent.append(host);
  if (host.contains(focused)) focused.focus({ preventScroll: true });
}

export async function refreshWikiInlineOffers(frame, list, placement, read, current) {
  const previous = list.querySelector('.wiki-inline-offers');
  if (!frame.proposals || !frame.proposedCount) {
    if (previous && await frame.canPaintWikiList(list, current)) previous.remove();
    return;
  }
  const wikiId = frame.wiki.id;
  const facts = [];
  let cursor = null, pages = 0;
  try {
    do {
      const answer = await readPlacedProposals(read, wikiId, placement, cursor ? { cursor } : {});
      if (!await frame.canPaintWikiList(list, current)) return;
      facts.push(...answer.groups.flatMap(group => group.facts));
      cursor = answer.next_cursor;
      pages += 1;
    } while (cursor && pages < (previous?.wantedPages ?? 1));
  } catch {
    // Keep the previous visible result while the next Wiki refresh retries the read.
    return;
  }
  if (!facts.length && !cursor) {
    previous?.remove();
    return;
  }
  const snapshot = offerSnapshot(facts, cursor);
  if (previous?.dataset.snapshot === snapshot) {
    placeWikiInlineOffers(frame, list, previous);
    return;
  }
  const host = frame.node('span', 'wiki-inline-offers');
  host.dataset.snapshot = snapshot;
  host.wantedPages = pages;
  const focusId = previous?.contains(frame.doc.activeElement) && frame.doc.activeElement.dataset.proposalId;
  const append = items => {
    for (const fact of items) {
      const button = wikiTextPress(frame, 'wiki-inline-offer', '', () => frame.openProposed({
        focus: { placement, factId: fact.fact_id },
      }));
      button.dataset.proposalId = fact.fact_id;
      const parts = wikiFactParts(frame.doc, fact.words);
      const offer = wikiFactControl(frame.doc, button, parts, 'wiki-inline-offer', factLabel(parts) + ' Proposed', 'Review proposal');
      if (offer === button) {
        button.append(frame.node('span', 'wiki-inline-offer-words', fact.words));
      } else {
        button.className = 'wiki-inline-offer-words';
        for (const part of [...offer.childNodes]) {
          if (part.nodeType === 3 && part.data.trim()) part.replaceWith(frame.node('span', 'wiki-inline-offer-words', part.data));
        }
      }
      offer.append(' ', frame.node('small', 'wiki-fact-status', 'Proposed'));
      host.append(offer, ' ');
    }
  };
  const pageIsCurrent = () => frame.active() && host.isConnected &&
    frame.pageId === placement.page_id && frame.section === placement.section;
  const more = cursor => {
    if (!cursor) return;
    const button = frame.button('More inline proposals', async () => {
      button.disabled = true;
      host.wantedPages = Math.max(host.wantedPages, pages + 1);
      try {
        const result = await readPlacedProposals((name, args) =>
          frame.view(name, args, frame.pageAbort.signal, pageIsCurrent), wikiId, placement, { cursor });
        if (!pageIsCurrent()) return;
        const next = result.groups.flatMap(group => group.facts);
        pages += 1;
        facts.push(...next);
        host.dataset.snapshot = offerSnapshot(facts, result.next_cursor);
        button.remove();
        append(next);
        more(result.next_cursor);
      } catch {
        if (pageIsCurrent()) button.disabled = false;
      }
    }, 'knowledge-link');
    host.append(button);
  };
  append(facts);
  more(cursor);
  previous?.remove();
  placeWikiInlineOffers(frame, list, host);
  if (focusId) host.querySelector(`[data-proposal-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
}
