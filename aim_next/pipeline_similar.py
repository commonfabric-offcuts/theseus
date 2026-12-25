"""Advisory duplicate search over one outcome's indexed pipeline items."""

from __future__ import annotations

from collections import Counter
from itertools import islice
from math import fsum, log

from .search_query import MAX_QUERY_WORDS, _words


RECENT_MS = 30 * 24 * 60 * 60 * 1000
STOP = frozenset(("a an and are as at be by for from he her him his i in into is it its me my of on or "
                  "our she that the their them they this to we with you your").split())


def _terms(text):
    for word in _words(text):
        lower = word.casefold()
        if lower not in STOP:
            yield lower


def _candidates(db, workspace_id, terms):
    # Drive the lookup from this pipeline, then seek each item's search
    # projection by its full index key. Global FTS postings also include
    # unrelated messages, covers and pages, even for a one-word query.
    rows = db.execute(
        "SELECT i.workspace_id, i.number, i.title, i.section, i.finished_note, d.words "
        "FROM pipeline_items i CROSS JOIN search_documents d INDEXED BY search_document_source "
        "ON d.source='item' AND d.source_id=CAST(i.number AS TEXT) AND d.scope_id=i.workspace_id "
        "WHERE i.workspace_id=? AND i.section<>'dropped'", (workspace_id,))
    candidates, frequencies, count = [], Counter(), 0
    for row in rows:
        count += 1
        words = row['words'].casefold()
        if not any(term in words for term in terms):
            continue
        title = set(_terms(row['title']))
        common = terms & title
        matched = common if common == terms else terms.intersection(_terms(words))
        frequencies.update(matched)
        if len(matched) >= min(2, len(terms)):
            item = {key: row[key] for key in ('workspace_id', 'number', 'title', 'section', 'finished_note')}
            candidates.append((item, matched, len(common), len(title)))
    return candidates, frequencies, count


def matches(db, workspace_id, text):
    """Rank by query coverage weighted by inverse document frequency and title overlap."""
    terms = set(islice(dict.fromkeys(_terms(text)), MAX_QUERY_WORDS))
    if not terms:
        return
    candidates, frequencies, count = _candidates(db, workspace_id, terms)
    if not candidates:
        return
    weights = {word: 1 + log((count + 1) / (frequencies[word] + 1)) for word in terms}
    total = fsum(weights.values())
    ranked = []
    for item, matched, common, title_size in candidates:
        # A detailed proposal can contain a complete shorter title. Do not
        # dilute that match with the extra detail or reward one shared word.
        if item['title'].strip().casefold() == text.strip().casefold():
            score = 100
        else:
            coverage = fsum(weights[word] for word in matched) / total
            if common == title_size and common >= 2:
                coverage = 1
            title_overlap = 2 * common / (title_size + len(terms))
            score = round(60 * coverage + 39 * title_overlap)
        if score >= 55:
            ranked.append((-score, -item['number'], item))
    for negative, _, item in sorted(ranked):
        yield item, -negative
