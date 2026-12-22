from __future__ import annotations

from .contract import READABLE
from .dossier_tags import (NAME_LENGTH, TAG_FOLD_COUNT, TOPIC_DOSSIER_ASSIGNMENTS,
                           _normalize, _prefix_end)
from .file_tags import FILE_AVAILABLE, FILE_CARRIER_VISIBLE
from .stacks import ARCHIVED_ASIDE
from .whispers import VISIBLE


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


# Skip between workspaces with a current tag for this reader. The partial
# index excludes cleared history and names with only resting assignments.
# The dossier lookup below checks read access for every candidate.
_ACTIVE_WORKSPACES = """
    WITH RECURSIVE scopes(id) AS (
      SELECT (SELECT workspace_id FROM tag_names INDEXED BY tag_names_recent
              WHERE actor_id=:actor AND shown_count>0 ORDER BY workspace_id LIMIT 1)
      UNION ALL
      SELECT (SELECT workspace_id FROM tag_names INDEXED BY tag_names_recent
              WHERE actor_id=:actor AND shown_count>0 AND workspace_id>scopes.id
              ORDER BY workspace_id LIMIT 1)
      FROM scopes WHERE id IS NOT NULL
    )
    SELECT id FROM scopes s WHERE id IS NOT NULL AND
"""
TAG_WORKSPACES = _ACTIVE_WORKSPACES + outcome_filter('s.id')
HIDDEN_TAG_WORKSPACES = _ACTIVE_WORKSPACES + outcome_filter('s.id', hidden=True)

TAGGED_CANDIDATES = f"""
    SELECT g.target_id
    {{source}}
    CROSS JOIN topics t ON t.id=g.topic_id AND t.workspace_id=g.workspace_id
    JOIN workspaces w ON w.id=t.workspace_id
    JOIN messages m ON m.id=g.target_id AND m.topic_id=t.id
    WHERE g.actor_id=:actor AND g.workspace_id={{workspace}} AND g.target_kind='dossier'
      AND g.name_key=:tag_key AND g.state='applied' AND {VISIBLE} AND {READABLE}
"""


def _topic_assignments(key):
    resources = (
        "SELECT changed_ms FROM resource_tags INDEXED BY resource_tags_shown"
        " WHERE actor_id=:actor AND workspace_id=:workspace AND name_key=" + key + " AND state='applied'"
    )
    return ("SELECT changed_ms " + TOPIC_DOSSIER_ASSIGNMENTS.format(key=key),
            resources + " AND topic_id=:topic",
            resources + " AND topic_id IS NULL")


TOPIC_ASSIGNMENTS = _topic_assignments("n.name_key")
TOPIC_TAGS = " UNION ALL ".join(TOPIC_ASSIGNMENTS)
# Look up the last use in each scope without counting its assignments.
TOPIC_TAG_USED = "(SELECT max(used) FROM (" + " UNION ALL ".join(
    f"SELECT ({query} ORDER BY changed_ms DESC LIMIT 1) AS used" for query in TOPIC_ASSIGNMENTS
) + "))"


def suggestions(db, actor, workspace, topic=None):
    where = "WHERE n.actor_id=:actor AND n.workspace_id=:workspace AND n.shown_count>0"
    params = dict(actor=actor, workspace=workspace, topic=topic)
    if topic is None:
        tags = db.execute("SELECT n.name,n.shown_count AS count FROM tag_names n INDEXED BY tag_names_recent "
                          + where + " ORDER BY n.used_ms DESC,n.name_key LIMIT 8", params)
        result = [dict(row, place=False) for row in tags]
    else:
        tags = db.execute(f"SELECT n.name,n.name_key,{TOPIC_TAG_USED} AS last_used "
                          "FROM tag_names n INDEXED BY tag_names_prefix " + where
                          + " AND last_used IS NOT NULL ORDER BY last_used DESC,n.name_key LIMIT 8", params).fetchall()
        result = [dict(_topic_suggestion(db, row, params), place=False) for row in tags]
    return result + [{'name': name, 'place': True} for name in PLACE_ACTS]


def _topic_suggestion(db, row, params):
    query = "SELECT count(*) FROM (" + " UNION ALL ".join(_topic_assignments(":key")) + " LIMIT :limit)"
    count = db.execute(query, dict(params, key=row['name_key'], limit=TAG_FOLD_COUNT + 1)).fetchone()[0]
    answer = dict(name=row['name'], count=min(count, TAG_FOLD_COUNT))
    if count > TAG_FOLD_COUNT:
        answer['count_more'] = True
    return answer


