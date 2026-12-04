from __future__ import annotations

from .contract import READABLE
from .dossier_tags import (NAME_LENGTH, TAG_FOLD_COUNT, TOPIC_DOSSIER_ASSIGNMENTS,
                           _normalize, _prefix_end)
from .whispers import VISIBLE


PLACE_ACTS = {
    'Starred': ('star', "json_extract(a.value,'$.starred')=1"),
    'Archived': ('aside', "json_extract(a.value,'$.through') IS NOT NULL"),
    'Trash': ('trash', "json_extract(a.value,'$.trashed')=1"),
}

# Skip between workspaces with a current tag for this reader. The partial
# index excludes cleared history and names with only resting assignments.
# The dossier lookup below checks read access for every candidate.
TAG_WORKSPACES = """
    WITH RECURSIVE scopes(id) AS (
      SELECT (SELECT workspace_id FROM tag_names INDEXED BY tag_names_recent
              WHERE actor_id=:actor AND shown_count>0 ORDER BY workspace_id LIMIT 1)
      UNION ALL
      SELECT (SELECT workspace_id FROM tag_names INDEXED BY tag_names_recent
              WHERE actor_id=:actor AND shown_count>0 AND workspace_id>scopes.id
              ORDER BY workspace_id LIMIT 1)
      FROM scopes WHERE id IS NOT NULL
    )
    SELECT id FROM scopes WHERE id IS NOT NULL
"""

TAGGED_CANDIDATES = f"""
    SELECT g.target_id
    {{source}}
    CROSS JOIN topics t ON t.id=g.topic_id AND t.workspace_id=g.workspace_id
    JOIN workspaces w ON w.id=t.workspace_id
    JOIN messages m ON m.id=g.target_id AND m.topic_id=t.id
    WHERE g.actor_id=:actor AND g.workspace_id={{workspace}} AND g.target_kind='dossier'
      AND g.name_key=:tag_key AND g.state='applied' AND {VISIBLE} AND {READABLE}
"""


# Suggestions describe the dossiers that tag search can return until item 262.
TOPIC_DOSSIER_TAG = TOPIC_DOSSIER_ASSIGNMENTS.format(key="n.name_key")
TOPIC_DOSSIER_USED = "(SELECT changed_ms " + TOPIC_DOSSIER_TAG + " ORDER BY changed_ms DESC LIMIT 1)"


def suggestions(db, actor, workspace, topic=None):
    where = "WHERE n.actor_id=:actor AND n.workspace_id=:workspace AND n.shown_count>0 AND n.dossier_count>0"
    params = dict(actor=actor, workspace=workspace, topic=topic)
    if topic is None:
        tags = db.execute("SELECT n.name,n.dossier_count AS count FROM tag_names n INDEXED BY tag_names_recent "
                          + where + " ORDER BY n.used_ms DESC,n.name_key LIMIT 8", params)
        result = [dict(row, place=False) for row in tags]
    else:
        tags = db.execute(f"SELECT n.name,n.name_key,{TOPIC_DOSSIER_USED} AS last_used "
                          "FROM tag_names n INDEXED BY tag_names_prefix " + where
                          + " AND last_used IS NOT NULL ORDER BY last_used DESC,n.name_key LIMIT 8", params).fetchall()
        result = [dict(_topic_suggestion(db, row, params), place=False) for row in tags]
    return result + [{'name': name, 'place': True} for name in PLACE_ACTS]


def _topic_suggestion(db, row, params):
    query = "SELECT count(*) FROM (SELECT 1 " + TOPIC_DOSSIER_ASSIGNMENTS.format(key=":key") + " LIMIT :limit)"
    count = db.execute(query, dict(params, key=row['name_key'], limit=TAG_FOLD_COUNT + 1)).fetchone()[0]
    answer = dict(name=row['name'], count=min(count, TAG_FOLD_COUNT))
    if count > TAG_FOLD_COUNT:
        answer['count_more'] = True
    return answer


