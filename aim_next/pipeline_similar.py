"""Advisory duplicate search over the existing pipeline title and description index."""

from __future__ import annotations

from itertools import islice

from .search_query import MAX_QUERY_WORDS, _words


RECENT_MS = 30 * 24 * 60 * 60 * 1000
STOP = frozenset(("a an and are as at be by for from he her him his i in into is it its me my of on or "
                  "our she that the their them they this to we with you your").split())


def _terms(text):
    for word in _words(text):
        lower = word.lower()
        if lower not in STOP:
            yield lower


def _score(text, terms, row):
    if row['title'].strip().casefold() == text.strip().casefold():
        return 100
    # Reward coverage anywhere, then favor a concise title over a passing
    # mention in the description. A single shared word is rarely enough.
    title = set(_terms(row['title']))
    common = terms & title
    matched = common
    if common != terms:
        matched = common | (terms - common).intersection(_terms(row['description']))
    if len(matched) < min(2, len(terms)):
        return 0
    coverage = len(matched) / len(terms)
    title_overlap = 2 * len(common) / (len(title) + len(terms))
    return round(60 * coverage + 39 * title_overlap)


def matches(db, workspace_id, text):
    """Keep the FTS expression literal, even for pasted punctuation and operators."""
    terms = set(islice(dict.fromkeys(_terms(text)), MAX_QUERY_WORDS))
    if not terms:
        return
    expression = ' OR '.join('"' + word + '"' for word in sorted(terms))
    rows = db.execute(
        "SELECT i.workspace_id, i.number, i.title, i.description, i.section, i.finished_note, "
        "bm25(search_fts) AS rank FROM search_fts "
        "CROSS JOIN search_documents d ON d.id=search_fts.rowid "
        "CROSS JOIN pipeline_items i ON i.workspace_id=d.scope_id AND i.number=CAST(d.source_id AS INTEGER) "
        "WHERE search_fts MATCH ? AND d.source='item' AND d.scope_id=? AND i.section<>'dropped'",
        (expression, workspace_id))
    ranked = []
    for row in rows:
        score = _score(text, terms, row)
        if score >= 55:
            # Do not keep full descriptions for every candidate while sorting.
            item = {key: row[key] for key in ('workspace_id', 'number', 'title', 'section', 'finished_note')}
            ranked.append((-score, row['rank'], -row['number'], item))
    for negative, _, _, row in sorted(ranked):
        yield row, -negative