def word_suggestion(db, actor, scope, words, unfollowed=None):
    name = _normalize(words)
    if not 1 <= len(name) <= NAME_LENGTH:
        return None
    prefix = name.casefold()
    params = {'actor': actor, 'prefix': prefix, 'upper': _prefix_end(prefix), 'topic': scope.get('topic'),
              'workspace': scope.get('outcome'), 'unfollowed': unfollowed}
    source = 'FROM tag_names n INDEXED BY tag_names_prefix'
    if params['topic'] is not None:
        params['workspace'] = db.execute('SELECT workspace_id FROM topics WHERE id=:topic', params).fetchone()[0]
        scoped = f'n.workspace_id=:workspace AND EXISTS ({TOPIC_TAGS})'
    elif scope.get('everywhere'):
        source = f'FROM ({TAG_WORKSPACES}) s CROSS JOIN tag_names n INDEXED BY tag_names_prefix'
        scoped = 'n.workspace_id=s.id'
    else:
        scoped = 'n.workspace_id=:workspace'
    upper = 'AND n.name_key<:upper' if params['upper'] is not None else ''
    row = db.execute(f"""
        WITH matches AS MATERIALIZED (
            SELECT n.name,n.name_key,n.shown_count,n.used_ms,n.workspace_id
            {source}
            WHERE n.actor_id=:actor AND {scoped} AND n.shown_count>0 AND n.name_key>=:prefix {upper}
        )
        SELECT name,name_key,(SELECT sum(shown_count) FROM matches WHERE name_key=chosen.name_key) AS count
        FROM (SELECT name,name_key FROM matches
              ORDER BY (name_key=:prefix) DESC,used_ms DESC,name_key,workspace_id LIMIT 1) chosen
    """, params).fetchone()
    if row is None:
        return None
    if params['topic'] is not None:
        return _topic_suggestion(db, row, params)
    return dict(name=row['name'], count=row['count'])


def tagged_query(params, *, hidden=False):
    if params['workspace'] is None:
        scopes = HIDDEN_TAG_WORKSPACES if hidden else TAG_WORKSPACES
        source = (f"FROM ({scopes}) s CROSS JOIN target_tags g "
                  "INDEXED BY target_tags_applied")
        workspace = 's.id'
    else:
        source = 'FROM target_tags g INDEXED BY target_tags_applied'
        workspace = ':workspace'
    query = TAGGED_CANDIDATES.format(source=source, workspace=workspace)
    if params['topic'] is not None:
        query += ' AND g.topic_id=:topic'
    return query


def tagged_candidates(db, params, limit):
    rows = db.execute(tagged_query(params) + ' LIMIT :tag_limit',
                      dict(params, unfollowed=params.get('unfollowed'), tag_limit=limit + 1)).fetchall()
    return [row[0] for row in rows[:limit]], len(rows) > limit


# These are readable source identities, not FTS hits. Bound them before
# touching the search documents. File candidates use the tagged topic and
# choose one eligible message carrier before deduplicating by attachment.
_RESOURCE_SCOPES = {
    'page': (
        "SELECT g.target_id,'page',i.id,t.id,'' {source}"
        " CROSS JOIN memory_items i ON i.id=g.target_id AND i.scope_kind='topic' AND i.scope_id=t.id"
        " JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision"
        " WHERE {tag} AND r.deleted=0 AND " + READABLE
    ),
    'file': (
        "SELECT g.target_id,'message',m.id,t.id,g.target_id {source}"
        " CROSS JOIN media_intents i ON i.id=g.target_id"
        " CROSS JOIN messages m ON m.seq=(SELECT m.seq FROM message_file_carriers carrier"
        " CROSS JOIN messages m ON m.id=carrier.message_id"
        " WHERE carrier.media_id=g.target_id AND carrier.topic_id=t.id AND m.topic_id=t.id AND "
        + FILE_CARRIER_VISIBLE + " ORDER BY m.seq DESC LIMIT 1)"
        " WHERE {tag} AND " + READABLE + " AND " + FILE_AVAILABLE
    ),
    'link': (
        "SELECT g.target_id,'link',g.target_id,w.id,'' {source}"
        " CROSS JOIN workspace_links l ON l.seq=CAST(g.target_id AS INTEGER) AND l.workspace_id=w.id"
        " WHERE {tag} AND l.removed=0 AND (w.owner_id=:actor OR EXISTS"
        " (SELECT 1 FROM workspace_members s WHERE s.workspace_id=w.id AND s.actor_id=:actor))"
        # Link writers settle applied rows to the current navigation-equivalent
        # winner. A saved Link is shared by every readable topic in its outcome.
    ),
}


def resource_query(params, kind, *, hidden=False):
    template = _RESOURCE_SCOPES[kind]
    scoped = params['workspace'] is not None
    scopes = HIDDEN_TAG_WORKSPACES if hidden else TAG_WORKSPACES
    source = ("FROM tag_names n INDEXED BY tag_names_prefix" if scoped else
              f"FROM ({scopes}) s CROSS JOIN tag_names n INDEXED BY tag_names_prefix")
    workspace = ':workspace' if scoped else 's.id'
    source += " CROSS JOIN workspaces w ON w.id=n.workspace_id"
    name = ("n.actor_id=:actor AND n.workspace_id=" + workspace +
            " AND n.name_key=:tag_key AND n.shown_count>0 AND n.resource_shown_count>0")
    targets = (" CROSS JOIN resource_tags g INDEXED BY resource_tags_shown"
               " ON g.actor_id=n.actor_id AND g.workspace_id=n.workspace_id AND g.name_key=n.name_key"
               f" AND g.target_kind='{kind}' AND g.state='applied'")
    topic_filter = " AND g.topic_id=:topic" if params['topic'] is not None else ""
    topics = " CROSS JOIN topics t ON t.id=g.topic_id AND t.workspace_id=w.id"
    target_scope = source + targets + (" AND g.topic_id IS NULL" if kind == 'link' else topic_filter + topics)
    return template.format(source=target_scope, tag=name)


def tagged_resources(db, params, limit, kinds):
    result = []
    for kind in kinds:
        seen = set()
        for identity, owner, source_id, scope_id, ref in db.execute(resource_query(params, kind), params):
            if identity in seen:
                continue
            if len(result) == limit:
                return result, True
            seen.add(identity)
            result.append((owner, source_id, scope_id, kind, ref))
    return result, False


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