def word_suggestion(db, actor, scope, words):
    name = _normalize(words)
    if not 1 <= len(name) <= NAME_LENGTH:
        return None
    prefix = name.casefold()
    params = {'actor': actor, 'prefix': prefix, 'upper': _prefix_end(prefix), 'topic': scope.get('topic'),
              'workspace': scope.get('outcome')}
    source = 'FROM tag_names n INDEXED BY tag_names_prefix'
    if params['topic'] is not None:
        params['workspace'] = db.execute('SELECT workspace_id FROM topics WHERE id=:topic', params).fetchone()[0]
        scoped = f'n.workspace_id=:workspace AND EXISTS (SELECT 1 {TOPIC_DOSSIER_TAG})'
    elif scope.get('everywhere'):
        source = f'FROM ({TAG_WORKSPACES}) s CROSS JOIN tag_names n INDEXED BY tag_names_prefix'
        scoped = 'n.workspace_id=s.id'
    else:
        scoped = 'n.workspace_id=:workspace'
    upper = 'AND n.name_key<:upper' if params['upper'] is not None else ''
    row = db.execute(f"""
        WITH matches AS MATERIALIZED (
            SELECT n.name,n.name_key,n.dossier_count,n.used_ms,n.workspace_id
            {source}
            WHERE n.actor_id=:actor AND {scoped} AND n.shown_count>0 AND n.dossier_count>0 AND n.name_key>=:prefix {upper}
        )
        SELECT name,name_key,(SELECT sum(dossier_count) FROM matches WHERE name_key=chosen.name_key) AS count
        FROM (SELECT name,name_key FROM matches
              ORDER BY (name_key=:prefix) DESC,used_ms DESC,name_key,workspace_id LIMIT 1) chosen
    """, params).fetchone()
    if row is None:
        return None
    if params['topic'] is not None:
        return _topic_suggestion(db, row, params)
    return dict(name=row['name'], count=row['count'])


def tagged_candidates(db, params, limit):
    if params['workspace'] is None:
        source = (f"FROM ({TAG_WORKSPACES}) s CROSS JOIN target_tags g "
                  "INDEXED BY target_tags_applied")
        workspace = 's.id'
    else:
        source = 'FROM target_tags g INDEXED BY target_tags_applied'
        workspace = ':workspace'
    query = TAGGED_CANDIDATES.format(source=source, workspace=workspace)
    if params['topic'] is not None:
        query += ' AND g.topic_id=:topic'
    rows = db.execute(query + ' LIMIT :tag_limit', dict(params, tag_limit=limit + 1)).fetchall()
    return [row[0] for row in rows[:limit]], len(rows) > limit


def place_candidates(db, actor, topic, workspace, place, limit, roots):
    """Bound the reader's act history before resolving current state or ancestry."""
    kind, applied = PLACE_ACTS[place]
    source = f"""
        SELECT a.message_id,a.revision,a.value
        FROM message_acts a INDEXED BY reader_stars
        JOIN topics t ON t.id=a.topic_id JOIN workspaces w ON w.id=t.workspace_id
        WHERE a.owner=:actor AND a.kind=:kind AND {READABLE}
          AND (:topic IS NULL OR a.topic_id=:topic)
          AND (:workspace IS NULL OR t.workspace_id=:workspace)
        ORDER BY a.id DESC LIMIT :limit
    """
    params = {'actor': actor, 'topic': topic, 'workspace': workspace, 'kind': kind, 'limit': limit + 1}
    acts = db.execute(f"""
        WITH candidates AS MATERIALIZED ({source})
        SELECT a.message_id,(({applied}) AND {VISIBLE} AND a.revision=(
          SELECT max(b.revision) FROM message_acts b
          WHERE b.message_id=a.message_id AND b.kind=:kind AND b.owner=:actor)) AS eligible
        FROM candidates a JOIN messages m ON m.id=a.message_id
    """, params).fetchall()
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
        rows = db.execute(f"""
            SELECT m.id FROM topics t JOIN workspaces w ON w.id=t.workspace_id
            CROSS JOIN messages m INDEXED BY topic_messages ON m.topic_id=t.id
            WHERE t.archived AND {READABLE} AND {VISIBLE}
              AND (:topic IS NULL OR t.id=:topic)
              AND (:workspace IS NULL OR t.workspace_id=:workspace)
            LIMIT :limit
        """, dict(params, limit=limit + 1 - len(acts))).fetchall()
        partial = len(acts) + len(rows) > limit
        for row in rows[:limit - len(acts)]:
            found[roots.root(row[0])] = None
    return list(found), partial
