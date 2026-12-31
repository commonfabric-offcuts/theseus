from __future__ import annotations

from .contract import READABLE
from .stacks import ARCHIVED_ASIDE
from .whispers import VISIBLE


PLACE_NAMES = {"star": "Starred", "starred": "Starred", "archive": "Archived",
               "archived": "Archived", "trash": "Trash"}
PLACE_ACTS = {
    'Starred': ('star', "json_extract(a.value,'$.starred')=1"),
    'Archived': ('aside', ARCHIVED_ASIDE),
    'Trash': ('trash', "json_extract(a.value,'$.trashed')=1"),
}


def outcome_filter(column='w.id', *, hidden=False):
    ids = '(SELECT value FROM json_each(:unfollowed))'
    if hidden:
        return f'{column} IN {ids}'
    return f'(:unfollowed IS NULL OR {column} IS NULL OR {column} NOT IN {ids})'


def place_query(place, *, hidden=False):
    """Bound the reader's act history before resolving current state or ancestry."""
    kind, applied = PLACE_ACTS[place]
    # Hide and Back to the feed use aside acts too. Keep those rows out of
    # the Archived candidate budget; the latest-revision check still sees them.
    archive_filter = f"AND ({applied})" if place == 'Archived' else ""
    source = f"""
        SELECT a.message_id,a.revision,a.value
        FROM message_acts a INDEXED BY reader_stars
        JOIN topics t ON t.id=a.topic_id JOIN workspaces w ON w.id=t.workspace_id
        WHERE a.owner=:actor AND a.kind='{kind}' AND {READABLE} {archive_filter}
          AND {outcome_filter(hidden=hidden)}
          AND (:topic IS NULL OR a.topic_id=:topic)
          AND (:workspace IS NULL OR t.workspace_id=:workspace)
        ORDER BY a.id DESC LIMIT :place_limit
    """
    return f"""
        WITH candidates AS MATERIALIZED ({source})
        SELECT a.message_id,(({applied}) AND {VISIBLE} AND a.revision=(
          SELECT max(b.revision) FROM message_acts b
          WHERE b.message_id=a.message_id AND b.kind='{kind}' AND b.owner=:actor)) AS eligible
        FROM candidates a JOIN messages m ON m.id=a.message_id
    """


def archived_query(*, hidden=False):
    return f"""
        SELECT m.id FROM topics t JOIN workspaces w ON w.id=t.workspace_id
        CROSS JOIN messages m INDEXED BY topic_messages ON m.topic_id=t.id
        WHERE t.archived AND {READABLE} AND {VISIBLE} AND {outcome_filter(hidden=hidden)}
          AND (:topic IS NULL OR t.id=:topic)
          AND (:workspace IS NULL OR t.workspace_id=:workspace)
        LIMIT :place_limit
    """


def place_candidates(db, params, place, limit, roots):
    acts = db.execute(place_query(place), dict(params, place_limit=limit + 1)).fetchall()
    partial = len(acts) > limit
    found = {}
    for row in acts[:limit]:
        if row['eligible']:
            identity = row['message_id']
            root = roots.root(identity)
            if place == 'Starred' or root == identity:
                found[root] = None
    if place == 'Archived' and not partial:
        # A readable archived topic also gives its dossiers the existing
        # Archived search kind. Read its messages through the topic index.
        rows = db.execute(archived_query(), dict(params, place_limit=limit + 1 - len(acts))).fetchall()
        partial = len(acts) + len(rows) > limit
        for row in rows[:limit - len(acts)]:
            found[roots.root(row[0])] = None
    return list(found), partial
